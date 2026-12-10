import { Graphics, Text, TextStyle, Container } from "pixi.js";
import type { SceneObject } from "@ailex/nvl-schema";

export function buildObject(obj: SceneObject): Container {
  switch (obj.type) {
    case "triangle": {
      const g = new Graphics();
      const side = obj.geometry?.side ?? 200;
      const h = (Math.sqrt(3) / 2) * side;
      g.poly([0, -h / 2, -side / 2, h / 2, side / 2, h / 2]);
      g.fill(obj.properties?.fill ?? "#3b82f6");
      if (obj.properties?.stroke) {
        g.stroke({ color: obj.properties.stroke, width: obj.properties.strokeWidth ?? 2 });
      }
      const c = new Container();
      c.addChild(g);
      return c;
    }
    case "circle": {
      const g = new Graphics();
      const r = obj.geometry?.radius ?? 100;
      g.circle(0, 0, r);
      g.fill(obj.properties?.fill ?? "#3b82f6");
      if (obj.properties?.stroke) {
        g.stroke({ color: obj.properties.stroke, width: obj.properties.strokeWidth ?? 2 });
      }
      const c = new Container();
      c.addChild(g);
      return c;
    }
    case "square":
    case "rectangle": {
      const g = new Graphics();
      const w = obj.geometry?.width ?? obj.geometry?.side ?? 180;
      const h = obj.geometry?.height ?? obj.geometry?.side ?? 180;
      g.rect(-w / 2, -h / 2, w, h);
      g.fill(obj.properties?.fill ?? "#3b82f6");
      if (obj.properties?.stroke) {
        g.stroke({ color: obj.properties.stroke, width: obj.properties.strokeWidth ?? 2 });
      }
      const c = new Container();
      c.addChild(g);
      return c;
    }
    case "line":
    case "arrow": {
      const g = new Graphics();
      const pts = obj.geometry?.points ?? [{ x: -100, y: 0 }, { x: 100, y: 0 }];
      g.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, pts[i].y);
      g.stroke({ color: obj.properties?.stroke ?? "#1e3a8a", width: obj.properties?.strokeWidth ?? 2 });
      const c = new Container();
      c.addChild(g);
      return c;
    }
    case "text":
    case "label": {
      const style = new TextStyle({
        fill: obj.properties?.fill ?? "#111827",
        fontSize: 24,
        fontFamily: "system-ui",
      });
      const t = new Text({ text: (obj.geometry as any)?.text ?? "", style });
      const c = new Container();
      c.addChild(t);
      return c;
    }
    default: {
      return new Container();
    }
  }
}
