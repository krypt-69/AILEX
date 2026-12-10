import { Application, Container } from "pixi.js";
import type { Scene, SceneObject } from "@ailex/nvl-schema";
import { buildObject } from "./objects.js";

export class NvlRenderer {
  app: Application;
  root: Container;
  objects = new Map<string, Container>();
  private ready = false;

  constructor(app: Application) {
    this.app = app;
    this.root = new Container();
    this.app.stage.addChild(this.root);
  }

  async init() {
    await this.app.init({
      background: "#ffffff",
      resizeTo: window,
      antialias: true,
    });
    this.ready = true;
  }

  /** Build all objects for a scene. Does not schedule timeline events. */
  loadScene(scene: Scene) {
    if (!this.ready) throw new Error("NvlRenderer.init() not awaited");
    for (const container of this.objects.values()) container.destroy();
    this.objects.clear();
    this.root.removeChildren();

    for (const obj of scene.objects) {
      const node = buildObject(obj);
      if (obj.position) node.position.set(obj.position.x, obj.position.y);
      if (obj.properties?.opacity !== undefined) node.alpha = obj.properties.opacity;
      if (obj.properties?.rotation !== undefined) node.rotation = obj.properties.rotation;
      if (obj.properties?.scale !== undefined) node.scale.set(obj.properties.scale);
      this.objects.set(obj.id, node);
      this.root.addChild(node);
    }
  }

  /** Minimal deterministic seek: reconstruct scene state at time t. */
  seekTo(scene: Scene, t: number) {
    this.loadScene(scene);
    // Apply all events whose time <= t. Motion is applied instantly at end state
    // for this first-cut renderer (Phase 1); real interpolation arrives with the timeline engine.
    for (const ev of scene.timeline) {
      if (ev.at > t) continue;
      const node = ev.target ? this.objects.get(ev.target) : undefined;
      if (!node) continue;
      if (ev.op === "animate" && ev.motion === "fade") {
        node.alpha = 0;
      }
      if (ev.op === "animate" && ev.motion === "move" && ev.props) {
        const to = ev.props as { x?: number; y?: number };
        if (to.x !== undefined) node.x = to.x;
        if (to.y !== undefined) node.y = to.y;
      }
      if (ev.op === "animate" && ev.motion === "rotate" && ev.props) {
        const to = ev.props as { angle?: number };
        if (to.angle !== undefined) node.rotation = to.angle;
      }
    }
  }

  destroy() {
    this.app.destroy(true, { children: true });
  }
}
