import { Container, Graphics } from "pixi.js";
import type { Application } from "pixi.js";
import type { RendererListener, StateChange, InstantFired, AnimationStarted } from "./types.js";
import type { ContractRenderer } from "./contract.js";
import { buildSceneObject, redrawStrokeAtProgress } from "./sceneBuilder.js";
import type { RawObjectDef } from "@ailex/timeline-engine";

export class PixiAdapter implements RendererListener {
  private app: Application;
  private root: Container;
  private nodes = new Map<string, Container>();
  private cameraIds = new Set<string>();
  private activeAction = new Map<string, string>(); // target → action

  constructor(app: Application, root: Container) {
    this.app = app;
    this.root = root;
  }

  attach(renderer: ContractRenderer): () => void {
    return renderer.subscribe(this);
  }

  buildScene(sections: Array<{ id?: string; objects?: RawObjectDef[] }>): void {
    for (const node of this.nodes.values()) node.destroy({ children: true });
    this.nodes.clear();
    this.cameraIds.clear();
    this.activeAction.clear();
    this.root.removeChildren();
    const seen = new Set<string>();
    let total = 0;
    for (const section of sections) {
      if (!section.objects) continue;
      for (const obj of section.objects) {
        total += 1;
        if (seen.has(obj.id)) continue;
        seen.add(obj.id);
        if (obj.type === "camera") {
          this.cameraIds.add(obj.id);
          continue;
        }
        const node = buildSceneObject(obj);
        if (!node) continue;
        node.visible = false;
        node.scale.set(1, 1);
        this.nodes.set(obj.id, node);
        this.root.addChild(node);
      }
    }
    console.log(`[PixiAdapter] built ${this.nodes.size} nodes from ${total} definitions (${this.cameraIds.size} camera(s))`);
  }

  onStateChange(change: StateChange): void {
    const node = this.nodes.get(change.target);
    if (!node) return;
    const p = change.props;

    if (typeof p.visible === "boolean") {
      node.visible = p.visible;
      if (!p.visible && change.reason === "reset") {
        // Reset mask + scale + alpha for reuse
        const mask = (node as any)._ailex_mask as Graphics | undefined;
        const r = (node as any)._ailex_mask_radius as number | undefined;
        if (mask && typeof r === "number") {
          mask.clear();
          mask.circle(0, 0, r);
          mask.fill(0xffffff);
        }
        node.scale.set(1, 1);
        node.alpha = 1;
        const home = (node as any)._ailex_home as { x: number; y: number } | null;
        if (home) node.position.set(home.x, home.y);
        // Restore full stroke
        if ((node as any)._ailex_path) redrawStrokeAtProgress(node, 1);
      }
    }

    if (typeof p.opacity === "number" && change.reason !== "animation_progress") {
      node.alpha = p.opacity;
    }
    if (typeof p.x === "number" && typeof p.y === "number" && change.reason !== "animation_progress") {
      node.position.set(p.x, p.y);
    }

    if (typeof p._progress === "number") {
      this.applyMotion(node, p._progress, change.action ?? this.activeAction.get(change.target) ?? "draw");
    }
  }

  private applyMotion(node: Container, rawProgress: number, action: string): void {
    const t = Math.max(0, Math.min(1, rawProgress));
    const draw_kind = (node as any)._ailex_draw_kind as string | undefined;
    const home = (node as any)._ailex_home as { x: number; y: number } | null;
    const homeX = home?.x ?? 450;
    const homeY = home?.y ?? 300;

    if (action === "pulse") {
      // Emphasis: two full alpha+scale oscillations
      const wave = 0.5 + 0.5 * Math.cos(t * Math.PI * 4);
      node.alpha = 0.45 + 0.55 * wave;
      const s = 0.92 + 0.18 * wave;
      node.scale.set(s, s);
      return;
    }

    if (action === "slide-in") {
      const from_x = homeX < 450 ? -220 : 1120;
      const eased = 1 - Math.pow(1 - t, 3);
      node.x = from_x + (homeX - from_x) * eased;
      node.y = homeY;
      node.alpha = Math.min(1, t * 3);
      return;
    }

    if (action === "move-right") {
      // Enters from left of home, settles at home
      const from_x = homeX - 260;
      const eased = 1 - Math.pow(1 - t, 3);
      node.x = from_x + (homeX - from_x) * eased;
      node.y = homeY;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "move-left") {
      // Enters from right of home
      const from_x = homeX + 260;
      const eased = 1 - Math.pow(1 - t, 3);
      node.x = from_x + (homeX - from_x) * eased;
      node.y = homeY;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "bounce") {
      const eased = 1 - Math.pow(1 - t, 3);
      const overshoot = t > 0.72
        ? Math.sin((t - 0.72) * Math.PI * 6) * 0.08 * (1 - t)
        : 0;
      const s = Math.max(0.01, eased + overshoot);
      node.scale.set(s, s);
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "fade-in") {
      node.alpha = t;
      return;
    }

    if (action === "zoom-in") {
      // Grow from tiny to full, with a small overshoot peak
      const peak = 0.7;
      let s: number;
      if (t < peak) {
        const sub = t / peak;
        s = 0.15 + 1.0 * (1 - Math.pow(1 - sub, 2));
      } else {
        const sub = (t - peak) / (1 - peak);
        s = 1.15 - 0.15 * sub;
      }
      node.scale.set(s, s);
      node.alpha = Math.min(1, t * 3);
      return;
    }

    if (action === "zoom-out") {
      // Start oversized, settle to home
      const eased = 1 - Math.pow(1 - t, 3);
      const s = 1.6 - 0.6 * eased;
      node.scale.set(s, s);
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "sway") {
      // Gentle horizontal sine wave, two full cycles
      const home = (node as any)._ailex_home as { x: number; y: number } | null;
      if (home) {
        const offset = Math.sin(t * Math.PI * 4) * 24;
        node.x = home.x + offset;
        node.y = home.y;
      }
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "spin") {
      // One full rotation
      node.rotation = t * Math.PI * 2;
      return;
    }

    if (action === "flow") {
      // Arrow: draw the full path, then overlay a traveling pulse along it
      if (draw_kind === "stroke" && (node as any)._ailex_is_arrow) {
        redrawStrokeAtProgress(node, 1);
        this.updateFlowDot(node, t);
        return;
      }
      // Fallback for non-arrows: behave like draw
      if (draw_kind === "stroke") {
        redrawStrokeAtProgress(node, t);
      } else if (draw_kind === "mask") {
        const mask = (node as any)._ailex_mask as Graphics | undefined;
        const r = (node as any)._ailex_mask_radius as number | undefined;
        if (mask && typeof r === "number") {
          mask.clear();
          mask.circle(0, 0, r * t);
          mask.fill(0xffffff);
        }
      } else {
        node.scale.set(t, t);
      }
      return;
    }

    // action === "draw" (default)
    if (draw_kind === "stroke") {
      redrawStrokeAtProgress(node, t);
    } else if (draw_kind === "mask") {
      const mask = (node as any)._ailex_mask as Graphics | undefined;
      const r = (node as any)._ailex_mask_radius as number | undefined;
      if (mask && typeof r === "number") {
        mask.clear();
        mask.circle(0, 0, r * t);
        mask.fill(0xffffff);
      }
    } else {
      node.scale.set(t, t);
    }
  }

  /**
   * Draw a small "pulse dot" traveling along the arrow path.
   * Called only for arrows with action="flow". The dot is a Graphics child
   * marked __ailex_flow_dot so it can be recreated/reused efficiently.
   */
  private updateFlowDot(node: Container, progress: number): void {
    const pts = (node as any)._ailex_path as number[][] | undefined;
    const color = (node as any)._ailex_path_color as string | undefined;
    if (!pts || pts.length < 2 || !color) return;

    // Compute total length
    let total = 0;
    for (let i = 1; i < pts.length; i++) {
      total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    }
    if (total <= 0) return;
    const targetLen = total * progress;

    // Walk path to find dot position
    let walked = 0;
    let dotX = pts[0][0];
    let dotY = pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      if (walked + seg >= targetLen) {
        const frac = seg > 0 ? (targetLen - walked) / seg : 0;
        dotX = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * frac;
        dotY = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * frac;
        break;
      }
      walked += seg;
    }

    // Find or create dot
    let dot = (node as any).__ailex_flow_dot as Graphics | undefined;
    if (!dot) {
      dot = new Graphics();
      (node as any).__ailex_flow_dot = dot;
      node.addChild(dot);
    }
    // Trailing fades with time so pulse visibly moves
    dot.clear();
    dot.circle(dotX, dotY, 8);
    dot.fill({ color, alpha: 0.95 });
    dot.circle(dotX, dotY, 14);
    dot.fill({ color, alpha: 0.25 });
  }

  onInstant(_f: InstantFired): void {}

  onAnimationStart(started: AnimationStarted): void {
    this.activeAction.set(started.target, started.action);
  }
}
