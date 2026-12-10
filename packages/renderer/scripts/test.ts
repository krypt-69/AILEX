import { ContractRenderer } from "../src/contract.js";
import { TimelineEngine } from "@ailex/timeline-engine";
import type { LessonPackage } from "@ailex/timeline-engine";
import { FakeClock } from "@ailex/timeline-engine";

let pass = 0;
let fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try {
    fn();
    pass++;
    console.log(`✓ ${name}`);
  } catch (e) {
    fail++;
    failures.push(name);
    console.log(`✗ ${name}`);
    console.log(`  ${(e as Error).message}`);
  }
}

function assertEquals<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}: expected ${b}, got ${a}`);
}

function assertClose(actual: number, expected: number, msg: string, tol = 0.01): void {
  if (Math.abs(actual - expected) > tol) {
    throw new Error(`${msg}: expected ~${expected}, got ${actual}`);
  }
}

function fixture(): LessonPackage {
  return {
    audio: { duration_s: 10, chunks: [] },
    words: [],
    segments: [],
    sections: [
      {
        id: "s1",
        start_s: 0,
        end_s: 10,
        initial_state: {
          t1: { visible: false, fill: "#3b82f6", opacity: 1 },
          label1: { visible: false, text: "" },
        },
      },
    ],
    events: [
      { id: "e1", kind: "state", action: "show", target: "t1",
        at_s: 1.0, duration_s: null, payload: { visible: true } },
      { id: "e2", kind: "duration", action: "draw", target: "t1",
        at_s: 2.0, duration_s: 2.0, payload: {} },
      { id: "e3", kind: "transition", action: "fade", target: "t1",
        at_s: 6.0, duration_s: 1.0, payload: { opacity: 0 } },
    ],
    total_duration_s: 10,
  };
}

console.log("=== Ailex Phase B — Renderer Contract Tests ===\n");

test("resetTo initialises state", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { visible: false, fill: "#fff" } });
  const s = r.snapshot();
  assertEquals(s.t1.visible, false, "t1.visible");
  assertEquals(s.t1.fill, "#fff", "t1.fill");
});

test("resetTo clears prior state", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { visible: true } });
  r.resetTo({ t2: { visible: false } });
  const s = r.snapshot();
  assertEquals(s.t1, undefined, "t1 gone");
  assertEquals(s.t2.visible, false, "t2 exists");
});

test("applyState merges into existing state", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { visible: false, fill: "#fff" } });
  r.applyState({
    id: "e1", kind: "state", action: "show", target: "t1",
    at_s: 0, duration_s: null, payload: { visible: true },
  });
  const s = r.snapshot();
  assertEquals(s.t1.visible, true, "visible changed");
  assertEquals(s.t1.fill, "#fff", "fill preserved");
});

test("fireInstant emits without state change", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { visible: false } });
  const instants: string[] = [];
  r.subscribe({ onInstant: (f) => instants.push(f.event_id) });
  const before = JSON.stringify(r.snapshot());
  r.fireInstant(
    { id: "e_hl", kind: "instant", action: "highlight", target: "t1",
      at_s: 0, duration_s: null, payload: {} },
    false,
  );
  const after = JSON.stringify(r.snapshot());
  assertEquals(instants, ["e_hl"], "instant emitted");
  assertEquals(before, after, "state unchanged");
});

test("startAnimation registers active animation", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { visible: true, opacity: 1 } });
  const starts: string[] = [];
  r.subscribe({ onAnimationStart: (s) => starts.push(s.event_id) });
  r.startAnimation({
    id: "e_fade", kind: "transition", action: "fade", target: "t1",
    at_s: 2.0, duration_s: 2.0, payload: { opacity: 0 },
  });
  assertEquals(starts, ["e_fade"], "start emitted");
  assertEquals(r.getActiveAnimations(), ["e_fade"], "active registered");
});

test("applyInterpolatedState(0.5) interpolates numeric props", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { opacity: 1 } });
  r.applyInterpolatedState(
    { id: "e_fade", kind: "transition", action: "fade", target: "t1",
      at_s: 2.0, duration_s: 2.0, payload: { opacity: 0 } },
    0.5,
  );
  const s = r.snapshot();
  assertClose(s.t1.opacity as number, 0.5, "opacity at 0.5");
  assertClose(s.t1._progress as number, 0.5, "_progress at 0.5");
});

test("applyFinalState sets target props, removes from active", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { opacity: 1 } });
  r.startAnimation({
    id: "e_fade", kind: "transition", action: "fade", target: "t1",
    at_s: 2.0, duration_s: 2.0, payload: { opacity: 0 },
  });
  r.applyFinalState({
    id: "e_fade", kind: "transition", action: "fade", target: "t1",
    at_s: 2.0, duration_s: 2.0, payload: { opacity: 0 },
  });
  const s = r.snapshot();
  assertEquals(s.t1.opacity, 0, "opacity at final");
  assertEquals(s.t1._progress, 1, "_progress at final");
  assertEquals(r.getActiveAnimations(), [], "active cleared");
});

test("setAudioClock advances progress on active animations", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { opacity: 1 } });
  r.startAnimation({
    id: "e_fade", kind: "transition", action: "fade", target: "t1",
    at_s: 2.0, duration_s: 2.0, payload: { opacity: 0 },
  });
  r.setAudioClock(3.0);
  const s = r.snapshot();
  assertClose(s.t1.opacity as number, 0.5, "opacity at t=3");
  assertClose(s.t1._progress as number, 0.5, "_progress at t=3");
});

test("setAudioClock past end finalises and removes from active", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { opacity: 1 } });
  r.startAnimation({
    id: "e_fade", kind: "transition", action: "fade", target: "t1",
    at_s: 2.0, duration_s: 2.0, payload: { opacity: 0 },
  });
  r.setAudioClock(5.0);
  const s = r.snapshot();
  assertEquals(s.t1.opacity, 0, "opacity final");
  assertEquals(r.getActiveAnimations(), [], "active cleared");
});

test("applyInterpolatedState without prior startAnimation works (seek path)", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: { opacity: 1 } });
  r.applyInterpolatedState(
    { id: "e_fade", kind: "transition", action: "fade", target: "t1",
      at_s: 6.0, duration_s: 2.0, payload: { opacity: 0 } },
    0.5,
  );
  const s = r.snapshot();
  assertClose(s.t1.opacity as number, 0.5, "opacity from seek");
  assertEquals(r.getActiveAnimations(), ["e_fade"], "registered for resume");
});

test("subscription unsubscribe works", () => {
  const r = new ContractRenderer();
  r.resetTo({ t1: {} });
  const calls: string[] = [];
  const unsub = r.subscribe({ onStateChange: (c) => calls.push(c.target) });
  r.applyState({
    id: "e1", kind: "state", action: "show", target: "t1",
    at_s: 0, duration_s: null, payload: { visible: true },
  });
  unsub();
  r.applyState({
    id: "e2", kind: "state", action: "show", target: "t1",
    at_s: 0, duration_s: null, payload: { visible: false },
  });
  assertEquals(calls, ["t1"], "one call before unsub");
});

test("integration: engine drives contract — state at t=0", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.seekTo(0);
  const s = renderer.snapshot();
  assertEquals(s.t1.visible, false, "t1 hidden at 0");
  assertEquals(s.t1.opacity, 1, "opacity initial");
});

test("integration: state event fires at t=1.0", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.seekTo(1.0);
  assertEquals(renderer.getState("t1")?.visible, true, "t1 visible at 1.0");
});

test("integration: draw animation progress at t=3.0 is 0.5", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.seekTo(3.0);
  assertClose(renderer.getState("t1")?._progress as number, 0.5, "draw progress");
});

test("integration: fade transition at t=6.5 is 0.5", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.seekTo(6.5);
  assertClose(renderer.getState("t1")?.opacity as number, 0.5, "fade progress");
});

test("integration: fade transition at t=7.5 complete, opacity 0", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.seekTo(7.5);
  assertEquals(renderer.getState("t1")?.opacity, 0, "fade complete");
});

test("integration: play-through == fresh seek (state identical)", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.start();
  for (let i = 0; i < 70; i++) { clock.advance(0.1); engine.tick(); }
  clock.seek(7.0);
  engine.tick();
  const play_state = JSON.stringify(renderer.snapshot());

  const pkg2 = fixture();
  const clock2 = new FakeClock();
  const renderer2 = new ContractRenderer();
  const engine2 = new TimelineEngine(pkg2, clock2, renderer2);
  engine2.seekTo(7.0);
  const seek_state = JSON.stringify(renderer2.snapshot());

  assertEquals(play_state, seek_state, "play-through == fresh seek");
});

test("integration: determinism across multiple seeks", () => {
  const pkg = fixture();
  const clock = new FakeClock();
  const renderer = new ContractRenderer();
  const engine = new TimelineEngine(pkg, clock, renderer);

  engine.seekTo(3.0);
  const first = JSON.stringify(renderer.snapshot());

  engine.seekTo(1.0);
  engine.seekTo(5.0);
  engine.seekTo(3.0);
  const after = JSON.stringify(renderer.snapshot());

  assertEquals(first, after, "state identical after scramble");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log("\nALL PASS");
