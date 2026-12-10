import type { GeneratedLessonPlan, GeneratedObject, GeneratedSection } from "./types.js";
import { lookupConcept } from "./conceptMap.js";

/**
 * Convert rectangles that are being used to represent a named concept into
 * actual icons. Strategy: for each rectangle with a fill color, find the
 * nearest label/text sibling whose text matches a known concept, and swap
 * the rectangle for an icon of that concept. Preserves layout, id, position,
 * and (as a caption) the original label.
 *
 * Also handles rectangles whose own id names a concept (e.g. "water_box").
 */
export function postProcessConcepts(plan: GeneratedLessonPlan): GeneratedLessonPlan {
  return {
    ...plan,
    sections: plan.sections.map(transformSection),
  };
}

function transformSection(section: GeneratedSection): GeneratedSection {
  const labels = section.objects.filter(
    (o) => o.type === "label" || o.type === "text",
  );

  const transformed = section.objects.map((obj) => {
    if (obj.type !== "rectangle" && obj.type !== "square") return obj;

    // Skip obvious structural rectangles (very large, or explicitly "step"/"box")
    const id_lower = obj.id.toLowerCase();
    if (id_lower.includes("step") || id_lower.includes("frame")) return obj;
    const w = Number(obj.geometry?.width) || Number(obj.geometry?.side) || 100;
    const h = Number(obj.geometry?.height) || Number(obj.geometry?.side) || 100;
    if (w > 300 || h > 200) return obj;  // likely a container/banner

    // Only consider rectangles that have a visible fill (concept viz, not outline)
    if (!obj.properties?.fill) return obj;

    // Look for a concept from nearby label
    const concept = findNearbyConcept(obj, labels);
    if (concept) {
      return makeIcon(obj, concept);
    }

    // Fallback: concept from the id itself (e.g. "water_box" → water → droplet)
    const fromId = lookupConcept(obj.id);
    if (fromId) {
      return makeIcon(obj, fromId);
    }

    return obj;
  });

  // Second pass: bump existing icons/emoji to at least 100px, force arrows to flow
  const finalObjects = transformed.map((o) => {
    if (o.type === "icon") {
      const cur = Number(o.properties?.size) || 96;
      if (cur < 100) {
        return { ...o, properties: { ...(o.properties ?? {}), size: 110 } };
      }
      return o;
    }
    if (o.type === "emoji") {
      const cur = Number(o.properties?.size) || 120;
      if (cur < 100) {
        return { ...o, properties: { ...(o.properties ?? {}), size: 120 } };
      }
      return o;
    }
    return o;
  });

  // Arrow events: change action "draw" to "flow" so arrows visibly carry motion
  const arrowIds = new Set(
    finalObjects.filter((o) => o.type === "arrow").map((o) => o.id),
  );
  const adjustedEvents = section.events.map((ev) => {
    if (arrowIds.has(ev.target) && ev.kind === "duration" && ev.action === "draw") {
      return { ...ev, action: "flow" as const };
    }
    return ev;
  });

  return { ...section, objects: finalObjects, events: adjustedEvents };
}

function findNearbyConcept(
  rect: GeneratedObject,
  labels: GeneratedObject[],
): string | null {
  const rectPos = rect.position;
  if (!rectPos) return null;
  for (const label of labels) {
    const labelPos = label.position;
    if (!labelPos) continue;
    const dx = Math.abs(labelPos.x - rectPos.x);
    const dy = Math.abs(labelPos.y - rectPos.y);
    if (dx < 120 && dy < 140) {
      const text = String(label.geometry?.text ?? "");
      const concept = lookupConcept(text);
      if (concept) return concept;
    }
  }
  return null;
}

function makeIcon(original: GeneratedObject, iconName: string): GeneratedObject {
  const w = Number(original.geometry?.width)
    || Number(original.geometry?.side)
    || 140;
  // Icons should be BIG — they carry the illustration weight
  const size = Math.max(100, Math.min(w * 1.4, 160));
  return {
    ...original,
    type: "icon",
    geometry: { name: iconName },
    properties: {
      ...(original.properties ?? {}),
      size,
      stroke: (original.properties?.fill as string) ?? undefined,
    },
  };
}
