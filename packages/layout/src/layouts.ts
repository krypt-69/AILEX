export type LayoutKind = "row" | "column" | "grid" | "circle" | "left-right";

export interface LayoutHint {
  kind: LayoutKind;
  group: string;
  order?: number;
  columns?: number;
  gap?: number;
  center?: { x: number; y: number };
}

export interface LayoutableObject {
  id: string;
  type: string;
  geometry?: Record<string, unknown>;
  properties?: Record<string, unknown>;
  position?: { x: number; y: number };
  layout?: LayoutHint;
}

export interface ResolvedObject extends LayoutableObject {
  position: { x: number; y: number };
}

const CANVAS_W = 900;
const CANVAS_H = 600;
const DEFAULT_GAP = 40;
const DEFAULT_CENTER = { x: CANVAS_W / 2, y: CANVAS_H / 2 };

export function defaultSize(obj: LayoutableObject): { w: number; h: number } {
  const geom = obj.geometry ?? {};
  switch (obj.type) {
    // Reserve 2x slot so the icon-size slider can grow icons up to 1.9x
    // without overlapping neighbours. Rendered icon uses declared size;
    // the extra reserved space is the icon's growth headroom.
    case "icon": {
      const s = (obj.properties?.size as number) ?? 120;
      return { w: s * 2, h: s * 2 };
    }
    case "emoji": {
      const s = (obj.properties?.size as number) ?? 140;
      return { w: s * 2, h: s * 2 };
    }
    case "label":
    case "text": return { w: 220, h: 48 };
    case "circle": {
      const r = (geom.radius as number) ?? 30;
      return { w: r * 2, h: r * 2 };
    }
    case "square": {
      const s = (geom.side as number) ?? 100;
      return { w: s, h: s };
    }
    case "rectangle": {
      const w = (geom.width as number) ?? 140;
      const h = (geom.height as number) ?? 80;
      return { w, h };
    }
    case "triangle": {
      const side = (geom.side as number) ?? 140;
      return { w: side, h: side * 0.866 };
    }
    case "line":
    case "arrow": {
      const pts = (geom.points as number[][]) ?? [];
      if (pts.length < 2) return { w: 100, h: 10 };
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return { w: Math.abs(Math.max(...xs) - Math.min(...xs)), h: Math.abs(Math.max(...ys) - Math.min(...ys)) };
    }
    default: return { w: 100, h: 100 };
  }
}

function computePositions(
  kind: LayoutKind,
  sizes: Array<{ w: number; h: number }>,
  gap: number,
  center: { x: number; y: number },
  columns: number,
): Array<{ x: number; y: number }> {
  const n = sizes.length;
  const out: Array<{ x: number; y: number }> = [];

  if (kind === "row" || kind === "left-right") {
    const totalW = sizes.reduce((s, sz) => s + sz.w, 0) + gap * Math.max(0, n - 1);
    let x = center.x - totalW / 2;
    for (const sz of sizes) {
      out.push({ x: x + sz.w / 2, y: center.y });
      x += sz.w + gap;
    }
    return out;
  }

  if (kind === "column") {
    const totalH = sizes.reduce((s, sz) => s + sz.h, 0) + gap * Math.max(0, n - 1);
    let y = center.y - totalH / 2;
    for (const sz of sizes) {
      out.push({ x: center.x, y: y + sz.h / 2 });
      y += sz.h + gap;
    }
    return out;
  }

  if (kind === "grid") {
    const cols = Math.max(1, columns);
    const rows = Math.ceil(n / cols);
    const colW = Array(cols).fill(0) as number[];
    const rowH = Array(rows).fill(0) as number[];
    for (let i = 0; i < n; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      colW[c] = Math.max(colW[c], sizes[i].w);
      rowH[r] = Math.max(rowH[r], sizes[i].h);
    }
    const totalW = colW.reduce((s, w) => s + w, 0) + gap * (cols - 1);
    const totalH = rowH.reduce((s, h) => s + h, 0) + gap * (rows - 1);
    const startX = center.x - totalW / 2;
    const startY = center.y - totalH / 2;
    for (let i = 0; i < n; i++) {
      const c = i % cols;
      const r = Math.floor(i / cols);
      const xBefore = colW.slice(0, c).reduce((s, w) => s + w + gap, 0);
      const yBefore = rowH.slice(0, r).reduce((s, h) => s + h + gap, 0);
      out.push({
        x: startX + xBefore + colW[c] / 2,
        y: startY + yBefore + rowH[r] / 2,
      });
    }
    return out;
  }

  if (kind === "circle") {
    const radius = Math.max(140, 40 + n * 20);
    for (let i = 0; i < n; i++) {
      const angle = (i / Math.max(1, n)) * Math.PI * 2 - Math.PI / 2;
      out.push({
        x: center.x + radius * Math.cos(angle),
        y: center.y + radius * Math.sin(angle),
      });
    }
    return out;
  }

  return computePositions("row", sizes, gap, center, columns);
}

export function resolveLayouts(objects: LayoutableObject[]): ResolvedObject[] {
  const groups = new Map<string, LayoutableObject[]>();
  const loose: LayoutableObject[] = [];

  for (const o of objects) {
    if (o.layout) {
      if (!groups.has(o.layout.group)) groups.set(o.layout.group, []);
      groups.get(o.layout.group)!.push(o);
    } else {
      loose.push(o);
    }
  }

  const out: ResolvedObject[] = [];

  for (const [, members] of groups) {
    const sorted = [...members].sort(
      (a, b) => (a.layout!.order ?? 0) - (b.layout!.order ?? 0),
    );
    const head = sorted[0].layout!;
    const kind = head.kind;
    const cols = head.columns ?? 2;
    const gap = head.gap ?? DEFAULT_GAP;
    const center = head.center ?? DEFAULT_CENTER;

    const sizes = sorted.map(defaultSize);
    const positions = computePositions(kind, sizes, gap, center, cols);

    for (let i = 0; i < sorted.length; i++) {
      const original = sorted[i];
      // If explicit position is given, respect it (rare; layout usually wins).
      const pos = original.position ?? positions[i];
      out.push({ ...original, position: pos });
    }
  }

  for (const o of loose) {
    out.push({
      ...o,
      position: o.position ?? { ...DEFAULT_CENTER },
    });
  }

  return out;
}
