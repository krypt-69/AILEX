import { parseHTML } from "linkedom";
import svgpath from "svgpath";
import type { Candidate, ExtractResult } from "./types.js";

type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

function multiply(a: Matrix, b: Matrix): Matrix {
  const [a1, b1, c1, d1, e1, f1] = a;
  const [a2, b2, c2, d2, e2, f2] = b;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

function parseOne(fn: string, args: number[]): Matrix {
  switch (fn) {
    case "matrix":    return [args[0], args[1], args[2], args[3], args[4], args[5]];
    case "translate": return [1, 0, 0, 1, args[0] ?? 0, args[1] ?? 0];
    case "scale":     return [args[0] ?? 1, 0, 0, args[1] ?? args[0] ?? 1, 0, 0];
    case "rotate": {
      const r = (args[0] ?? 0) * Math.PI / 180;
      const cos = Math.cos(r), sin = Math.sin(r);
      const cx = args[1] ?? 0, cy = args[2] ?? 0;
      const rot: Matrix = [cos, sin, -sin, cos, 0, 0];
      return multiply(multiply([1, 0, 0, 1, cx, cy], rot), [1, 0, 0, 1, -cx, -cy]);
    }
    case "skewX":     return [1, 0, Math.tan((args[0] ?? 0) * Math.PI / 180), 1, 0, 0];
    case "skewY":     return [1, Math.tan((args[0] ?? 0) * Math.PI / 180), 0, 1, 0, 0];
    default:          return IDENTITY;
  }
}

function parseTransform(s: string): Matrix {
  let m = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]+)\)/g;
  let match;
  while ((match = re.exec(s)) !== null) {
    const args = match[2].split(/[\s,]+/).map((x: string) => Number(x)).filter((n: number) => !isNaN(n));
    m = multiply(m, parseOne(match[1], args));
  }
  return m;
}

function ancestorMatrix(el: any): Matrix {
  const chain: Matrix[] = [];
  let cur = el;
  while (cur && cur.tagName && cur.tagName.toLowerCase() !== "svg") {
    const t = cur.getAttribute?.("transform");
    if (t) chain.unshift(parseTransform(t));
    cur = cur.parentElement;
  }
  // parent × child × ... × grandchild (leftmost applied first)
  let m = IDENTITY;
  for (const t of chain) m = multiply(m, t);
  return m;
}

function boundsOf(d: string): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  try {
    svgpath(d).abs().iterate((seg: any[]) => {
      for (let i = 1; i < seg.length; i += 2) {
        const x = seg[i], y = seg[i + 1];
        if (typeof x === "number" && typeof y === "number" && isFinite(x) && isFinite(y)) {
          if (x < minX) minX = x; if (y < minY) minY = y;
          if (x > maxX) maxX = x; if (y > maxY) maxY = y;
        }
      }
    });
  } catch { return [NaN, NaN, NaN, NaN]; }
  if (!isFinite(minX)) return [NaN, NaN, NaN, NaN];
  return [minX, minY, maxX, maxY];
}

function dFromShape(el: any): string {
  const tag = el.tagName.toLowerCase();
  if (tag === "path") return el.getAttribute("d") || "";
  if (tag === "circle") {
    const cx = +el.getAttribute("cx") || 0, cy = +el.getAttribute("cy") || 0, r = +el.getAttribute("r") || 0;
    return r > 0 ? `M ${cx - r} ${cy} A ${r} ${r} 0 1 0 ${cx + r} ${cy} A ${r} ${r} 0 1 0 ${cx - r} ${cy} Z` : "";
  }
  if (tag === "ellipse") {
    const cx = +el.getAttribute("cx") || 0, cy = +el.getAttribute("cy") || 0;
    const rx = +el.getAttribute("rx") || 0, ry = +el.getAttribute("ry") || 0;
    return rx > 0 && ry > 0 ? `M ${cx - rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx + rx} ${cy} A ${rx} ${ry} 0 1 0 ${cx - rx} ${cy} Z` : "";
  }
  if (tag === "rect") {
    const x = +el.getAttribute("x") || 0, y = +el.getAttribute("y") || 0;
    const w = +el.getAttribute("width") || 0, h = +el.getAttribute("height") || 0;
    return w > 0 && h > 0 ? `M ${x} ${y} L ${x + w} ${y} L ${x + w} ${y + h} L ${x} ${y + h} Z` : "";
  }
  if (tag === "polygon") {
    const pts = (el.getAttribute("points") || "").split(/[\s,]+/).map((x: string) => Number(x)).filter((n: number) => !isNaN(n));
    if (pts.length < 6) return "";
    let d = `M ${pts[0]} ${pts[1]}`;
    for (let i = 2; i < pts.length; i += 2) d += ` L ${pts[i]} ${pts[i + 1]}`;
    return d + " Z";
  }
  return "";
}

export function extractCandidates(sanitized: string): ExtractResult {
  const { document } = parseHTML(sanitized);
  const svg = document.querySelector("svg") as any;
  if (!svg) return { ok: false, viewBox: [0, 0, 0, 0], candidates: [], textCount: 0, reason: "no <svg> root" };

  const vb = svg.getAttribute("viewBox");
  let viewBox: [number, number, number, number];
  if (vb) {
    const p = vb.split(/[\s,]+/).map(Number);
    viewBox = [p[0] ?? 0, p[1] ?? 0, p[2] ?? 800, p[3] ?? 600];
  } else {
    const w = +svg.getAttribute("width") || 800;
    const h = +svg.getAttribute("height") || 600;
    viewBox = [0, 0, w, h];
  }
  const [vx, vy, vw, vh] = viewBox;
  const view_area = vw * vh;

  const textCount = svg.querySelectorAll("text").length;
  const candidates: Candidate[] = [];
  const els = svg.querySelectorAll("path, circle, ellipse, rect, polygon");

  let autoIdx = 0;
  els.forEach((el: any) => {
    if (el.getAttribute("display") === "none") return;
    if (el.getAttribute("visibility") === "hidden") return;
    if (parseFloat(el.getAttribute("opacity") || "1") === 0) return;

    const fill = el.getAttribute("fill");
    const stroke = el.getAttribute("stroke");
    if (fill === "none" && !stroke) return;

    const d0 = dFromShape(el);
    if (!d0) return;

    const ownT = el.getAttribute("transform");
    const ownM = ownT ? parseTransform(ownT) : IDENTITY;
    const fullM = multiply(ancestorMatrix(el.parentElement), ownM);
    const [a, b, c, d, e, f] = fullM;

    let transformed_d: string;
    try {
      transformed_d = svgpath(d0).matrix([a, b, c, d, e, f]).toString();
    } catch { return; }

    const bbox = boundsOf(transformed_d);
    if (bbox.some(isNaN)) return;

    const w = bbox[2] - bbox[0], h = bbox[3] - bbox[1];
    if (w < 6 || h < 6) return;                 // decorative micro-element
    if (w * h > view_area * 0.85) return;       // background

    const id = el.getAttribute("id") || `auto_${autoIdx++}`;

    candidates.push({
      id, tag: el.tagName.toLowerCase(),
      original_d: d0, transformed_d, bbox,
      fillRule: (el.getAttribute("fill-rule") as any) || "nonzero",
      fill: fill || undefined,
      stroke: stroke || undefined,
      strokeWidth: stroke ? (parseFloat(el.getAttribute("stroke-width") || "1")) : undefined,
      composed_transform: `matrix(${fullM.join(",")})`,
    });
  });

  return { ok: true, viewBox, candidates, textCount };
}
