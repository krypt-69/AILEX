import { Container, Graphics, Text, TextStyle } from "pixi.js";
import type { RawObjectDef } from "@ailex/timeline-engine";
import { lightTheme } from "@ailex/design-system";
import { svgForIcon, DEFAULT_ICON, ICON_PATHS } from "./iconRegistry.js";

const theme = lightTheme;

function attachMask(c: Container, g: Graphics, radius: number): void {
  const mask = new Graphics();
  mask.circle(0, 0, radius);
  mask.fill(0xffffff);
  c.addChild(mask);
  g.mask = mask;
  (c as any)._ailex_mask = mask;
  (c as any)._ailex_mask_radius = radius;
  (c as any)._ailex_draw_kind = "mask";
}

function dist(a: number[], b: number[]): number {
  return Math.sqrt((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2);
}

function drawArrowHead(g: Graphics, pts: number[][], color: string): void {
  if (pts.length < 2) return;
  const [x1, y1] = pts[pts.length - 2];
  const [x2, y2] = pts[pts.length - 1];
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const head = 16;
  const wing = Math.PI / 7;
  g.moveTo(x2, y2);
  g.lineTo(x2 - head * Math.cos(angle - wing), y2 - head * Math.sin(angle - wing));
  g.lineTo(x2 - head * Math.cos(angle + wing), y2 - head * Math.sin(angle + wing));
  g.closePath();
  g.fill(color);
}

export function buildSceneObject(obj: RawObjectDef): Container | null {
  if (obj.type === "camera") return null;

  const c = new Container();
  c.label = obj.id;
  if (obj.position) c.position.set(obj.position.x, obj.position.y);
  (c as any)._ailex_home = obj.position ? { x: obj.position.x, y: obj.position.y } : null;
  (c as any)._ailex_object_type = obj.type;

  const props = obj.properties ?? {};
  const geom = obj.geometry ?? {};

  const fill = (props.fill as string) ?? theme.palette.objectDefault;
  const stroke = (props.stroke as string) ?? theme.palette.primaryDark;
  const sw = (props.strokeWidth as number) ?? 3;
  const textColor = (props.fill as string) ?? theme.palette.text;

  if (obj.type === "triangle") {
    const g = new Graphics();
    const side = (geom.side as number) ?? 200;
    const h = (Math.sqrt(3) / 2) * side;
    g.poly([0, -h / 2, -side / 2, h / 2, side / 2, h / 2]);
    g.fill(fill);
    g.stroke({ color: stroke, width: sw });
    c.addChild(g);
    attachMask(c, g, Math.sqrt((side / 2) ** 2 + (h / 2) ** 2) + 10);
  } else if (obj.type === "line") {
    const g = new Graphics();
    const pts = (geom.points as number[][]) ?? [[-50, 0], [50, 0]];
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke({ color: stroke, width: sw });
    c.addChild(g);
    (c as any)._ailex_path = pts;
    (c as any)._ailex_path_color = stroke;
    (c as any)._ailex_path_width = sw;
    (c as any)._ailex_draw_kind = "stroke";
  } else if (obj.type === "arrow") {
    const g = new Graphics();
    const pts = (geom.points as number[][]) ?? [[-80, 0], [80, 0]];
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke({ color: stroke, width: sw });
    drawArrowHead(g, pts, stroke);
    c.addChild(g);
    (c as any)._ailex_path = pts;
    (c as any)._ailex_path_color = stroke;
    (c as any)._ailex_path_width = sw;
    (c as any)._ailex_draw_kind = "stroke";
    (c as any)._ailex_is_arrow = true;
  } else if (obj.type === "label" || obj.type === "text") {
    const style = new TextStyle({
      fill: textColor,
      fontSize: (props.fontSize as number) ?? 28,
      fontFamily: theme.typography.fontFamily,
      fontWeight: (((props.fontWeight as string) ?? "600") as any),
      align: "center",
      wordWrap: true,
      wordWrapWidth: (props.wordWrapWidth as number) ?? 760,
    });
    const t = new Text({ text: (geom.text as string) ?? "", style });
    t.anchor.set(0.5, 0.5);
    c.addChild(t);
    (c as any)._ailex_draw_kind = "scale";
  } else if (obj.type === "icon") {
    const name = (geom.name as string) ?? DEFAULT_ICON;
    const size = (props.size as number) ?? 120;
    const color = (props.stroke as string) ?? theme.palette.primary;
    const svgName = name in ICON_PATHS ? name : DEFAULT_ICON;
    const svg = svgForIcon(svgName, size, color);
    const g = new Graphics();
    try {
      (g as any).svg(svg);
    } catch (e) {
      console.warn(`[sceneBuilder] icon "${svgName}" failed via SVG:`, (e as Error).message);
      g.circle(0, 0, size / 2);
      g.fill(color);
    }
    g.pivot.set(size / 2, size / 2);
    c.addChild(g);

    // Persistent label below the icon — always visible when icon is visible
    const labelText = (props.label as string) ?? svgName;
    const labelStyle = new TextStyle({
      fill: theme.palette.text,
      fontSize: 18,
      fontFamily: theme.typography.fontFamily,
      fontWeight: "600",
      align: "center",
    });
    const label = new Text({ text: labelText, style: labelStyle });
    label.anchor.set(0.5, 0);
    label.position.set(0, size / 2 + 10);
    c.addChild(label);
    (c as any)._ailex_has_label = true;
    (c as any)._ailex_label_text = labelText;

    (c as any)._ailex_draw_kind = "scale";
  } else if (obj.type === "emoji") {
    const char = (geom.char as string) ?? "❓";
    const size = (props.size as number) ?? 140;
    const style = new TextStyle({
      fill: theme.palette.text,
      fontSize: size,
      fontFamily: theme.typography.emojiFamily,
      align: "center",
    });
    const t = new Text({ text: char, style });
    t.anchor.set(0.5, 0.5);
    c.addChild(t);

    const labelText = (props.label as string) ?? "";
    if (labelText) {
      const labelStyle = new TextStyle({
        fill: theme.palette.text,
        fontSize: 18,
        fontFamily: theme.typography.fontFamily,
        fontWeight: "600",
        align: "center",
      });
      const label = new Text({ text: labelText, style: labelStyle });
      label.anchor.set(0.5, 0);
      label.position.set(0, size / 2 + 10);
      c.addChild(label);
    }

    (c as any)._ailex_draw_kind = "scale";
  } else if (obj.type === "circle") {
    const g = new Graphics();
    const r = (geom.radius as number) ?? 30;
    g.circle(0, 0, r);
    g.fill(fill);
    if (props.stroke) g.stroke({ color: stroke, width: sw });
    c.addChild(g);
    attachMask(c, g, r + 10);
  } else if (obj.type === "rectangle" || obj.type === "square") {
    const g = new Graphics();
    const w = (geom.width as number) ?? (geom.side as number) ?? 160;
    const h = (geom.height as number) ?? (geom.side as number) ?? 80;
    g.rect(-w / 2, -h / 2, w, h);
    g.fill(fill);
    if (props.stroke) g.stroke({ color: stroke, width: sw });
    c.addChild(g);
    attachMask(c, g, Math.sqrt((w / 2) ** 2 + (h / 2) ** 2) + 10);
  }

  if (props.visible === false) c.visible = false;
  return c;
}

/** Redraw a line/arrow progressively, tracing from start to `progress` of total length. */
export function redrawStrokeAtProgress(container: Container, progress: number): void {
  const pts = (container as any)._ailex_path as number[][] | undefined;
  const color = (container as any)._ailex_path_color as string | undefined;
  const sw = (container as any)._ailex_path_width as number | undefined;
  if (!pts || pts.length < 2 || !color || !sw) return;

  const g = container.children[0] as Graphics;
  if (!g) return;

  let total = 0;
  for (let i = 1; i < pts.length; i++) total += dist(pts[i - 1], pts[i]);
  const target = total * Math.max(0, Math.min(1, progress));

  g.clear();
  g.moveTo(pts[0][0], pts[0][1]);
  let walked = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = dist(pts[i - 1], pts[i]);
    if (walked + seg <= target) {
      g.lineTo(pts[i][0], pts[i][1]);
      walked += seg;
    } else {
      const frac = seg > 0 ? (target - walked) / seg : 0;
      const x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * frac;
      const y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * frac;
      g.lineTo(x, y);
      break;
    }
  }
  g.stroke({ color, width: sw });
  if (progress > 0.95) drawArrowHead(g, pts, color);
}
