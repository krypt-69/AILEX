import { packLesson, validatePackage } from "../src/packager.js";
import type { RawLessonInput, RawSection, RawEvent } from "../src/types.js";
import { resolvePhraseAnchor, resolveAudioInterval } from "../src/triggers.js";

let pass = 0, fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) { fail++; failures.push(name); console.log(`✗ ${name}\n  ${(e as Error).message}`); }
}
function assert(c: boolean, m: string): void { if (!c) throw new Error(m); }
function eq<T>(a: T, b: T, m: string): void {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${m}: expected ${sb}, got ${sa}`);
}
function close(a: number, b: number, m: string, tol = 0.01): void {
  if (Math.abs(a - b) > tol) throw new Error(`${m}: expected ~${b}, got ${a}`);
}

console.log("=== lpf-packager: image scene + phrase anchor tests ===\n");

// ────── Phrase anchor (Stage 1) ──────
test("resolvePhraseAnchor: exact phrase found", () => {
  const r = resolvePhraseAnchor({ phrase: "left ventricle" }, "The left ventricle pumps blood.");
  assert(r.ok, "should succeed");
  if (r.ok) { eq(r.start_token, 1, "start"); eq(r.end_token, 2, "end"); }
});

test("resolvePhraseAnchor: phrase not found → fail", () => {
  const r = resolvePhraseAnchor({ phrase: "right atrium" }, "The left ventricle pumps blood.");
  assert(!r.ok, "should fail");
});

test("resolvePhraseAnchor: ambiguous without disambiguation → fail", () => {
  const r = resolvePhraseAnchor({ phrase: "the heart" }, "The heart pumps. The heart rests.");
  assert(!r.ok, "should fail because 2 matches");
});

test("resolvePhraseAnchor: disambiguated by preceding_phrase", () => {
  const r = resolvePhraseAnchor(
    { phrase: "the heart", preceding_phrase: "then" },
    "The heart pumps. Then the heart rests.",
  );
  assert(r.ok, "should succeed");
  if (r.ok) eq(r.start_token, 4, "start points at 2nd 'the heart' (token index 4: the=4, heart=5)");
});

test("resolvePhraseAnchor: occurrence selects which match", () => {
  const r = resolvePhraseAnchor({ phrase: "the", occurrence: 3 }, "the cat saw the dog and the bird");
  assert(r.ok, "should succeed");
  if (r.ok) eq(r.start_token, 6, "3rd 'the'");
});

// ────── Audio alignment (Stage 2) ──────
function makeWords(arr: Array<[string, number, number]>) {
  return arr.map(([w, s, e]) => ({
    word: w,
    raw: { start: s, end: e },
    normalized: { start: s, end: e },
    segment_index: 0,
    rules_applied: [],
    mapping_method: "semantic" as const,
  }));
}

test("resolveAudioInterval: exact token match", () => {
  const words = makeWords([
    ["the", 0.1, 0.2], ["left", 0.2, 0.4], ["ventricle", 0.4, 0.9],
    ["pumps", 0.9, 1.2], ["blood", 1.2, 1.5],
  ]);
  const r = resolveAudioInterval(1, 2, "The left ventricle pumps blood.", words);
  assert(r.ok, "should succeed");
  if (r.ok) { close(r.at_s, 0.2, "at_s"); close(r.end_s, 0.9, "end_s"); }
});

test("resolveAudioInterval: whisper misheard → low coverage fail", () => {
  const words = makeWords([
    ["the", 0.1, 0.2], ["left", 0.2, 0.4], ["ven-trickle", 0.4, 0.9],
  ]);
  // narration says "left ventricle" but whisper split it; only "left" matches
  const r = resolveAudioInterval(1, 2, "The left ventricle pumps.", words);
  // 1 of 2 tokens matched = 50% coverage < 66% → fail
  assert(!r.ok, "should fail low coverage");
});

test("resolveAudioInterval: cross-segment tokens still align", () => {
  const words = makeWords([
    ["the", 0.1, 0.2], ["left", 0.2, 0.4],
    ["ventricle", 1.5, 2.0],  // gapped but present
  ]);
  const r = resolveAudioInterval(1, 2, "The left ventricle.", words);
  assert(r.ok, "should succeed");
  if (r.ok) { close(r.at_s, 0.2, "at_s"); close(r.end_s, 2.0, "end_s"); }
});

// ────── Image scene packing ──────
function makeImageSection(): RawSection {
  return {
    id: "s1",
    text: "The left ventricle pumps blood.",
    scene: {
      kind: "image_overlay",
      asset_id: "sha1:test",
      image_url: "/assets/test/heart.svg",
      viewBox: [0, 0, 1000, 800],
      components: [
        {
          id: "left_ventricle", name: "Left Ventricle",
          bbox: [400, 400, 600, 700],
          geometries: [{ kind: "svg_path", d: "M 500 500 L 600 700 L 400 700 Z" }],
        },
        {
          id: "right_ventricle", name: "Right Ventricle",
          bbox: [200, 400, 400, 700],
          geometries: [{ kind: "svg_path", d: "M 300 500 L 400 700 L 200 700 Z" }],
        },
      ],
    },
    audio_chunk_path: "/audio/s1.wav",
    audio_duration_s: 3.0,
    stt_words: [
      { word: "The", start: 0.1, end: 0.2 },
      { word: "left", start: 0.2, end: 0.4 },
      { word: "ventricle", start: 0.4, end: 0.9 },
      { word: "pumps", start: 0.9, end: 1.2 },
      { word: "blood.", start: 1.2, end: 1.5 },
    ],
    stt_segments: [{ text: "The left ventricle pumps blood.", start: 0, end: 1.5 }],
    events: [
      {
        id: "e_hl_lv", kind: "duration", action: "region_opacity",
        target: "left_ventricle",
        trigger: { phrase: "left ventricle" },
        duration: { seconds: 1.0 },
        payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.4 } },
      },
    ],
  };
}

test("image scene: packLesson succeeds with region event", () => {
  const pkg = packLesson({
    lesson: { title: "Test", objectives: [] },
    voice: "autumn", language: "en", sections: [makeImageSection()],
  });
  eq(pkg.sections.length, 1, "1 section");
  assert(pkg.sections[0].scene?.kind === "image_overlay", "scene set");
  eq(pkg.sections[0].scene!.components.length, 2, "2 components");
  eq(pkg.events.length, 1, "1 event");
});

test("image scene: initial_state has all components at 0", () => {
  const pkg = packLesson({
    lesson: { title: "Test", objectives: [] },
    voice: "autumn", language: "en", sections: [makeImageSection()],
  });
  const state = pkg.sections[0].initial_state;
  eq(state.left_ventricle.opacity, 0, "lv init opacity");
  eq(state.right_ventricle.opacity, 0, "rv init opacity");
});

test("image scene: phrase anchor resolves to audio interval", () => {
  const pkg = packLesson({
    lesson: { title: "Test", objectives: [] },
    voice: "autumn", language: "en", sections: [makeImageSection()],
  });
  // phrase "left ventricle" starts at 0.2 in the stt_words
  close(pkg.events[0].at_s, 0.2, "at_s aligned to 'left'");
});

test("image scene: validatePackage passes for clean chain", () => {
  const pkg = packLesson({
    lesson: { title: "Test", objectives: [] },
    voice: "autumn", language: "en", sections: [makeImageSection()],
  });
  const errs = validatePackage(pkg);
  eq(errs, [], "no validation errors");
});

// ────── Chaining validation ──────
test("chaining: from matches previous to → pass", () => {
  const input: RawLessonInput = {
    lesson: { title: "T", objectives: [] },
    voice: "autumn", language: "en",
    sections: [{
      ...makeImageSection(),
      audio_duration_s: 5.0,
      events: [
        { id: "e1", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 0.5 }, duration: { seconds: 1.0 },
          payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.4 } } },
        { id: "e2", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 2.5 }, duration: { seconds: 0.5 },
          payload: { property: "opacity", from: { opacity: 0.4 }, to: { opacity: 0 } } },
      ] as RawEvent[],
    }],
  };
  const pkg = packLesson(input);
  const errs = validatePackage(pkg);
  eq(errs, [], "chained events pass");
});

test("chaining: from mismatches previous to → fail", () => {
  const input: RawLessonInput = {
    lesson: { title: "T", objectives: [] },
    voice: "autumn", language: "en",
    sections: [{
      ...makeImageSection(),
      audio_duration_s: 5.0,
      events: [
        { id: "e1", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 0.5 }, duration: { seconds: 1.0 },
          payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.4 } } },
        { id: "e2", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 2.5 }, duration: { seconds: 0.5 },
          payload: { property: "opacity", from: { opacity: 0.9 }, to: { opacity: 0 } } },  // from mismatch
      ] as RawEvent[],
    }],
  };
  const pkg = packLesson(input);
  const errs = validatePackage(pkg);
  assert(errs.some(e => e.includes("from.opacity=0.9")), `expected mismatch error, got: ${errs.join("; ")}`);
});

test("chaining: overlapping events on same target+prop → fail", () => {
  const input: RawLessonInput = {
    lesson: { title: "T", objectives: [] },
    voice: "autumn", language: "en",
    sections: [{
      ...makeImageSection(),
      audio_duration_s: 5.0,
      events: [
        { id: "e1", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 0.5 }, duration: { seconds: 2.0 },
          payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.4 } } },
        { id: "e2", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 1.5 }, duration: { seconds: 0.5 },  // overlaps e1 (0.5-2.5)
          payload: { property: "opacity", from: { opacity: 0.4 }, to: { opacity: 0 } } },
      ] as RawEvent[],
    }],
  };
  const pkg = packLesson(input);
  const errs = validatePackage(pkg);
  assert(errs.some(e => e.includes("overlaps")), `expected overlap error, got: ${errs.join("; ")}`);
});

test("chaining: region event missing payload.property → fail", () => {
  const input: RawLessonInput = {
    lesson: { title: "T", objectives: [] },
    voice: "autumn", language: "en",
    sections: [{
      ...makeImageSection(),
      audio_duration_s: 5.0,
      events: [
        { id: "e1", kind: "duration" as const, action: "region_opacity", target: "left_ventricle",
          trigger: { at_s: 0.5 }, duration: { seconds: 1.0 },
          payload: { from: { opacity: 0 }, to: { opacity: 0.4 } } },  // missing property
      ] as RawEvent[],
    }],
  };
  const pkg = packLesson(input);
  const errs = validatePackage(pkg);
  assert(errs.some(e => e.includes("payload.property")), `expected property error, got: ${errs.join("; ")}`);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) { failures.forEach(f => console.log(`  - ${f}`)); process.exit(1); }
console.log("ALL PASS");
