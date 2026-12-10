import { AudioClock } from "../src/audioClock.js";
import { FakeAudioContext } from "../src/fakes.js";
import { TimelineEngine, FakeClock } from "@ailex/timeline-engine";
import type { LessonPackage } from "@ailex/timeline-engine";

let pass = 0;
let fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void): void {
  try { fn(); pass++; console.log(`✓ ${name}`); }
  catch (e) {
    fail++; failures.push(name);
    console.log(`✗ ${name}`);
    console.log(`  ${(e as Error).message}`);
  }
}

function assertClose(actual: number, expected: number, msg: string, tol = 0.001): void {
  if (Math.abs(actual - expected) > tol) {
    throw new Error(`${msg}: expected ~${expected}, got ${actual}`);
  }
}

function assertEq<T>(a: T, b: T, msg: string): void {
  const sa = JSON.stringify(a), sb = JSON.stringify(b);
  if (sa !== sb) throw new Error(`${msg}: expected ${sb}, got ${sa}`);
}

console.log("=== Ailex Phase C — Audio Clock Tests ===\n");

test("initial state: current_time=0, not playing", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  assertClose(clock.current_time(), 0, "initial time");
  assertEq(clock.is_playing(), false, "not playing");
});

test("current_time stays 0 before play, even as ctx advances", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  ctx.advance(100);
  assertClose(clock.current_time(), 0, "before play");
});

test("resume, advance 1s → current_time = 1.0", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(1.0);
  assertClose(clock.current_time(), 1.0, "after 1s playing");
});

test("advance 5 × 0.2s → current_time = 1.0", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  for (let i = 0; i < 5; i++) ctx.advance(0.2);
  assertClose(clock.current_time(), 1.0, "5 × 0.2");
});

test("pause freezes current_time at the paused value", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(3.0);
  clock.pause();
  const frozen = clock.current_time();
  ctx.advance(10.0);
  assertClose(clock.current_time(), frozen, "frozen after pause");
  assertClose(frozen, 3.0, "frozen value");
});

test("resume continues from paused position (ctx time elapsed does not jump)", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(3.0);
  clock.pause();
  ctx.advance(100);           // real wall time passes while paused
  clock.resume();             // must continue from 3.0, not from 103
  assertClose(clock.current_time(), 3.0, "resumed position");
  ctx.advance(1.0);
  assertClose(clock.current_time(), 4.0, "after resume + 1s");
});

test("seek while paused updates offset", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.seek(5.0);
  assertClose(clock.current_time(), 5.0, "seeked while paused");
});

test("seek while playing jumps to new position", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(2.0);
  clock.seek(10.0);
  assertClose(clock.current_time(), 10.0, "seeked while playing");
  ctx.advance(1.0);
  assertClose(clock.current_time(), 11.0, "continues after seek");
});

test("seek clamps negative to 0", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.seek(-5);
  assertClose(clock.current_time(), 0, "clamped to 0");
});

test("seek clamps above duration", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx, 10.0);
  clock.seek(999);
  assertClose(clock.current_time(), 10.0, "clamped to duration");
});

test("set_rate(0.5) while playing halves subsequent advance", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(2.0);           // position = 2.0
  clock.set_rate(0.5);
  ctx.advance(1.0);           // position = 2.0 + 1.0*0.5 = 2.5
  assertClose(clock.current_time(), 2.5, "half-speed advance");
});

test("set_rate(1.25) while playing accelerates subsequent advance", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(2.0);
  clock.set_rate(1.25);
  ctx.advance(2.0);           // position = 2.0 + 2.0*1.25 = 4.5
  assertClose(clock.current_time(), 4.5, "1.25x advance");
});

test("set_rate while paused: rate applied on next resume", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(2.0);
  clock.pause();
  clock.set_rate(0.5);
  assertClose(clock.current_time(), 2.0, "still at 2.0 after rate change while paused");
  clock.resume();
  ctx.advance(1.0);
  assertClose(clock.current_time(), 2.5, "half speed after resume");
});

test("multiple pause/resume cycles preserve position", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx);
  clock.resume();
  ctx.advance(1.0);
  clock.pause();
  ctx.advance(50);
  clock.resume();
  ctx.advance(1.0);
  clock.pause();
  ctx.advance(50);
  clock.resume();
  ctx.advance(1.0);
  clock.pause();
  assertClose(clock.current_time(), 3.0, "3 cycles of 1s");
});

test("integration: engine + AudioClock + fake context plays through", () => {
  const ctx = new FakeAudioContext();
  const clock = new AudioClock(ctx, 10);
  const pkg: LessonPackage = {
    audio: { duration_s: 10, chunks: [] },
    words: [], segments: [],
    sections: [{
      id: "s1", start_s: 0, end_s: 10,
      initial_state: { t1: { visible: false } },
    }],
    events: [
      { id: "e1", kind: "state", action: "show", target: "t1",
        at_s: 2.0, duration_s: null, payload: { visible: true } },
      { id: "e2", kind: "state", action: "hide", target: "t1",
        at_s: 8.0, duration_s: null, payload: { visible: false } },
    ],
    total_duration_s: 10,
  };
  // mock renderer recording state
  const state: Record<string, Record<string, unknown>> = {};
  const renderer = {
    resetTo(init: Record<string, Record<string, unknown>>) {
      for (const k of Object.keys(state)) delete state[k];
      for (const [k, v] of Object.entries(init)) state[k] = { ...v };
    },
    applyState(ev: any) { Object.assign(state[ev.target] ??= {}, ev.payload); },
    fireInstant(_ev: any, _sm: boolean) {},
    startAnimation(_ev: any) {},
    applyInterpolatedState(_ev: any, _p: number) {},
    applyFinalState(_ev: any) {},
    setAudioClock(_t: number) {},
  };
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.start();
  clock.resume();

  // advance to t=3.0 → e1 fired, t1 visible
  for (let i = 0; i < 30; i++) { ctx.advance(0.1); engine.tick(); }
  assertClose(clock.current_time(), 3.0, "at 3s");
  assertEq(state.t1.visible, true, "t1 visible at 3s");

  // advance to t=9.0 → e2 fired, t1 hidden
  for (let i = 0; i < 60; i++) { ctx.advance(0.1); engine.tick(); }
  assertClose(clock.current_time(), 9.0, "at 9s");
  assertEq(state.t1.visible, false, "t1 hidden at 9s");

  // seek back to t=3.0 → e1 re-fires on seek
  engine.seekTo(3.0);
  assertEq(state.t1.visible, true, "t1 visible after seek to 3s");
  assertClose(clock.current_time(), 3.0, "clock at 3s after seek");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log("\nALL PASS");
