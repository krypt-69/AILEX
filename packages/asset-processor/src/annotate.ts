import type { Candidate } from "./types.js";

// Builds an annotated SVG as a string. No native rasterizer needed — the
// output is a plain .svg file that opens in any browser.
//
// Injecting badges as a string (not via DOM) avoids linkedom's SVG
// serialization edge cases and keeps the module free of native deps.
export function makeContactSheet(
  sanitizedSvg: string,
  candidates: Candidate[],
  viewBox: [number, number, number, number],
): string {
  const [vx, vy, vw, vh] = viewBox;

  if (!/<\/svg>\s*$/i.test(sanitizedSvg)) {
    throw new Error("makeContactSheet: sanitized SVG has no closing </svg>");
  }

  // White background under everything, then candidates tinted + badged
  const overlays: string[] = [];
  overlays.push(
    `<rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="white"/>`,
  );

  candidates.forEach((c, i) => {
    const hue = Math.round((i * 360) / Math.max(1, candidates.length));
    const tint = `hsl(${hue},75%,45%)`;
    const sw = Math.max(1, vw / 800);

    overlays.push(
      `<path d="${c.transformed_d}" fill="${tint}" fill-opacity="0.35" ` +
      `stroke="${tint}" stroke-width="${sw}" fill-rule="${c.fillRule}"/>`,
    );

    const cx = (c.bbox[0] + c.bbox[2]) / 2;
    const cy = (c.bbox[1] + c.bbox[3]) / 2;
    const r = Math.max(12, vw / 50);

    overlays.push(
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="black"/>`,
    );
    overlays.push(
      `<text x="${cx}" y="${cy + r * 0.35}" font-size="${Math.round(r * 1.2)}" ` +
      `font-family="sans-serif" font-weight="700" fill="white" ` +
      `text-anchor="middle">${i + 1}</text>`,
    );
  });

  // Guarantee xmlns on the root (DOMPurify sometimes drops it)
  let out = sanitizedSvg;
  if (!/xmlns\s*=/.test(out.slice(0, 500))) {
    out = out.replace(/<svg\b/, '<svg xmlns="http://www.w3.org/2000/svg"');
  }

  // Inject overlays immediately before the closing </svg>
  return out.replace(/<\/svg>\s*$/i, overlays.join("") + "</svg>");
}
