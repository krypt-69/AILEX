import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { TimelineEngine, FakeClock } from "@ailex/timeline-engine";
import type { LessonPackage, ResolvedEvent, RendererContract, ClockSource } from "@ailex/timeline-engine";
import { packLesson, validatePackage } from "@ailex/lpf-packager";
import type { RawLessonInput, RawSection } from "@ailex/lpf-packager";
import type { RawWord, Segment } from "@ailex/timeline-normalizer";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(SCRIPT_DIR);
const CACHE_DIR = join(SCRIPT_DIR, ".triangle-e2e");
const AUDIO_DIR = join(CACHE_DIR, "audio");
const STT_DIR = join(CACHE_DIR, "stt");
const MANIFEST = join(CACHE_DIR, "manifest.json");

const FRESH = process.argv.includes("--fresh");

// --- env ---
function loadEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
loadEnv(join(REPO_ROOT, "apps", "api", ".env"));
const GROQ_API_KEY = process.env.GROQ_API_KEY;
if (!GROQ_API_KEY) {
  console.error("GROQ_API_KEY not set — expected in apps/api/.env");
  process.exit(1);
}

// --- WAV duration (data-chunk based, tolerates streaming headers) ---
function wavDuration(path: string): number {
  const buf = readFileSync(path);
  if (buf.slice(0, 4).toString() !== "RIFF" || buf.slice(8, 12).toString() !== "WAVE") {
    throw new Error(`not a WAV file: ${path}`);
  }
  const channels = buf.readUInt16LE(22);
  const rate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  const sw = bits / 8;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.slice(pos, pos + 4).toString();
    const size = buf.readUInt32LE(pos + 4);
    if (id === "data") {
      const actual = (size <= 0 || pos + 8 + size > buf.length)
        ? buf.length - pos - 8
        : size;
      return actual / (channels * sw * rate);
    }
    pos += 8 + size + (size & 1);
  }
  throw new Error(`no data chunk in ${path}`);
}

// --- TTS ---
async function tts(text: string, voice: string, outPath: string): Promise<void> {
  if (!FRESH && existsSync(outPath)) {
    console.log(`  [cache] ${outPath.split("/").slice(-1)[0]}`);
    return;
  }
  const t0 = Date.now();
  const r = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: { "Authorization": `Bearer ${GROQ_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "canopylabs/orpheus-v1-english",
      input: text, voice, response_format: "wav",
    }),
  });
  if (!r.ok) throw new Error(`TTS ${r.status}: ${await r.text()}`);
  writeFileSync(outPath, Buffer.from(await r.arrayBuffer()));
  console.log(`  [tts] ${outPath.split("/").slice(-1)[0]} (${((Date.now()-t0)/1000).toFixed(2)}s)`);
}

// --- STT ---
interface SttResult { words: RawWord[]; segments: Segment[] }
async function stt(wavPath: string, outPath: string): Promise<SttResult> {
  if (!FRESH && existsSync(outPath)) {
    console.log(`  [cache] ${outPath.split("/").slice(-1)[0]}`);
    return JSON.parse(readFileSync(outPath, "utf-8"));
  }
  const t0 = Date.now();
  const form = new FormData();
  form.append("file", new Blob([readFileSync(wavPath)], { type: "audio/wav" }), "audio.wav");
  form.append("model", "whisper-large-v3");
  form.append("response_format", "verbose_json");
  form.append("language", "en");
  form.append("temperature", "0");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${GROQ_API_KEY}` },
    body: form,
  });
  if (!r.ok) throw new Error(`STT ${r.status}: ${await r.text()}`);
  const j = await r.json();
  const result: SttResult = {
    words: (j.words ?? []).map((w: any) => ({ word: w.word, start: w.start, end: w.end })),
    segments: (j.segments ?? []).map((s: any) => ({ text: s.text, start: s.start, end: s.end })),
  };
  writeFileSync(outPath, JSON.stringify(result, null, 2));
  console.log(`  [stt] ${outPath.split("/").slice(-1)[0]} (${((Date.now()-t0)/1000).toFixed(2)}s, ${result.words.length} words)`);
  return result;
}

// --- Lesson definition ---
const VOICE = "autumn";
const SECTIONS_TEXT = [
  "A triangle has three sides.",
  "Each side is exactly the same length.",
  "The three angles each measure 60 degrees.",
];

// --- Tracing renderer ---
class TracingRenderer implements RendererContract {
  state = new Map<string, Record<string, unknown>>();
  trace: string[] = [];
  constructor(private clock: ClockSource) {}
  private now(): string { return this.clock.current_time().toFixed(3); }

  resetTo(initial: Record<string, Record<string, unknown>>): void {
    this.state.clear();
    for (const [k, v] of Object.entries(initial)) this.state.set(k, { ...v });
    this.trace.push(`[t=${this.now()}] RESET  (${Object.keys(initial).length} objects)`);
  }
  applyState(ev: ResolvedEvent): void {
    const cur = this.state.get(ev.target) ?? {};
    this.state.set(ev.target, { ...cur, ...ev.payload });
    this.trace.push(`[t=${this.now()}] state   ${ev.id} → ${ev.target} ${JSON.stringify(ev.payload)}`);
  }
  fireInstant(ev: ResolvedEvent, seekMode: boolean): void {
    this.trace.push(`[t=${this.now()}] instant ${ev.id}${seekMode ? " (seek)" : ""}`);
  }
  startAnimation(ev: ResolvedEvent): void {
    this.trace.push(`[t=${this.now()}] anim    ${ev.id} dur=${ev.duration_s}s target=${ev.target}`);
  }
  applyInterpolatedState(ev: ResolvedEvent, progress: number): void {
    const cur = this.state.get(ev.target) ?? {};
    this.state.set(ev.target, { ...cur, _progress: progress });
    this.trace.push(`[t=${this.now()}] interp  ${ev.id} @ ${progress.toFixed(3)}`);
  }
  applyFinalState(ev: ResolvedEvent): void {
    const cur = this.state.get(ev.target) ?? {};
    this.state.set(ev.target, { ...cur, ...ev.payload, _progress: 1 });
    this.trace.push(`[t=${this.now()}] final   ${ev.id}`);
  }
  setAudioClock(_t: number): void { /* noop */ }
  getState(target: string): Record<string, unknown> | undefined {
    const s = this.state.get(target);
    return s ? { ...s } : undefined;
  }
}

// --- assertions ---
let pass = 0, fail = 0;
function assert(cond: boolean, msg: string): void {
  if (cond) { pass++; console.log(`  ✓ ${msg}`); }
  else { fail++; console.log(`  ✗ ${msg}`); }
}

// --- main ---
async function main(): Promise<void> {
  console.log("=== Ailex Phase E — Triangle Lesson E2E ===\n");
  console.log(`cache: ${CACHE_DIR}`);
  console.log(`fresh: ${FRESH}\n`);

  // Manifest: wipe cache if script/voice changed
  const current_manifest = JSON.stringify({ script: SECTIONS_TEXT, voice: VOICE });
  if (!FRESH && existsSync(MANIFEST)) {
    if (readFileSync(MANIFEST, "utf-8").trim() !== current_manifest) {
      console.log("manifest changed → wiping cache\n");
      rmSync(CACHE_DIR, { recursive: true, force: true });
    }
  }
  if (FRESH && existsSync(CACHE_DIR)) {
    rmSync(CACHE_DIR, { recursive: true, force: true });
  }
  mkdirSync(AUDIO_DIR, { recursive: true });
  mkdirSync(STT_DIR, { recursive: true });
  writeFileSync(MANIFEST, current_manifest);

  // Step 1: TTS
  console.log("Step 1: TTS (Groq Orpheus)");
  for (let i = 0; i < SECTIONS_TEXT.length; i++) {
    await tts(SECTIONS_TEXT[i], VOICE, join(AUDIO_DIR, `s${i+1}.wav`));
  }

  // Step 2: STT
  console.log("\nStep 2: STT (Groq Whisper)");
  const stt_results: SttResult[] = [];
  for (let i = 0; i < SECTIONS_TEXT.length; i++) {
    stt_results.push(await stt(
      join(AUDIO_DIR, `s${i+1}.wav`),
      join(STT_DIR, `s${i+1}.stt.json`),
    ));
  }

    // Step 3: build input — teaching-oriented scenes
  console.log("\nStep 3: assembling RawLessonInput");
  const sections: RawSection[] = [
    {
      id: "s1", text: SECTIONS_TEXT[0],
      scene: {
        nvl_version: "0.1",
        objects: [
          { id: "t1", type: "triangle",
            properties: { fill: "#3b82f6", stroke: "#1e3a8a", strokeWidth: 4 },
            position: { x: 400, y: 260 }, geometry: { side: 240 } },
          { id: "lbl_triangle", type: "label", geometry: { text: "triangle" },
            properties: { fill: "#1e3a8a", fontSize: 28 }, position: { x: 400, y: 440 } },
          { id: "lbl_three", type: "label", geometry: { text: "three sides" },
            properties: { fill: "#1e3a8a", fontSize: 32 }, position: { x: 400, y: 490 } },
        ],
        timeline: [],
      },
      audio_chunk_path: join(AUDIO_DIR, "s1.wav"),
      audio_duration_s: wavDuration(join(AUDIO_DIR, "s1.wav")),
      stt_words: stt_results[0].words,
      stt_segments: stt_results[0].segments,
      events: [
        { id: "draw_t1", kind: "duration", action: "draw", target: "t1",
          trigger: { word: "triangle", occurrence: 1, anchor: "start" },
          duration: { seconds: 1.4 }, payload: {} },
        { id: "show_t1", kind: "state", action: "show", target: "t1",
          trigger: { word: "triangle", occurrence: 1, anchor: "start" }, payload: { visible: true } },
        { id: "show_lbl_triangle", kind: "state", action: "show", target: "lbl_triangle",
          trigger: { word: "triangle", occurrence: 1, anchor: "end" }, payload: { visible: true } },
        { id: "show_lbl_three", kind: "state", action: "show", target: "lbl_three",
          trigger: { word: "three", occurrence: 1, anchor: "start" }, payload: { visible: true } },
      ],
    },
    {
      id: "s2", text: SECTIONS_TEXT[1],
      scene: {
        nvl_version: "0.1",
        objects: [
          { id: "t1", type: "triangle",
            properties: { fill: "#3b82f6", stroke: "#1e3a8a", strokeWidth: 4 },
            position: { x: 400, y: 260 }, geometry: { side: 240 } },
          { id: "tick_left", type: "circle", properties: { fill: "#f59e0b" },
            geometry: { radius: 9 }, position: { x: 340, y: 260 } },
          { id: "tick_right", type: "circle", properties: { fill: "#f59e0b" },
            geometry: { radius: 9 }, position: { x: 460, y: 260 } },
          { id: "tick_bottom", type: "circle", properties: { fill: "#f59e0b" },
            geometry: { radius: 9 }, position: { x: 400, y: 364 } },
          { id: "lbl_equal", type: "label", geometry: { text: "all sides equal" },
            properties: { fill: "#f59e0b", fontSize: 30 }, position: { x: 400, y: 480 } },
        ],
        timeline: [],
      },
      audio_chunk_path: join(AUDIO_DIR, "s2.wav"),
      audio_duration_s: wavDuration(join(AUDIO_DIR, "s2.wav")),
      stt_words: stt_results[1].words,
      stt_segments: stt_results[1].segments,
      events: [
        { id: "show_t1_s2", kind: "state", action: "show", target: "t1",
          trigger: { segment: 0, anchor: "start" }, payload: { visible: true } },
        { id: "show_tick_left", kind: "state", action: "show", target: "tick_left",
          trigger: { word: "Each", occurrence: 1, anchor: "start" }, payload: { visible: true } },
        { id: "show_tick_right", kind: "state", action: "show", target: "tick_right",
          trigger: { word: "side", occurrence: 1, anchor: "start" }, payload: { visible: true } },
        { id: "show_tick_bottom", kind: "state", action: "show", target: "tick_bottom",
          trigger: { word: "same", occurrence: 1, anchor: "start" }, payload: { visible: true } },
        { id: "show_lbl_equal", kind: "state", action: "show", target: "lbl_equal",
          trigger: { word: "length", occurrence: 1, anchor: "start" }, payload: { visible: true } },
      ],
    },
    {
      id: "s3", text: SECTIONS_TEXT[2],
      scene: {
        nvl_version: "0.1",
        objects: [
          { id: "t1", type: "triangle",
            properties: { fill: "#3b82f6", stroke: "#1e3a8a", strokeWidth: 4 },
            position: { x: 400, y: 260 }, geometry: { side: 240 } },
          { id: "ang_top", type: "label", geometry: { text: "60°" },
            properties: { fill: "#dc2626", fontSize: 32 }, position: { x: 400, y: 195 } },
          { id: "ang_left", type: "label", geometry: { text: "60°" },
            properties: { fill: "#dc2626", fontSize: 32 }, position: { x: 305, y: 395 } },
          { id: "ang_right", type: "label", geometry: { text: "60°" },
            properties: { fill: "#dc2626", fontSize: 32 }, position: { x: 495, y: 395 } },
        ],
        timeline: [],
      },
      audio_chunk_path: join(AUDIO_DIR, "s3.wav"),
      audio_duration_s: wavDuration(join(AUDIO_DIR, "s3.wav")),
      stt_words: stt_results[2].words,
      stt_segments: stt_results[2].segments,
      events: [
        { id: "show_t1_s3", kind: "state", action: "show", target: "t1",
          trigger: { segment: 0, anchor: "start" }, payload: { visible: true } },
        { id: "show_ang_top", kind: "state", action: "show", target: "ang_top",
          trigger: { word: "three", occurrence: 1, anchor: "start" }, payload: { visible: true } },
        { id: "show_ang_left", kind: "state", action: "show", target: "ang_left",
          trigger: { word: "angles", occurrence: 1, anchor: "start" }, payload: { visible: true } },
        { id: "show_ang_right", kind: "state", action: "show", target: "ang_right",
          trigger: { word: "degrees", occurrence: 1, anchor: "start" }, payload: { visible: true } },
      ],
    },
  ];

  const input: RawLessonInput = {
    lesson: {
      title: "Triangle",
      description: "Three-sided polygon",
      objectives: ["Identify a triangle", "Recognise equal sides", "Know angle measure"],
    },
    voice: VOICE, language: "en", sections,
  };

// Step 4: pack
  console.log("\nStep 4: packing");
  let pkg: LessonPackage;
  try {
    pkg = packLesson(input);
  } catch (e) {
    console.error(`  PACKING FAILED: ${(e as Error).message}`);
    process.exit(1);
  }
  const errors = validatePackage(pkg);
  if (errors.length) {
    console.error(`  VALIDATION FAILED:`);
    for (const e of errors) console.error(`    - ${e}`);
    process.exit(1);
  }
  console.log(`  package OK: ${pkg.sections.length} sections, ${pkg.events.length} events, ${pkg.words.length} words, ${pkg.total_duration_s.toFixed(2)}s total`);

  // Step 5: play through
  console.log("\nStep 5: engine play-through");
  const clock = new FakeClock();
  const renderer = new TracingRenderer(clock);
  const engine = new TimelineEngine(pkg, clock, renderer);
  engine.start();
  clock.resume();
  const total = pkg.total_duration_s + 0.5;
  let ticks = 0;
  while (clock.current_time() < total) {
    clock.advance(0.1); engine.tick(); ticks++;
  }
  console.log(`  played through in ${ticks} ticks, end t=${clock.current_time().toFixed(2)}s`);

  // Step 6: assertions
  console.log("\nStep 6: assertions");
  for (const ev of pkg.events) {
    assert(renderer.trace.some(l => l.includes(ev.id)), `event ${ev.id} fired`);
  }
  assert(renderer.state.get("t1")?.visible === true, "t1 visible at end");
  assert(renderer.state.get("lbl_60")?.visible === true, "lbl_60 visible at end");
  assert(renderer.state.get("lbl_equal") === undefined, "lbl_equal not in final section (destroyed)");

  // Step 7: determinism
  console.log("\nStep 7: determinism");
  engine.seekTo(0);
  const seek0 = JSON.stringify(Object.fromEntries(renderer.state));
  const fresh_clock = new FakeClock();
  const fresh_renderer = new TracingRenderer(fresh_clock);
  const fresh_engine = new TimelineEngine(pkg, fresh_clock, fresh_renderer);
  fresh_engine.seekTo(0);
  const fresh_state = JSON.stringify(Object.fromEntries(fresh_renderer.state));
  assert(seek0 === fresh_state, "seekTo(0) after play == fresh seekTo(0)");

  // Step 8: write artefacts
  const pkg_path = join(CACHE_DIR, "lesson-package.json");
  const trace_path = join(CACHE_DIR, "trace.txt");
  writeFileSync(pkg_path, JSON.stringify(pkg, null, 2));
  writeFileSync(trace_path, renderer.trace.join("\n"));
  console.log(`\nwrote: ${pkg_path}`);
  console.log(`wrote: ${trace_path} (${renderer.trace.length} lines)`);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
  console.log("\nALL PASS");
}

main().catch(e => {
  console.error(`\nFATAL: ${e.message}`);
  console.error(e.stack);
  process.exit(1);
});
