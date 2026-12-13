import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");

import { sanitizeSvg, extractCandidates } from "@ailex/asset-processor";
import { generateImageLesson } from "@ailex/ai-generator";
import { packLesson, validatePackage } from "@ailex/lpf-packager";
import type { RawLessonInput, RawSection, RawEvent } from "@ailex/lpf-packager";

const POC = "/opt/ailex/scripts/poc/heart";
const OUT_ROOT = "/opt/ailex/apps/web/public";
const ASSET_SHA = "30672891105935db3d2eafab098d75e020b9bab9";
const ASSET_URL = `/assets/${ASSET_SHA}/heart.svg`;
const TOPIC = "teach me how the heart pumps blood";
const SLUG = "poc-heart-ai";
const OUT = join(OUT_ROOT, SLUG);

// Component ID → badge number (from the capability test that passed 5/5)
const COMPONENT_TO_BADGE: Record<string, number> = {
  right_atrium: 2,
  right_ventricle: 4,
  left_atrium: 9,
  left_ventricle: 13,
};

function loadEnv(p: string): void {
  if (!existsSync(p)) return;
  for (const l of readFileSync(p, "utf-8").split("\n")) {
    const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

async function tts(apiKey: string, text: string): Promise<Buffer> {
  const r = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "canopylabs/orpheus-v1-english",
      input: text, voice: "autumn", response_format: "wav",
    }),
  });
  if (!r.ok) throw new Error(`TTS ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}

async function stt(apiKey: string, wav: Buffer) {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "s1.wav");
  form.append("model", "whisper-large-v3");
  form.append("response_format", "verbose_json");
  form.append("language", "en");
  form.append("temperature", "0");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}` },
    body: form,
  });
  if (!r.ok) throw new Error(`STT ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  return {
    words: (j.words ?? []).map((w: any) => ({ word: w.word, start: w.start, end: w.end })),
    segments: (j.segments ?? []).map((s: any) => ({ text: s.text, start: s.start, end: s.end })),
  };
}

function wavDuration(path: string): number {
  const buf = readFileSync(path);
  if (buf.slice(0, 4).toString() !== "RIFF") throw new Error("not WAV");
  const ch = buf.readUInt16LE(22);
  const rate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.slice(pos, pos + 4).toString();
    const size = buf.readUInt32LE(pos + 4);
    if (id === "data") {
      const actual = (size <= 0 || pos + 8 + size > buf.length) ? buf.length - pos - 8 : size;
      return actual / (ch * (bits / 8) * rate);
    }
    pos += 8 + size + (size & 1);
  }
  throw new Error("no data chunk");
}

// Merge AI sections into one RawSection, expand each to a highlight + fade pair
function buildEvents(
  aiSections: Array<{ focus_component: string; trigger_phrase: string }>,
  totalDuration: number,
): RawEvent[] {
  // Group consecutive sections by focus_component
  type Run = { component: string; startSection: number; endSection: number };
  const runs: Run[] = [];
  for (let i = 0; i < aiSections.length; i++) {
    const comp = aiSections[i].focus_component;
    if (runs.length > 0 && runs[runs.length - 1].component === comp) {
      runs[runs.length - 1].endSection = i;
    } else {
      runs.push({ component: comp, startSection: i, endSection: i });
    }
  }

  const events: RawEvent[] = [];
  for (let r = 0; r < runs.length; r++) {
    const run = runs[r];
    const startTrigger = { phrase: aiSections[run.startSection].trigger_phrase };
    const nextSection = run.endSection + 1;
    const fadeTrigger =
      nextSection >= aiSections.length
        ? { at_s: Math.max(totalDuration - 0.5, 0.5) }
        : { phrase: aiSections[nextSection].trigger_phrase };

    events.push({
      id: `hl_${r}_${run.component}`,
      kind: "duration",
      action: "region_opacity",
      target: run.component,
      trigger: startTrigger,
      duration: { seconds: 0.4 },
      payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.55 } },
    });
    events.push({
      id: `fade_${r}_${run.component}`,
      kind: "duration",
      action: "region_opacity",
      target: run.component,
      trigger: fadeTrigger,
      duration: { seconds: 0.3 },
      payload: { property: "opacity", from: { opacity: 0.55 }, to: { opacity: 0 } },
    });
  }
  return events;
}

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) throw new Error("GROQ_API_KEY missing");

  console.log(`=== AI-Powered Image Lesson Build ===`);
  console.log(`Topic: "${TOPIC}"\n`);

  // 1. Extract components
  console.log("[1/5] Extracting components from source SVG");
  const raw = await readFile(join(POC, "source/Heart_circulation_diagram.svg"), "utf-8");
  const san = sanitizeSvg(raw);
  if (!san.ok) throw new Error(`sanitize: ${san.reason}`);
  const ext = extractCandidates(san.sanitized!);
  if (!ext.ok) throw new Error(`extract: ${ext.reason}`);

  const componentList = Object.entries(COMPONENT_TO_BADGE).map(([id, badge]) => {
    const cand = ext.candidates[badge - 1];
    if (!cand) throw new Error(`badge ${badge} not found`);
    return { id, badge, cand };
  });
  console.log(`      ${componentList.length} components ready`);

  // 2. AI generates the lesson
  console.log(`\n[2/5] AI generates narration + events`);
  const gen = await generateImageLesson(
    TOPIC,
    componentList.map(c => ({
      id: c.id,
      name: c.id.replace(/_/g, " ").replace(/\b\w/g, ch => ch.toUpperCase()),
    })),
    { api_key: KEY, on_log: (m) => console.log(`  ${m}`) },
  );
  console.log(`      "${gen.lesson.title}"`);
  console.log(`      ${gen.lesson.sections.length} sections, ${gen.attempts} attempt(s), ${(gen.latency_ms / 1000).toFixed(1)}s`);
  for (const s of gen.lesson.sections) {
    console.log(`        [${s.focus_component.padEnd(16)}] ${s.text.slice(0, 70)}${s.text.length > 70 ? "..." : ""}`);
  }

  // 3. TTS the full merged narration
  const fullNarration = gen.lesson.sections.map(s => s.text).join(" ");
  console.log(`\n[3/5] TTS: ${fullNarration.length} chars`);
  await mkdir(OUT, { recursive: true });
  const wavBuf = await tts(KEY, fullNarration);
  await writeFile(join(OUT, "s1.wav"), wavBuf);
  const dur = wavDuration(join(OUT, "s1.wav"));
  console.log(`      WAV: ${dur.toFixed(2)}s`);

  // 4. STT
  console.log(`\n[4/5] STT`);
  const stt_res = await stt(KEY, wavBuf);
  console.log(`      words: ${stt_res.words.length}`);

  // 5. Expand events + pack + validate
  console.log(`\n[5/5] Pack + validate`);
  const events = buildEvents(gen.lesson.sections, dur);
  console.log(`      ${events.length} region events`);

  const input: RawLessonInput = {
    lesson: { title: gen.lesson.title, objectives: gen.lesson.objectives },
    voice: "autumn", language: "en",
    sections: [{
      id: "s1",
      text: fullNarration,
      scene: {
        kind: "image_overlay",
        asset_id: ASSET_SHA,
        image_url: ASSET_URL,
        viewBox: ext.viewBox as [number, number, number, number],
        components: componentList.map(c => ({
          id: c.id,
          name: c.id.replace(/_/g, " ").replace(/\b\w/g, ch => ch.toUpperCase()),
          bbox: c.cand.bbox as [number, number, number, number],
          geometries: [{ kind: "svg_path" as const, d: c.cand.transformed_d }],
        })),
      },
      audio_chunk_path: `/${SLUG}/s1.wav`,
      audio_duration_s: dur,
      stt_words: stt_res.words,
      stt_segments: stt_res.segments,
      events,
    }],
  };

  let pkg;
  try {
    pkg = packLesson(input);
  } catch (e: any) {
    console.error("PACKAGE ERROR:", e.message);
    throw e;
  }
  const errs = validatePackage(pkg);
  if (errs.length) {
    console.error("VALIDATION ERRORS:");
    for (const e of errs) console.error(`  - ${e}`);
    throw new Error("validation failed");
  }

  await writeFile(join(OUT, "lesson-package.json"), JSON.stringify(pkg, null, 2));
  await writeFile(join(OUT, "meta.json"), JSON.stringify({
    slug: SLUG,
    title: gen.lesson.title,
    description: gen.lesson.description,
    objectives: gen.lesson.objectives,
    sections_count: 1,
    total_duration_s: pkg.total_duration_s,
    generated_at: new Date().toISOString(),
  }, null, 2));

  console.log(`\n✓ Wrote to ${OUT}`);
  console.log(`\n=== Event timeline (AI-generated, resolved audio times) ===`);
  console.log(`   at_s    +dur   target            from → to`);
  for (const e of pkg.events) {
    const p = e.payload as any;
    console.log(`  ${e.at_s.toFixed(2).padStart(6)}s  +${(e.duration_s ?? 0).toFixed(2)}s  ${e.target.padEnd(16)}  ${p?.from?.opacity ?? "—"} → ${p?.to?.opacity ?? "—"}`);
  }

  console.log(`\nOpen in browser: http://localhost:3000/lesson/${SLUG}`);
}

main().catch(e => { console.error(e); process.exit(1); });
