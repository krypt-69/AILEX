import type { ImageLessonDraft, ManifestComponent } from "./types.js";

const FUNCTIONAL_VERBS = new Set([
  "pump", "pumps", "pumping", "pumped",
  "receive", "receives", "receiving", "received",
  "carry", "carries", "carrying", "carried",
  "send", "sends", "sending", "sent",
  "move", "moves", "moving", "moved",
  "flow", "flows", "flowing", "flowed",
  "collect", "collects", "collecting", "collected",
  "deliver", "delivers", "delivering", "delivered",
  "contract", "contracts", "contracting", "contracted",
  "relax", "relaxes", "relaxing", "relaxed",
  "transport", "transports", "transporting", "transported",
  "return", "returns", "returning", "returned",
  "enter", "enters", "entering", "entered",
  "exit", "exits", "exiting", "exited",
  "distribute", "distributes", "distributing", "distributed",
  "supply", "supplies", "supplying", "supplied",
  "filter", "filters", "filtering", "filtered",
  "oxygenate", "oxygenates", "oxygenating", "oxygenated",
  "protect", "protects", "protecting", "protected",
  "control", "controls", "controlling", "controlled",
  "connect", "connects", "connecting", "connected",
  "link", "links", "linking", "linked",
  "contain", "contains", "containing", "contained",
  "separate", "separates", "separating", "separated",
  "push", "pushes", "pushing", "pushed",
  "pull", "pulls", "pulling", "pulled",
  "draw", "draws", "drawing", "drew", "drawn",
  "bring", "brings", "bringing", "brought",
  "take", "takes", "taking", "took", "taken",
  "give", "gives", "giving", "gave", "given",
  "allow", "allows", "allowing", "allowed",
  "prevent", "prevents", "preventing", "prevented",
  "open", "opens", "opening", "opened",
  "close", "closes", "closing", "closed",
  "block", "blocks", "blocking", "blocked",
]);

const CONNECTOR_PATTERNS = [
  /\bthen\b/i, /\bnext\b/i, /\bso\b/i, /\bbecause\b/i, /\bwhich\b/i,
  /\btherefore\b/i, /\bas a result\b/i, /\bthis means\b/i,
  /\bthis allows\b/i, /\bthis is why\b/i, /\bin turn\b/i,
  /\bfinally\b/i, /\bafter\b/i, /\bbefore\b/i, /\bwhile\b/i,
  /\bduring\b/i, /\bwhen\b/i,
];

const LABEL_STARTERS = [
  /^here is /i, /^this is /i, /^the \w+ is (here|there|shown)/i,
  /^the \w+ (appears|shows|represents)/i,
];

function tokenizeWords(s: string): string[] {
  return s.toLowerCase().match(/[a-z]+/g) ?? [];
}

function sectionIsTeaching(text: string, componentName: string): { ok: boolean; reason?: string } {
  const trimmed = text.trim();
  if (trimmed.length < 60) return { ok: false, reason: `too short (${trimmed.length} chars, need 60+)` };
  if (trimmed.length > 200) return { ok: false, reason: `too long (${trimmed.length} chars, max 200)` };

  // Not just the component name
  if (trimmed.toLowerCase() === componentName.toLowerCase()) {
    return { ok: false, reason: "section is just the component name" };
  }

  // Not a label-style opener
  for (const pat of LABEL_STARTERS) {
    if (pat.test(trimmed)) return { ok: false, reason: `label-style opener ("${trimmed.slice(0, 30)}...")` };
  }

  // Must have either a functional verb OR a connector
  const words = tokenizeWords(trimmed);
  const hasVerb = words.some(w => FUNCTIONAL_VERBS.has(w));
  const hasConnector = CONNECTOR_PATTERNS.some(p => p.test(trimmed));

  if (!hasVerb && !hasConnector) {
    return { ok: false, reason: "no functional verb or connector — sounds like a label, not teaching" };
  }

  return { ok: true };
}

export function validateImageLessonDraft(
  draft: unknown,
  components: ManifestComponent[],
): string[] {
  const errors: string[] = [];

  if (typeof draft !== "object" || draft === null) {
    return ["top-level is not an object"];
  }
  const d = draft as Partial<ImageLessonDraft>;

  if (typeof d.title !== "string" || d.title.length < 2 || d.title.length > 60) {
    errors.push("title: string, 2-60 chars");
  }
  if (typeof d.description !== "string" || d.description.length < 10) {
    errors.push("description: string, min 10 chars");
  }
  if (!Array.isArray(d.objectives) || d.objectives.length < 1) {
    errors.push("objectives: non-empty array");
  }
  if (!Array.isArray(d.sections) || d.sections.length < 3 || d.sections.length > 5) {
    errors.push(`sections: 3-5 required, got ${Array.isArray(d.sections) ? d.sections.length : "?"}`);
    return errors;
  }

  const componentIds = new Set(components.map(c => c.id));
  const componentNames = new Map(components.map(c => [c.id, c.name]));

  let prev_focus: string | null = null;
  for (let i = 0; i < d.sections.length; i++) {
    const s = d.sections[i];
    const pre = `sections[${i}]`;
    if (typeof s !== "object" || s === null) {
      errors.push(`${pre}: not an object`);
      continue;
    }
    if (typeof s.text !== "string") {
      errors.push(`${pre}.text: string required`);
      continue;
    }
    // Accept null focus_component when this is an image_only lesson (no components)
    if (componentIds.size === 0) {
      if (s.focus_component !== null && s.focus_component !== undefined) {
        // Accept any value; it's just narrative
      }
    } else {
      if (typeof s.focus_component !== "string" || !componentIds.has(s.focus_component)) {
        errors.push(`${pre}.focus_component: "${s.focus_component}" not in components`);
        continue;
      }
    }
    if (typeof s.trigger_phrase !== "string" || s.trigger_phrase.length === 0) {
      errors.push(`${pre}.trigger_phrase: non-empty string required`);
      continue;
    }
    // Trigger must be substring of text (case-insensitive)
    if (!s.text.toLowerCase().includes(s.trigger_phrase.toLowerCase())) {
      errors.push(`${pre}.trigger_phrase "${s.trigger_phrase}" is not a substring of ${pre}.text`);
      continue;
    }
    // Teaching quality (skip component-name check for image_only mode where
    // focus_component is null)
    const focusName = s.focus_component ? (componentNames.get(s.focus_component) ?? s.focus_component) : "";
    const teaching = sectionIsTeaching(s.text, focusName || "the diagram");
    if (!teaching.ok) {
      errors.push(`${pre}: ${teaching.reason}`);
      continue;
    }
    // Warn if same focus twice in a row — allowed but discouraged
    if (prev_focus === s.focus_component) {
      // Not an error, but hint
      // (skip to avoid blocking valid lessons)
    }
    prev_focus = s.focus_component;
  }

  return errors;
}
