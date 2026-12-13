import { packLesson, validatePackage } from "../src/packager.js";
import type {
  RawLessonInput, RawSection, RawEvent, RawSceneObject,
} from "../src/types.js";
import { TimelineEngine } from "@ailex/timeline-engine";
import { FakeClock } from "@ailex/timeline-engine";

// Inline mock renderer — structurally satisfies RendererContract.
// Decouples this test from @ailex/renderer, which transitively pulls in
// PixiJS. PixiJS references `navigator` at module-load time; Node has no
// `navigator`, so any import through the renderer package crashes the test.
class MockRenderer {
  private state = new Map<string, Record<string, unknown>>();
  resetTo(initial: Record<string, Record<string, unknown>>): void {
    this.state.clear();
    for (const [k, v] of Object.entries(initial)) this.state.set(k, { ...v });
  }
  applyState(ev: { target: string; payload: Record<string, unknown> }): void {
    const cur = this.state.get(ev.target) ?? {};
    this.state.set(ev.target, { ...cur, ...ev.payload });
  }
  fireInstant(_ev: unknown, _sm: boolean): void {}
  startAnimation(_ev: unknown): void {}
  applyInterpolatedState(_ev: unknown, _p: number): void {}
  applyFinalState(ev: { target: string; payload: Record<string, unknown> }): void {
    const cur = this.state.get(ev.target) ?? {};
    this.state.set(ev.target, { ...cur, ...ev.payload, _progress: 1 });
  }
  setAudioClock(_t: number): void {}
  getState(target: string): Record<string, unknown> | undefined {
    const s = this.state.get(target);
    return s ? { ...s } : undefined;
  }
}

let pass = 0, fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) {
    fail++; failures.push(name);
    console.log(`✗ ${name}`);
    console.log(`  ${(e as Error).message}`);
  }
}

function assertEq<T>(a: T, b: T, msg: string): void {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${msg}: expected ${sb}, got ${sa}`);
}

function assertClose(a: number, b: number, msg: string, tol = 0.01): void {
  if (Math.abs(a - b) > tol) throw new Error(`${msg}: expected ~${b}, got ${a}`);
}

function assertThrows(fn: () => void, pattern: RegExp, msg: string): void {
  let threw = false;
  let err = "";
  try { fn(); } catch (e) { threw = true; err = (e as Error).message; }
  if (!threw) throw new Error(`${msg}: expected throw, but none occurred`);
  if (!pattern.test(err)) throw new Error(`${msg}: wrong error "${err}" (expected pattern ${pattern})`);
}

function triangleObj(id: string, type: string = "triangle"): RawSceneObject {
  return { id, type, properties: { fill: "#3b82f6" }, position: { x: 400, y: 300 } };
}

function labelObj(id: string, text: string): RawSceneObject {
  return { id, type: "label", geometry: { text }, properties: { fill: "#111" } };
}

// STT for: "A triangle has three sides." (durations from earlier spike)
function triangleSttWords() {
  return [
    { word: "A", start: 0.40, end: 0.50 },
    { word: "triangle", start: 0.50, end: 0.90 },
    { word: "has", start: 0.90, end: 1.20 },
    { word: "three", start: 1.20, end: 1.44 },
    { word: "sides.", start: 1.44, end: 1.90 },
  ];
}

function triangleSttSegments() {
  return [{ text: "A triangle has three sides.", start: 0.00, end: 2.00 }];
}

// STT for: "Each side is the same length." (fictional but plausible)
function sidesSttWords() {
  return [
    { word: "Each", start: 0.30, end: 0.55 },
    { word: "side", start: 0.55, end: 0.85 },
    { word: "is", start: 0.85, end: 1.05 },
    { word: "the", start: 1.05, end: 1.25 },
    { word: "same", start: 1.25, end: 1.65 },
    { word: "length.", start: 1.65, end: 2.10 },
  ];
}

function sidesSttSegments() {
  return [{ text: "Each side is the same length.", start: 0.00, end: 2.20 }];
}

function buildSingleSectionInput(): RawLessonInput {
  return {
    lesson: { title: "Triangle Basics", objectives: ["Identify a triangle"] },
    voice: "autumn",
    language: "en",
    sections: [{
      id: "s1",
      text: "A triangle has three sides.",
      scene: {
        nvl_version: "0.1",
        objects: [triangleObj("t1"), labelObj("lbl1", "Triangle")],
        timeline: [],
      },
      audio_chunk_path: "/audio/s1.wav",
      audio_duration_s: 2.72,
      stt_words: triangleSttWords(),
      stt_segments: triangleSttSegments(),
      events: [
        {
          id: "show_t1", kind: "state", action: "show", target: "t1",
          trigger: { word: "triangle", occurrence: 1, anchor: "start" },
          payload: { visible: true },
        },
        {
          id: "draw_t1", kind: "duration", action: "draw", target: "t1",
          trigger: { word: "triangle", occurrence: 1, anchor: "start" },
          duration: {
            from: { word: "triangle", occurrence: 1, anchor: "start" },
            to: { word: "sides", occurrence: 1, anchor: "end" },
          },
          payload: {},
        },
        {
          id: "show_lbl1", kind: "state", action: "show", target: "lbl1",
          trigger: { word: "three", occurrence: 1, anchor: "start" },
          payload: { visible: true },
        },
      ],
    }],
  };
}

function buildTwoSectionInput(): RawLessonInput {
  const s1 = buildSingleSectionInput().sections[0];
  const s2: RawSection = {
    id: "s2",
    text: "Each side is the same length.",
    scene: {
      nvl_version: "0.1",
      objects: [triangleObj("t1"), labelObj("lbl2", "Equal sides")],
      timeline: [],
    },
    audio_chunk_path: "/audio/s2.wav",
    audio_duration_s: 2.45,
    stt_words: sidesSttWords(),
    stt_segments: sidesSttSegments(),
    events: [
      {
        id: "show_t1_s2", kind: "state", action: "show", target: "t1",
        trigger: { segment: 0, anchor: "start" },
        payload: { visible: true },
      },
      {
        id: "show_lbl2", kind: "state", action: "show", target: "lbl2",
        trigger: { word: "same", occurrence: 1, anchor: "start" },
        payload: { visible: true },
      },
    ],
  };
  return {
    ...buildSingleSectionInput(),
    sections: [s1, s2],
  };
}

console.log("=== Ailex Phase D — LPF Packager Tests ===\n");

test("float rounding: chunk sum 22.32 vs total 22.319 passes validation", () => {
  // Reproduces the real-world case where 3 decimals × 4 chunks sums to
  // a value 0.001 off from the cumulative total due to IEEE 754.
  const input = buildSingleSectionInput();
  // Add 3 more sections so we have 4 total, with fractional durations
  // that trigger the classic rounding artifact.
  const s1 = input.sections[0];
  s1.audio_duration_s = 5.44;
  const s2 = JSON.parse(JSON.stringify(s1));
  s2.id = "s2"; s2.text = "Next phrase.";
  s2.audio_duration_s = 5.55;
  const s3 = JSON.parse(JSON.stringify(s1));
  s3.id = "s3"; s3.text = "More content.";
  s3.audio_duration_s = 5.67;
  const s4 = JSON.parse(JSON.stringify(s1));
  s4.id = "s4"; s4.text = "Final phrase.";
  s4.audio_duration_s = 5.66;
  input.sections = [s1, s2, s3, s4];
  const pkg = packLesson(input);
  const errors = validatePackage(pkg);
  const chunk_errors = errors.filter(e => e.includes("chunk durations sum"));
  if (chunk_errors.length > 0) {
    throw new Error(`false-positive chunk sum error: ${chunk_errors[0]}`);
  }
});

test("single-section: package validates structurally", () => {
  const pkg = packLesson(buildSingleSectionInput());
  const errors = validatePackage(pkg);
  assertEq(errors, [], "validation errors");
});

test("single-section: total_duration_s equals chunk duration", () => {
  const pkg = packLesson(buildSingleSectionInput());
  assertClose(pkg.total_duration_s, 2.72, "total duration");
});

test("single-section: chunks recorded with path", () => {
  const pkg = packLesson(buildSingleSectionInput());
  assertEq(pkg.audio.chunks.length, 1, "chunk count");
  assertEq(pkg.audio.chunks[0].path, "/audio/s1.wav", "chunk path");
});

test("word trigger (start anchor) resolves to normalized start", () => {
  const pkg = packLesson(buildSingleSectionInput());
  const show = pkg.events.find(e => e.id === "show_t1")!;
  assertClose(show.at_s, 0.50, "show at triangle.start");
});

test("word trigger (end anchor) resolves to normalized end", () => {
  const pkg = packLesson(buildSingleSectionInput());
  const draw = pkg.events.find(e => e.id === "draw_t1")!;
  // duration span: from=triangle.start(0.50) to=sides.end(~1.90) → 1.40
  assertClose(draw.at_s, 0.50, "draw start at triangle.start");
  assertClose(draw.duration_s!, 1.40, "draw duration", 0.05);
});

test("duration span (from-to) computes correctly", () => {
  const pkg = packLesson(buildSingleSectionInput());
  const draw = pkg.events.find(e => e.id === "draw_t1")!;
  assertClose(draw.duration_s!, 1.40, "span duration", 0.05);
});

test("multiple events at distinct triggers order correctly", () => {
  const pkg = packLesson(buildSingleSectionInput());
  const ids_in_order = pkg.events.map(e => e.id);
  // show_t1 & draw_t1 both fire at 0.50 (id sort: draw_t1 before show_t1); show_lbl1 at ~1.20
  assertEq(ids_in_order, ["draw_t1", "show_t1", "show_lbl1"], "event order");
});

test("segment trigger (start anchor) resolves to segment start", () => {
  const pkg = packLesson(buildTwoSectionInput());
  const show = pkg.events.find(e => e.id === "show_t1_s2")!;
  // s2 starts at master t=2.72, segment 0 start (local 0) + 2.72 = 2.72
  assertClose(show.at_s, 2.72, "show at section 2 segment 0 start");
});

test("multi-section: word trigger in section 2 uses master timeline", () => {
  const pkg = packLesson(buildTwoSectionInput());
  const show = pkg.events.find(e => e.id === "show_lbl2")!;
  // s2 begins at 2.72, "same" starts at local 1.25 → master 3.97
  assertClose(show.at_s, 3.97, "label2 at same.start", 0.02);
});

test("multi-section: chunks have correct offsets", () => {
  const pkg = packLesson(buildTwoSectionInput());
  assertEq(pkg.audio.chunks.length, 2, "chunk count");
  assertClose(pkg.audio.chunks[0].start_s, 0.00, "chunk 0 start");
  assertClose(pkg.audio.chunks[1].start_s, 2.72, "chunk 1 start");
  assertClose(pkg.audio.chunks[1].duration_s, 2.45, "chunk 1 duration");
});

test("multi-section: total_duration_s = sum of section durations", () => {
  const pkg = packLesson(buildTwoSectionInput());
  assertClose(pkg.total_duration_s, 5.17, "total duration");
});

test("at_s trigger (section-local) resolves correctly", () => {
  const input = buildSingleSectionInput();
  input.sections[0].events.push({
    id: "hide_at_start", kind: "state", action: "hide", target: "t1",
    trigger: { at_s: 0.0 },
    payload: { visible: false },
  });
  const pkg = packLesson(input);
  const hide = pkg.events.find(e => e.id === "hide_at_start")!;
  assertClose(hide.at_s, 0.0, "at_s:0 resolves to section start");
});


test("word absent from STT AND script → fallback, no throw", () => {
  // Reproduces the real failure: AI wrote a trigger for a word that appears
  // nowhere. Before the fix, packager threw and killed the whole lesson.
  const input = buildSingleSectionInput();
  input.sections[0].events.push({
    id: "phantom_event", kind: "state", action: "show", target: "t1",
    trigger: { word: "only", occurrence: 1, anchor: "start" },
    payload: { visible: true },
  });
  const pkg = packLesson(input);
  const ev = pkg.events.find(e => e.id === "phantom_event");
  if (!ev) throw new Error("phantom_event missing from packed lesson");
  if (!(ev.at_s >= 0)) throw new Error(`fallback at_s must be >= 0, got ${ev.at_s}`);
  if (!(ev.at_s < pkg.total_duration_s)) {
    throw new Error(`fallback at_s must be < total, got ${ev.at_s} >= ${pkg.total_duration_s}`);
  }
});

test("word not in STT but in script → proportional fallback (no throw)", () => {
  const input = buildSingleSectionInput();
  // Script mentions "unique" but STT didn't transcribe it (STT words are fixed).
  input.sections[0].text = "A triangle has three sides including a unique signature.";
  input.sections[0].events.push({
    id: "fallback_test", kind: "state", action: "show", target: "t1",
    trigger: { word: "unique", occurrence: 1, anchor: "start" },
    payload: { visible: true },
  });
  const pkg = packLesson(input);
  const ev = pkg.events.find(e => e.id === "fallback_test");
  if (!ev) throw new Error("fallback_test event missing");
  if (!(ev.at_s > 0)) throw new Error(`fallback at_s should be > 0, got ${ev.at_s}`);
  if (!(ev.at_s < pkg.total_duration_s)) throw new Error(`fallback at_s should be < total, got ${ev.at_s}`);
});

test("acronym transcribed as letters → letters-as-words fallback", () => {
  const input = buildSingleSectionInput();
  input.sections[0].text = "First we set up AES for encryption.";
  input.sections[0].stt_words = [
    { word: "First", start: 0.30, end: 0.60 },
    { word: "we", start: 0.60, end: 0.75 },
    { word: "set", start: 0.75, end: 0.95 },
    { word: "up", start: 0.95, end: 1.10 },
    { word: "A", start: 1.10, end: 1.20 },
    { word: "E", start: 1.20, end: 1.30 },
    { word: "S", start: 1.30, end: 1.45 },
    { word: "for", start: 1.45, end: 1.65 },
    { word: "encryption", start: 1.65, end: 2.10 },
  ];
  input.sections[0].stt_segments = [{ text: "First we set up A E S for encryption.", start: 0.0, end: 2.2 }];
  // REPLACE events entirely — the default triangle triggers would fail because
  // "triangle" doesn't appear in the new AES-themed script or STT.
  input.sections[0].events = [{
    id: "aes_event", kind: "state", action: "show", target: "t1",
    trigger: { word: "aes", occurrence: 1, anchor: "start" },
    payload: { visible: true },
  }];
  const pkg = packLesson(input);
  const ev = pkg.events.find(e => e.id === "aes_event");
  if (!ev) throw new Error("aes_event missing");
  if (Math.abs(ev.at_s - 1.10) > 0.05) {
    throw new Error(`letters-as-words fallback expected ~1.10s, got ${ev.at_s}`);
  }
});

test("word not found in STT or script → falls back gracefully", () => {
  const input = buildSingleSectionInput();
  input.sections[0].events[0].trigger = {
    word: "nonexistent", occurrence: 1, anchor: "start",
  };
  const pkg = packLesson(input);  // must not throw
  const original_id = input.sections[0].events[0].id;
  const ev = pkg.events.find(e => e.id === original_id);
  if (!ev) throw new Error(`event ${original_id} missing from packed lesson`);
  if (ev.at_s < 0 || ev.at_s >= pkg.total_duration_s) {
    throw new Error(`fallback at_s ${ev.at_s} out of range [0, ${pkg.total_duration_s})`);
  }
});

test("segment index out of range → falls back gracefully", () => {
  const input = buildSingleSectionInput();
  input.sections[0].events.push({
    id: "bad_segment", kind: "state", action: "show", target: "t1",
    trigger: { segment: 99, anchor: "start" },
    payload: { visible: true },
  });
  const pkg = packLesson(input);  // must not throw
  const ev = pkg.events.find(e => e.id === "bad_segment");
  if (!ev) throw new Error("bad_segment missing from packed lesson");
  if (ev.at_s < 0 || ev.at_s >= pkg.total_duration_s) {
    throw new Error(`fallback at_s ${ev.at_s} out of range [0, ${pkg.total_duration_s})`);
  }
});

test("event target not in scene → throws", () => {
  const input = buildSingleSectionInput();
  input.sections[0].events.push({
    id: "bad_target", kind: "state", action: "show", target: "nope",
    trigger: { word: "triangle", occurrence: 1, anchor: "start" },
    payload: { visible: true },
  });
  assertThrows(
    () => packLesson(input),
    /target 'nope' not in section/,
    "missing target",
  );
});

test("duration required for transition kind → throws", () => {
  const input = buildSingleSectionInput();
  input.sections[0].events.push({
    id: "bad_transition", kind: "transition", action: "fade", target: "t1",
    trigger: { word: "triangle", occurrence: 1, anchor: "start" },
    payload: { opacity: 0 },
  });
  assertThrows(
    () => packLesson(input),
    /requires a duration spec/,
    "missing duration",
  );
});

test("initial state hides all objects by default", () => {
  const pkg = packLesson(buildSingleSectionInput());
  assertEq(pkg.sections[0].initial_state.t1.visible, false, "t1 hidden");
  assertEq(pkg.sections[0].initial_state.lbl1.visible, false, "lbl1 hidden");
});

test("determinism: pack twice → identical JSON", () => {
  const a = packLesson(buildSingleSectionInput());
  const b = packLesson(buildSingleSectionInput());
  assertEq(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)), "identical");
});

test("integration: packed lesson drives engine and renderer", () => {
  const pkg = packLesson(buildSingleSectionInput());
  const clock = new FakeClock();
  const renderer = new MockRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);

  engine.seekTo(0);
  assertEq(renderer.getState("t1")?.visible, false, "t1 hidden at 0");

  engine.seekTo(0.55);  // just past show_t1 @ 0.50
  assertEq(renderer.getState("t1")?.visible, true, "t1 visible at 0.55");

  engine.seekTo(1.30);  // past show_lbl1 @ ~1.20
  assertEq(renderer.getState("lbl1")?.visible, true, "lbl1 visible at 1.30");

  engine.seekTo(0);
  assertEq(renderer.getState("t1")?.visible, false, "t1 hidden after seek back to 0");
});

test("integration: cross-section playback state via engine", () => {
  const pkg = packLesson(buildTwoSectionInput());
  const clock = new FakeClock();
  const renderer = new MockRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);

  engine.seekTo(2.75);  // s2 just started, show_t1_s2 fired at 2.72
  assertEq(renderer.getState("t1")?.visible, true, "s2 t1 visible");
  // lbl2 exists in s2's initial_state (all objects default hidden),
  // but its show event fires at 3.97 — so it must still be invisible here.
  assertEq(renderer.getState("lbl2")?.visible, false, "lbl2 not yet visible at 2.75");

  engine.seekTo(4.10);  // past show_lbl2 @ 3.97
  assertEq(renderer.getState("lbl2")?.visible, true, "lbl2 visible at 4.10");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log("\nALL PASS");
