import { Container, Graphics } from "pixi.js";
import type { Application } from "pixi.js";
import type { RendererListener, StateChange, InstantFired, AnimationStarted } from "./types.js";
import type { ContractRenderer } from "./contract.js";
import { buildSceneObject, redrawStrokeAtProgress } from "./sceneBuilder.js";
import type { RawObjectDef } from "@ailex/timeline-engine";

type IdleKind = "bob" | "drift" | "glow" | "rotate" | "flow-always" | "none";

function hashPhase(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = ((h << 5) - h + id.charCodeAt(i)) | 0;
  return (Math.abs(h) % 1000) / 1000 * Math.PI * 2;
}

function idleFor(type: string): IdleKind {
  if (type === "icon") return "bob";
  if (type === "emoji") return "bob";
  if (type === "circle") return "glow";
  if (type === "triangle") return "glow";
  if (type === "arrow") return "flow-always";
  return "none";
}

export class PixiAdapter implements RendererListener {
  private app: Application;
  private root: Container;
  private nodes = new Map<string, Container>();
  private cameraIds = new Set<string>();
  private animating = new Set<string>();
  private activeAction = new Map<string, string>();
  private iconScale = 1.0;

  constructor(app: Application, root: Container) {
    this.app = app;
    this.root = root;
  }

  attach(renderer: ContractRenderer): () => void {
    return renderer.subscribe(this);
  }

  /** Adjust all icon/emoji scale uniformly. Layout reserved 2x slot, so
   *  up to 1.9x fits without overlapping neighbours. */
  setIconScale(factor: number): void {
    this.iconScale = Math.max(0.6, Math.min(1.9, factor));
    for (const node of this.nodes.values()) {
      if (!this.isIconNode(node)) continue;
      (node as any)._ailex_last_anim_scale = 1.0;
      node.scale.set(this.iconScale, this.iconScale);
    }
  }

  getIconScale(): number { return this.iconScale; }

  private isIconNode(node: Container): boolean {
    const t = (node as any)._ailex_object_type;
    return t === "icon" || t === "emoji";
  }

  buildScene(sections: Array<{ id?: string; objects?: RawObjectDef[] }>): void {
    for (const node of this.nodes.values()) node.destroy({ children: true });
    this.nodes.clear();
    this.cameraIds.clear();
    this.animating.clear();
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
        (node as any)._ailex_idle = idleFor(obj.type);
        (node as any)._ailex_idle_phase = hashPhase(obj.id);
        (node as any)._ailex_last_anim_scale = 1.0;
        this.nodes.set(obj.id, node);
        this.root.addChild(node);
      }
    }
    console.log(`[PixiAdapter] built ${this.nodes.size} nodes from ${total} defs, idle assigned, iconScale=${this.iconScale}`);
  }

  /** Per-frame update for idle motion. Call from RAF loop. */
  update(now: number): void {
    for (const [id, node] of this.nodes) {
      if (!node.visible) continue;
      if (this.animating.has(id)) continue;
      const idle = (node as any)._ailex_idle as IdleKind | undefined;
      if (!idle || idle === "none") continue;
      const home = (node as any)._ailex_home as { x: number; y: number } | null;
      if (!home) continue;
      const phase = (node as any)._ailex_idle_phase as number ?? 0;

      if (idle === "bob") {
        const dy = Math.sin(now * 1.6 + phase) * 4;
        node.y = home.y + dy;
        node.x = home.x;
      } else if (idle === "drift") {
        node.x = home.x + Math.sin(now * 0.4 + phase) * 10;
        node.y = home.y + Math.cos(now * 0.55 + phase) * 8;
      } else if (idle === "glow") {
        node.alpha = 0.88 + 0.12 * Math.sin(now * 2.0 + phase);
      } else if (idle === "rotate") {
        node.rotation = now * 0.5;
      } else if (idle === "flow-always") {
        this.updateFlowDot(node, ((now * 0.35) + (phase / (Math.PI * 2))) % 1);
      }
    }
  }

  revealInitial(): void {
    // Diagnostic helper: force-show everything so we can prove rendering
    // works even when events haven't fired yet. Called once at startup.
    let shown = 0;
    for (const node of this.nodes.values()) {
      node.visible = true;
      node.alpha = 1;
      shown++;
    }
    console.log(`[PixiAdapter] revealInitial: ${shown} nodes forced visible`);
  }

  onStateChange(change: StateChange): void {
    const node = this.nodes.get(change.target);
    if (!node) return;
    const p = change.props;

    if (typeof p.visible === "boolean") {
      node.visible = p.visible;
      if (!p.visible) {
        this.animating.delete(change.target);
        if (change.reason === "reset") {
          // Full reset of visual state
          const mask = (node as any)._ailex_mask as Graphics | undefined;
          const r = (node as any)._ailex_mask_radius as number | undefined;
          if (mask && typeof r === "number") {
            mask.clear();
            mask.circle(0, 0, r);
            mask.fill(0xffffff);
          }
          node.scale.set(this.isIconNode(node) ? this.iconScale : 1, this.isIconNode(node) ? this.iconScale : 1);
          node.alpha = 1;
          node.rotation = 0;
          const home = (node as any)._ailex_home as { x: number; y: number } | null;
          if (home) node.position.set(home.x, home.y);
          if ((node as any)._ailex_path) redrawStrokeAtProgress(node, 1);
          (node as any)._ailex_last_anim_scale = 1.0;
        }
      }
    }

    if (change.reason === "animation_progress") {
      this.animating.add(change.target);
    } else if (change.reason === "final") {
      this.animating.delete(change.target);
    }

    if (typeof p._progress === "number") {
      const action = change.action ?? this.activeAction.get(change.target) ?? "draw";
      this.applyMotion(node, p._progress, action);
    } else if (change.reason === "state") {
      // Instant state change (show without animation)
      if (typeof p.opacity === "number") node.alpha = p.opacity;
      if (typeof p.x === "number" && typeof p.y === "number") node.position.set(p.x, p.y);
      // Icons shown without motion should render at current slider scale
      if (this.isIconNode(node)) {
        node.scale.set(this.iconScale, this.iconScale);
        (node as any)._ailex_last_anim_scale = 1.0;
      }
    }
  }

  private applyMotion(node: Container, rawProgress: number, action: string): void {
    const t = Math.max(0, Math.min(1, rawProgress));
    const draw_kind = (node as any)._ailex_draw_kind as string | undefined;
    const home = (node as any)._ailex_home as { x: number; y: number } | null;
    const homeX = home?.x ?? 450;
    const homeY = home?.y ?? 300;
    const iconMult = this.isIconNode(node) ? this.iconScale : 1.0;

    const setScale = (s: number): void => {
      node.scale.set(s * iconMult, s * iconMult);
      (node as any)._ailex_last_anim_scale = s;
    };

    if (action === "pulse") {
      const wave = 0.5 + 0.5 * Math.cos(t * Math.PI * 4);
      node.alpha = 0.45 + 0.55 * wave;
      const s = 0.92 + 0.18 * wave;
      setScale(s);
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
      const from_x = homeX - 260;
      const eased = 1 - Math.pow(1 - t, 3);
      node.x = from_x + (homeX - from_x) * eased;
      node.y = homeY;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "move-left") {
      const from_x = homeX + 260;
      const eased = 1 - Math.pow(1 - t, 3);
      node.x = from_x + (homeX - from_x) * eased;
      node.y = homeY;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "bounce") {
      const eased = 1 - Math.pow(1 - t, 3);
      const overshoot = t > 0.72 ? Math.sin((t - 0.72) * Math.PI * 6) * 0.08 * (1 - t) : 0;
      setScale(Math.max(0.01, eased + overshoot));
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "fade-in") {
      node.alpha = t;
      // Text reveals feel more natural with a small upward slide
      const objType = (node as any)._ailex_object_type;
      if (objType === "text" || objType === "label") {
        if (home) {
          node.y = home.y + (1 - t) * 24;
          node.x = home.x;
        }
      }
      return;
    }

    if (action === "zoom-in") {
      const peak = 0.7;
      let s: number;
      if (t < peak) {
        s = 0.15 + 1.0 * (1 - Math.pow(1 - t / peak, 2));
      } else {
        s = 1.15 - 0.15 * ((t - peak) / (1 - peak));
      }
      setScale(s);
      node.alpha = Math.min(1, t * 3);
      return;
    }

    if (action === "zoom-out") {
      const eased = 1 - Math.pow(1 - t, 3);
      setScale(1.6 - 0.6 * eased);
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "sway") {
      if (home) { node.x = home.x + Math.sin(t * Math.PI * 4) * 24; node.y = home.y; }
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "spin") {
      node.rotation = t * Math.PI * 2;
      return;
    }

    // ---- NEW Phase 1c motions ----
    if (action === "drop-in") {
      const eased = 1 - Math.pow(1 - Math.min(1, t / 0.7), 3);
      const bounce = t > 0.7 ? Math.sin((t - 0.7) * Math.PI * 4) * 18 * (1 - t) : 0;
      node.y = homeY - 240 + 240 * eased + bounce;
      node.x = homeX;
      node.alpha = Math.min(1, t * 5);
      return;
    }

    if (action === "rise-up") {
      const eased = 1 - Math.pow(1 - Math.min(1, t / 0.7), 3);
      const overshoot = t > 0.7 ? Math.sin((t - 0.7) * Math.PI * 3) * 12 * (1 - t) : 0;
      node.y = homeY + 240 - 240 * eased - overshoot;
      node.x = homeX;
      node.alpha = Math.min(1, t * 5);
      return;
    }

    if (action === "flip-in-x") {
      const eased = 1 - Math.pow(1 - Math.min(1, t / 0.6), 2);
      node.scale.x = eased * iconMult;
      node.scale.y = 1 * iconMult;
      (node as any)._ailex_last_anim_scale = 1.0;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "flip-in-y") {
      const eased = 1 - Math.pow(1 - Math.min(1, t / 0.6), 2);
      node.scale.x = 1 * iconMult;
      node.scale.y = eased * iconMult;
      (node as any)._ailex_last_anim_scale = 1.0;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "shake") {
      const decay = 1 - t;
      node.x = homeX + Math.sin(t * Math.PI * 8) * 12 * decay;
      node.y = homeY;
      node.alpha = 1;
      return;
    }

    if (action === "wobble") {
      const decay = 1 - t;
      node.rotation = Math.sin(t * Math.PI * 6) * 0.32 * decay;
      node.alpha = Math.min(1, t * 4);
      return;
    }

    if (action === "burst") {
      let s: number;
      if (t < 0.4) s = 1 + (t / 0.4) * 0.6;
      else s = 1.6 - ((t - 0.4) / 0.6) * 0.6;
      setScale(s);
      node.alpha = 1;
      return;
    }

    if (action === "flow") {
      if (draw_kind === "stroke" && (node as any)._ailex_is_arrow) {
        redrawStrokeAtProgress(node, 1);
        this.updateFlowDot(node, t);
        return;
      }
      if (draw_kind === "stroke") redrawStrokeAtProgress(node, t);
      else if (draw_kind === "mask") {
        const mask = (node as any)._ailex_mask as Graphics | undefined;
        const r = (node as any)._ailex_mask_radius as number | undefined;
        if (mask && typeof r === "number") { mask.clear(); mask.circle(0, 0, r * t); mask.fill(0xffffff); }
      } else setScale(t);
      return;
    }

    // default: draw
    if (draw_kind === "stroke") redrawStrokeAtProgress(node, t);
    else if (draw_kind === "mask") {
      const mask = (node as any)._ailex_mask as Graphics | undefined;
      const r = (node as any)._ailex_mask_radius as number | undefined;
      if (mask && typeof r === "number") { mask.clear(); mask.circle(0, 0, r * t); mask.fill(0xffffff); }
    } else setScale(t);
  }

  private updateFlowDot(node: Container, progress: number): void {
    const pts = (node as any)._ailex_path as number[][] | undefined;
    const color = (node as any)._ailex_path_color as string | undefined;
    if (!pts || pts.length < 2 || !color) return;
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (total <= 0) return;
    const targetLen = total * progress;
    let walked = 0;
    let dotX = pts[0][0], dotY = pts[0][1];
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
    let dot = (node as any).__ailex_flow_dot as Graphics | undefined;
    if (!dot) {
      dot = new Graphics();
      (node as any).__ailex_flow_dot = dot;
      node.addChild(dot);
    }
    dot.clear();
    dot.circle(dotX, dotY, 8);
    dot.fill({ color, alpha: 0.95 });
    dot.circle(dotX, dotY, 14);
    dot.fill({ color, alpha: 0.25 });
  }

  onInstant(_f: InstantFired): void {}

  onAnimationStart(started: AnimationStarted): void {
    this.activeAction.set(started.target, started.action);
    this.animating.add(started.target);
  }
}
