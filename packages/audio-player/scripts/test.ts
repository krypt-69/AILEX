import { AudioPlayer } from "../src/audioPlayer.js";
import { FakeAudioContext } from "../src/fakes.js";

let pass = 0, fail = 0;
const failures: string[] = [];

function test(name: string, fn: () => void | Promise<void>): void {
  const p = fn();
  if (p instanceof Promise) {
    p.then(
      () => { pass++; console.log(`✓ ${name}`); },
      (e) => { fail++; failures.push(name); console.log(`✗ ${name}\n  ${(e as Error).message}`); },
    );
  } else {
    pass++; console.log(`✓ ${name}`);
  }
}

function assertClose(a: number, b: number, msg: string, tol = 0.01): void {
  if (Math.abs(a - b) > tol) throw new Error(`${msg}: expected ~${b}, got ${a}`);
}

function assertEq<T>(a: T, b: T, msg: string): void {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}

/** Build a fake AudioBuffer of the given duration in seconds. */
function fakeBuffer(duration_s: number, rate = 44100): AudioBuffer {
  const length = Math.round(duration_s * rate);
  const data = new Float32Array(length);
  return {
    length, sampleRate: rate, numberOfChannels: 1, duration: duration_s,
    getChannelData: () => data,
  } as unknown as AudioBuffer;
}

const tests: Array<[string, () => void | Promise<void>]> = [
  ["load_buffers concatenates durations", () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(1.0), fakeBuffer(2.5), fakeBuffer(0.5)]);
    assertClose(player.duration, 4.0, "total duration");
  }],

  ["current_time is 0 before play", () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(3.0)]);
    assertClose(player.current_time(), 0, "before play");
  }],

  ["play() advances current_time with context", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(5.0)]);
    await player.play();
    ctx.advance(2.0);
    assertClose(player.current_time(), 2.0, "after play + 2s");
    assertEq(player.is_playing, true, "playing");
  }],

  ["pause() freezes current_time", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(5.0)]);
    await player.play();
    ctx.advance(1.5);
    player.pause();
    const frozen = player.current_time();
    ctx.advance(100);
    assertClose(player.current_time(), frozen, "frozen after pause");
    assertClose(frozen, 1.5, "paused at 1.5");
    assertEq(player.is_playing, false, "not playing");
  }],

  ["resume continues from paused position", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(5.0)]);
    await player.play();
    ctx.advance(2.0);
    player.pause();
    ctx.advance(50);
    await player.play();
    assertClose(player.current_time(), 2.0, "resumed from 2.0");
    ctx.advance(1.0);
    assertClose(player.current_time(), 3.0, "continues");
  }],

  ["seek while paused sets position", () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(10.0)]);
    player.seek(4.0);
    assertClose(player.current_time(), 4.0, "seeked to 4");
  }],

  ["seek clamps to duration", () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(10.0)]);
    player.seek(999);
    assertClose(player.current_time(), 10.0, "clamped to duration");
    player.seek(-5);
    assertClose(player.current_time(), 0.0, "clamped to 0");
  }],

  ["seek while playing restarts source", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(10.0)]);
    await player.play();
    ctx.advance(2.0);
    assertEq(ctx.sources_created, 1, "one source after play");
    player.seek(7.0);
    ctx.advance(1.0);
    assertClose(player.current_time(), 8.0, "8.0 after seek(7)+1s");
    assertEq(ctx.sources_created, 2, "second source after seek");
    assertEq(ctx.last_source?.stopped, false, "current source not stopped");
  }],

  ["set_rate updates clock timing", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(10.0)]);
    await player.play();
    ctx.advance(2.0);
    player.set_rate(0.5);
    ctx.advance(2.0);
    assertClose(player.current_time(), 3.0, "2 + 2*0.5");
  }],

  ["multiple pause/resume cycles preserve position", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    player.load_buffers([fakeBuffer(10.0)]);
    await player.play();
    ctx.advance(1.0); player.pause();
    ctx.advance(5); await player.play();
    ctx.advance(1.0); player.pause();
    ctx.advance(5); await player.play();
    ctx.advance(1.0); player.pause();
    assertClose(player.current_time(), 3.0, "3 cycles of 1s");
  }],

  ["play() before load() is a no-op", async () => {
    const ctx = new FakeAudioContext();
    const player = new AudioPlayer(ctx);
    await player.play();
    assertEq(player.is_playing, false, "not playing without buffer");
    assertClose(player.current_time(), 0, "still at 0");
  }],
];

// Run tests sequentially (some are async)
(async () => {
  console.log("=== Ailex Phase F1 — AudioPlayer Tests ===\n");
  for (const [name, fn] of tests) {
    try {
      const r = fn();
      if (r instanceof Promise) await r;
      pass++; console.log(`✓ ${name}`);
    } catch (e) {
      fail++; failures.push(name);
      console.log(`✗ ${name}\n  ${(e as Error).message}`);
    }
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) {
    console.log("\nFailures:");
    for (const f of failures) console.log(`  - ${f}`);
    process.exit(1);
  }
  console.log("\nALL PASS");
})();
