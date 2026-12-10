import type { GeneratedLessonPlan, GeneratedSection, GeneratedObject } from "./types.js";

const ALLOWED_TYPES = new Set([
  "triangle", "circle", "square", "rectangle", "line", "arrow", "text", "label",
  "icon", "emoji",
]);

const ALLOWED_STATE_ACTIONS = new Set(["show"]);
const ALLOWED_DURATION_ACTIONS = new Set(["draw", "pulse", "slide-in", "bounce", "fade-in", "zoom-in", "zoom-out", "move-right", "move-left", "sway", "spin", "flow"]);

export function validatePlan(p: unknown): string[] {
  const errors: string[] = [];
  if (typeof p !== "object" || p === null) {
    return ["top-level is not an object"];
  }
  const obj = p as Record<string, unknown>;

  if (typeof obj.title !== "string" || obj.title.length < 2) {
    errors.push("title: must be a non-empty string");
  }
  if (typeof obj.description !== "string") {
    errors.push("description: must be a string");
  }
  if (!Array.isArray(obj.objectives)) {
    errors.push("objectives: must be an array");
  } else {
    obj.objectives.forEach((o, i) => {
      if (typeof o !== "string") errors.push(`objectives[${i}]: must be string`);
    });
  }
  if (!Array.isArray(obj.sections) || obj.sections.length === 0) {
    errors.push("sections: must be a non-empty array");
    return errors;
  }
  if (obj.sections.length > 8) {
    errors.push("sections: at most 8 allowed");
  }

  (obj.sections as unknown[]).forEach((sec, i) => {
    errors.push(...validateSection(sec, i));
  });

  return errors;
}

function validateSection(sec: unknown, i: number): string[] {
  const errors: string[] = [];
  const pre = `sections[${i}]`;
  if (typeof sec !== "object" || sec === null) {
    return [`${pre}: not an object`];
  }
  const s = sec as Partial<GeneratedSection>;

  if (typeof s.narration !== "string" || s.narration.length < 20) {
    errors.push(`${pre}.narration: string, min 20 chars`);
  } else if (s.narration.length > 260) {
    errors.push(`${pre}.narration: max 260 chars, got ${s.narration.length}`);
  }
  if (!Array.isArray(s.objects) || s.objects.length === 0) {
    errors.push(`${pre}.objects: non-empty array required`);
    return errors;
  }
  if (!Array.isArray(s.events) || s.events.length === 0) {
    errors.push(`${pre}.events: non-empty array required`);
    return errors;
  }

  const ids = new Set<string>();
  s.objects.forEach((o, j) => {
    errors.push(...validateObject(o, `${pre}.objects[${j}]`));
    if (o && typeof o === "object" && "id" in o) ids.add((o as any).id);
  });

  s.events.forEach((ev, j) => {
    if (!ev || typeof ev !== "object") {
      errors.push(`${pre}.events[${j}]: not an object`);
      return;
    }
    const e = ev as any;
    if (typeof e.id !== "string") errors.push(`${pre}.events[${j}].id: string`);
    if (e.kind !== "state" && e.kind !== "duration") {
      errors.push(`${pre}.events[${j}].kind: "state" or "duration", got ${e.kind}`);
    }
    if (typeof e.target !== "string" || !ids.has(e.target)) {
      errors.push(`${pre}.events[${j}].target: "${e.target}" not in section's objects`);
    }
    if (!e.trigger || typeof e.trigger !== "object") {
      errors.push(`${pre}.events[${j}].trigger: object required`);
    } else if (typeof e.trigger.word !== "string") {
      errors.push(`${pre}.events[${j}].trigger.word: string required`);
    }

    if (e.kind === "state") {
      if (!ALLOWED_STATE_ACTIONS.has(e.action)) {
        errors.push(`${pre}.events[${j}].action: state events only accept "show", got "${e.action}"`);
      }
    } else {
      if (!ALLOWED_DURATION_ACTIONS.has(e.action)) {
        errors.push(`${pre}.events[${j}].action: duration events accept draw|pulse|slide-in|bounce|fade-in, got "${e.action}"`);
      }
      if (!e.duration || typeof e.duration.seconds !== "number" || e.duration.seconds <= 0) {
        errors.push(`${pre}.events[${j}]: kind=duration requires duration.seconds > 0`);
      }
    }
  });
  return errors;
}

function validateObject(o: unknown, pre: string): string[] {
  if (!o || typeof o !== "object") return [`${pre}: not an object`];
  const errors: string[] = [];
  const obj = o as Partial<GeneratedObject>;
  if (typeof obj.id !== "string" || obj.id.length === 0) {
    errors.push(`${pre}.id: string required`);
  }
  if (typeof obj.type !== "string" || !ALLOWED_TYPES.has(obj.type)) {
    errors.push(`${pre}.type: must be one of ${[...ALLOWED_TYPES].join("|")}, got "${obj.type}"`);
  }
  if (!obj.geometry || typeof obj.geometry !== "object") {
    errors.push(`${pre}.geometry: object required`);
  } else {
    const g = obj.geometry as Record<string, unknown>;
    const t = obj.type as string;
    if ((t === "text" || t === "label") && typeof g.text !== "string") {
      errors.push(`${pre}.geometry.text: string required for ${t}`);
    }
    if (t === "icon" && typeof g.name !== "string") {
      errors.push(`${pre}.geometry.name: string required for icon (e.g. "key")`);
    }
    if (t === "emoji" && (typeof g.char !== "string" || [...g.char].length === 0)) {
      errors.push(`${pre}.geometry.char: non-empty string required for emoji`);
    }
    if (t === "line" || t === "arrow") {
      if (!Array.isArray(g.points) || g.points.length < 2) {
        errors.push(`${pre}.geometry.points: 2+ coordinate pairs required`);
      }
    }
  }
  return errors;
}
