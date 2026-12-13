import type {
  GeneratedLessonPlan, GeneratedObject, GeneratedSection, GeneratedEvent, EventAction,
} from "./types.js";
import { lookupConcept } from "./conceptMap.js";

/** Actions the user explicitly rejects. Convert to safe replacements. */
const HATED_ACTIONS = new Set(["slide-in", "move-right", "move-left"]);

/** Text always uses this one action — no exceptions. */
const TEXT_ACTION: EventAction = "fade-in";

export function postProcessConcepts(plan: GeneratedLessonPlan): GeneratedLessonPlan {
  return {
    ...plan,
    sections: plan.sections.map((s) => {
      let out = transformConcepts(s);
      out = ensureMotionDiversity(out);
      out = replaceZoomActions(out);
      out = killHatedActions(out);
      out = forceTextFadeIn(out);
      out = autoLabelIcons(out);
      out = applyZoneLayout(out);
      return out;
    }),
  };
}

// ---- 1. Concept → icon (rectangle representing a thing becomes an icon) ----
function transformConcepts(section: GeneratedSection): GeneratedSection {
  const labels = section.objects.filter((o) => o.type === "label" || o.type === "text");
  const transformed = section.objects.map((obj) => {
    if (obj.type !== "rectangle" && obj.type !== "square") return obj;
    const id_lower = obj.id.toLowerCase();
    if (id_lower.includes("step") || id_lower.includes("frame")) return obj;
    const w = Number(obj.geometry?.width) || Number(obj.geometry?.side) || 100;
    const h = Number(obj.geometry?.height) || Number(obj.geometry?.side) || 100;
    if (w > 300 || h > 200) return obj;
    if (!obj.properties?.fill) return obj;
    const concept = findNearbyConcept(obj, labels);
    if (concept) return makeIcon(obj, concept);
    const fromId = lookupConcept(obj.id);
    if (fromId) return makeIcon(obj, fromId);
    return obj;
  });
  return { ...section, objects: transformed };
}

// ---- 2. Motion diversity: at least 2 distinct duration actions per section ----
function ensureMotionDiversity(section: GeneratedSection): GeneratedSection {
  const durationActions = new Set(
    section.events.filter((e) => e.kind === "duration").map((e) => e.action),
  );
  const objectsWithMotion = new Set(
    section.events.filter((e) => e.kind === "duration").map((e) => e.target),
  );
  let needed = Math.max(0, 2 - durationActions.size);
  if (needed === 0) return section;

  const pool: EventAction[] = ["bounce", "fade-in", "draw", "pulse"];
  let poolIdx = 0;
  const newEvents = section.events.map((e) => {
    if (needed <= 0) return e;
    if (e.kind !== "state" || e.action !== "show") return e;
    if (objectsWithMotion.has(e.target)) return e;
    const obj = section.objects.find((o) => o.id === e.target);
    let action: EventAction = pool[poolIdx % pool.length];
    poolIdx++;
    if (obj?.type === "icon" || obj?.type === "emoji") action = "bounce";
    else if (obj?.type === "arrow") action = "flow";
    else if (obj?.type === "text" || obj?.type === "label") action = TEXT_ACTION;
    durationActions.add(action);
    needed--;
    objectsWithMotion.add(e.target);
    return {
      ...e,
      kind: "duration" as const,
      action,
      duration: { seconds: obj?.type === "arrow" ? 1.6 : 0.7 },
    } as GeneratedEvent;
  });
  return { ...section, events: newEvents };
}

// ---- 3. Kill zoom (dated) — replace with bounce/drop/rise ----
function replaceZoomActions(section: GeneratedSection): GeneratedSection {
  const alternatives: EventAction[] = ["bounce", "fade-in", "draw", "pulse"];
  let idx = 0;
  const events = section.events.map((ev) => {
    if (ev.kind === "duration" && (ev.action === "zoom-in" || ev.action === "zoom-out")) {
      const replacement = alternatives[idx % alternatives.length];
      idx++;
      return { ...ev, action: replacement };
    }
    return ev;
  });
  return { ...section, events };
}

// ---- 4. Kill user-hated animations (slide-in, move-right, move-left) ----
function killHatedActions(section: GeneratedSection): GeneratedSection {
  const events = section.events.map((ev) => {
    if (ev.kind !== "duration" || !HATED_ACTIONS.has(ev.action)) return ev;
    const obj = section.objects.find((o) => o.id === ev.target);
    let replacement: EventAction = "fade-in";
    if (obj?.type === "icon" || obj?.type === "emoji") replacement = "bounce";
    else if (obj?.type === "arrow" || obj?.type === "line") replacement = "flow";
    else if (obj?.type === "text" || obj?.type === "label") replacement = TEXT_ACTION;
    else if (obj?.type === "triangle" || obj?.type === "circle" || obj?.type === "rectangle") replacement = "draw";
    return { ...ev, action: replacement };
  });
  return { ...section, events };
}

// ---- 5. Force all text/label actions to one single animation ----
function forceTextFadeIn(section: GeneratedSection): GeneratedSection {
  const textIds = new Set(
    section.objects.filter((o) => o.type === "text" || o.type === "label").map((o) => o.id),
  );
  const events = section.events.map((ev) => {
    if (!textIds.has(ev.target)) return ev;
    if (ev.kind !== "duration") return ev;
    if (ev.action === TEXT_ACTION) return ev;
    return { ...ev, action: TEXT_ACTION };
  });
  return { ...section, events };
}

// ---- 6. Auto-label icons using the icon name (so it's never blank) ----
function autoLabelIcons(section: GeneratedSection): GeneratedSection {
  const objects = section.objects.map((o) => {
    if (o.type === "icon" && !o.properties?.label) {
      const name = String(o.geometry?.name ?? "");
      return {
        ...o,
        properties: { ...(o.properties ?? {}), label: name || "icon" },
      };
    }
    return o;
  });
  return { ...section, objects };
}

// ---- 7. Zone layout: deterministic placement by object role ----
function applyZoneLayout(section: GeneratedSection): GeneratedSection {
  const W = 900;

  const bigLabels = section.objects.filter((o) => {
    if (o.type !== "label" && o.type !== "text") return false;
    return (Number(o.properties?.fontSize) || 28) >= 40;
  });
  const smallLabels = section.objects.filter((o) => {
    if (o.type !== "label" && o.type !== "text") return false;
    return (Number(o.properties?.fontSize) || 28) < 40;
  });
  const icons = section.objects.filter((o) => o.type === "icon" || o.type === "emoji");
  const arrows = section.objects.filter((o) => o.type === "arrow" || o.type === "line");
  const other = section.objects.filter((o) => {
    return !bigLabels.includes(o) && !smallLabels.includes(o) && !icons.includes(o) && !arrows.includes(o);
  });

  // ZONE 1: big labels / title — top band
  const titleY = 100;
  bigLabels.forEach((o, i) => {
    o.position = { x: W / 2, y: titleY + i * 60 };
  });

  // ZONE 2: icons — middle band, spread horizontally, with reserved spacing
  const iconY = 280;
  if (icons.length > 0) {
    const maxIconSize = Math.max(
      ...icons.map((o) => Number(o.properties?.size) || 140),
    );
    const minGap = Math.max(40, maxIconSize * 0.4);
    const step = Math.min(W / Math.max(icons.length, 1), maxIconSize + minGap);
    const totalW = step * (icons.length - 1);
    const startX = W / 2 - totalW / 2;
    icons.forEach((o, i) => {
      o.position = { x: startX + i * step, y: iconY };
    });
  }

  // ZONE 3: small labels / text points — stacked below icons
  const textStartY = icons.length > 0 ? 430 : 380;
  const textStep = 52;
  smallLabels.forEach((o, i) => {
    o.position = { x: W / 2, y: textStartY + i * textStep };
  });

  // ZONE 4: other shapes — center of icon band
  other.forEach((o, i) => {
    o.position = { x: W / 2 + (i - (other.length - 1) / 2) * 180, y: iconY };
  });

  // ZONE 5: connectors — between consecutive icons
  if (arrows.length > 0 && icons.length >= 2) {
    arrows.forEach((arrow, i) => {
      const from = icons[Math.min(i, icons.length - 2)].position!;
      const to = icons[Math.min(i + 1, icons.length - 1)].position!;
      arrow.geometry = {
        points: [[from.x + 80, from.y], [to.x - 80, to.y]],
      };
    });
  } else if (arrows.length > 0) {
    arrows.forEach((arrow, i) => {
      arrow.geometry = {
        points: [[W / 2 - 120, 280 + i * 40], [W / 2 + 120, 280 + i * 40]],
      };
    });
  }

  return { ...section, objects: section.objects };
}

// ---- helpers ----
function findNearbyConcept(rect: GeneratedObject, labels: GeneratedObject[]): string | null {
  const rectPos = rect.position;
  if (!rectPos) return null;
  for (const label of labels) {
    const labelPos = label.position;
    if (!labelPos) continue;
    const dx = Math.abs(labelPos.x - rectPos.x);
    const dy = Math.abs(labelPos.y - rectPos.y);
    if (dx < 180 && dy < 200) {
      const text = String(label.geometry?.text ?? "");
      const concept = lookupConcept(text);
      if (concept) return concept;
    }
  }
  return null;
}

function makeIcon(original: GeneratedObject, iconName: string): GeneratedObject {
  const w = Number(original.geometry?.width) || Number(original.geometry?.side) || 140;
  const size = Math.max(130, Math.min(w * 1.4, 200));
  return {
    ...original,
    type: "icon",
    geometry: { name: iconName },
    properties: {
      ...(original.properties ?? {}),
      size,
      stroke: (original.properties?.fill as string) ?? undefined,
      label: iconName,
    },
  };
}
