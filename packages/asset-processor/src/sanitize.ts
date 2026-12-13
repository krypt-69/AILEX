import createDOMPurify from "dompurify";
import { parseHTML } from "linkedom";

export interface SanitizeResult {
  ok: boolean;
  sanitized?: string;
  reason?: string;
}

// Tags that affect GEOMETRY — reject the file, because stripping them would
// change which pixels are actually covered and produce wrong highlights.
const REJECT_TAGS = ["use", "mask", "clippath", "image", "foreignobject"];

// Tags that affect APPEARANCE only — safe to strip. The overlay supplies its
// own fills and strokes, so drop shadows, patterns, and arrow markers are
// irrelevant to the paths we extract.
const STRIP_TAGS = ["filter", "marker", "pattern", "symbol"];

const MAX_BYTES = 5 * 1024 * 1024;

export function sanitizeSvg(raw: string): SanitizeResult {
  if (raw.length > MAX_BYTES) {
    return { ok: false, reason: `file too large (>${MAX_BYTES} bytes)` };
  }

  const lower = raw.toLowerCase();

  // Reject geometry-affecting features on the RAW input.
  for (const tag of REJECT_TAGS) {
    if (lower.includes(`<${tag}`) || lower.includes(`<${tag} `)) {
      return { ok: false, reason: `unsupported geometry: <${tag}>` };
    }
  }
  // Strip appearance-affecting tags before parsing.
  let working = raw;
  for (const tag of STRIP_TAGS) {
    const re = new RegExp(`<${tag}\\b[^>]*>.*?</${tag}>`, "gis");
    const reEmpty = new RegExp(`<${tag}\\b[^>]*/>`, "gi");
    working = working.replace(re, "").replace(reEmpty, "");
  }

  if (!lower.includes("<svg")) {
    return { ok: false, reason: "no <svg> element in file" };
  }

  const { window } = parseHTML(`<!DOCTYPE html><html><body></body></html>`);
  const DOMPurify = createDOMPurify(window as any);
  const clean = DOMPurify.sanitize(working, {
    USE_PROFILES: { svg: true },
    KEEP_CONTENT: true,
  });

  return { ok: true, sanitized: clean };
}
