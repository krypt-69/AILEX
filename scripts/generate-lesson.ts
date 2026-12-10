import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateLesson } from "@ailex/ai-generator";
import type { GeneratedLessonPlan } from "@ailex/ai-generator";
import { packLesson, validatePackage } from "@ailex/lpf-packager";
import type { RawLessonInput, RawSection } from "@ailex/lpf-packager";
import type { RawWord, Segment } from "@ailex/timeline-normalizer";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = dirname(SCRIPT_DIR);
const OUT_ROOT = join(REPO_ROOT, "apps", "web", "public");

function loadEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
loadEnv(join(REPO_ROOT, "apps", "api", ".env"));
const GROQ_API_KEY = process.env.GROQ_API_KEY;
if (!GROQ_API_KEY) { console.error("GROQ_API_KEY missing"); process.exit(1); }

function slugify(topic: string): string {
  let t = topic.toLowerCase().trim();
  // Strip common leading question/request verbs so URLs stay clean
  t = t.replace(
    /^(please\s+)?(explain|teach me about|teach me|teach|show me|show|tell me about|tell me|help me understand|introduce|describe|walk me through|what is|what are|whats|what's|how does|how do|how is|how)\s+/i,
    "",
  );
  t = t.replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
  return t || "lesson";
}

function wavDuration(path: string): number {
  const buf = readFileSync(path);
  if (buf.slice(0, 4).toString() !== "RIFF") throw new Error(`not WAV: ${path}`);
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
  throw new Error(`no data chunk: ${path}`);
}

function concatWavs(buffers: Buffer[]): Buffer {
  if (buffers.length === 1) return buffers[0];
  function parse(buf: Buffer) {
    if (buf.slice(0, 4).toString() !== "RIFF") throw new Error("not WAV");
    const ch = buf.readUInt16LE(22);
    const rate = buf.readUInt32LE(24);
    const bits = buf.readUInt16LE(34);
    let pos = 12;
    while (pos + 8 <= buf.length) {
      const id = buf.slice(pos, pos + 4).toString();
      const size = buf.readUInt32LE(pos + 4);
      if (id === "data") {
        const start = pos + 8;
        const end = Math.min(start + size, buf.length);
        return { ch, rate, bits, data: buf.slice(start, end) };
      }
      pos += 8 + size + (size & 1);
    }
    throw new Error("no data chunk");
  }
  const parts = buffers.map(parse);
  const { ch, rate, bits } = parts[0];
  const totalData = parts.reduce((s, p) => s + p.data.length, 0);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + totalData, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(ch, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * ch * (bits / 8), 28);
  header.writeUInt16LE(ch * (bits / 8), 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36);
  header.writeUInt32LE(totalData, 40);
  return Buffer.concat([header, ...parts.map(p => p.data)]);
}

async function ttsRaw(text: string, voice: string): Promise<Buffer> {
  const r = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: { "Authorization": `Bearer ${GROQ_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "canopylabs/orpheus-v1-english",
      input: text, voice, response_format: "wav",
    }),
  });
  if (!r.ok) throw new Error(`TTS ${r.status}: ${await r.text()}`);
  return Buffer.from(await r.arrayBuffer());
}

function chunkText(text: string, limit = 190): string[] {
  if (text.length <= limit) return [text];
  const parts = text.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let buf = "";
  for (const p of parts) {
    if ((buf + " " + p).trim().length <= limit) {
      buf = (buf + " " + p).trim();
    } else {
      if (buf) out.push(buf);
      buf = p;
    }
  }
  if (buf) out.push(buf);
  return out;
}

async function ttsWithChunking(text: string, voice: string): Promise<Buffer> {
  const chunks = chunkText(text);
  if (chunks.length === 1) return ttsRaw(chunks[0], voice);
  const bufs: Buffer[] = [];
  for (const c of chunks) bufs.push(await ttsRaw(c, voice));
  return concatWavs(bufs);
}

async function stt(wavBuf: Buffer): Promise<{ words: RawWord[]; segments: Segment[] }> {
  const form = new FormData();
  form.append("file", new Blob([wavBuf], { type: "audio/wav" }), "audio.wav");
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
  return {
    words: (j.words ?? []).map((w: any) => ({ word: w.word, start: w.start, end: w.end })),
    segments: (j.segments ?? []).map((s: any) => ({ text: s.text, start: s.start, end: s.end })),
  };
}

const VOICE = "autumn";


function updateManifest(entry: {
  slug: string; title: string; description: string;
  objectives: string[]; total_duration_s: number; generated_at: string;
}): void {
  const manifestPath = join(OUT_ROOT, "lessons-manifest.json");
  let manifest: any[] = [];
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
      if (Array.isArray(parsed)) manifest = parsed;
    } catch { manifest = []; }
  }
  manifest = manifest.filter((m: any) => m.slug !== entry.slug);
  manifest.unshift(entry);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  console.log(`manifest updated: ${manifestPath}`);
}

async function generateOne(topic: string): Promise<{ slug: string; duration: number }> {
  const slug = slugify(topic);
  console.log(`\n=== ${topic} → ${slug} ===\n`);

  // 1. AI lesson plan
  console.log("Step 1: AI lesson design (Groq)");
  const gen = await generateLesson(topic, {
    api_key: GROQ_API_KEY!, model: "openai/gpt-oss-120b", max_attempts: 3,
    on_log: (m) => console.log(`  ${m}`),
  });
  const plan = gen.plan;
  console.log(`  plan ready: "${plan.title}" — ${plan.sections.length} sections, ${gen.attempts} attempt(s), ${(gen.latency_ms / 1000).toFixed(1)}s elapsed, ~${gen.tokens_in + gen.tokens_out} tokens`);

  // 2. TTS + STT per section
  console.log("\nStep 2: TTS + STT per section");
  const lessonDir = join(OUT_ROOT, slug);
  if (existsSync(lessonDir)) rmSync(lessonDir, { recursive: true });
  mkdirSync(lessonDir, { recursive: true });

  const sections: RawSection[] = [];
  for (let i = 0; i < plan.sections.length; i++) {
    const s = plan.sections[i];
    console.log(`  [${i+1}/${plan.sections.length}] "${s.narration.slice(0, 60)}..."`);
    const t0 = Date.now();
    const wavBuf = await ttsWithChunking(s.narration, VOICE);
    const wavPath = join(lessonDir, `s${i+1}.wav`);
    writeFileSync(wavPath, wavBuf);
    const dur = wavDuration(wavPath);
    const t1 = Date.now();
    const sttRes = await stt(wavBuf);
    const t2 = Date.now();
    console.log(`       TTS ${((t1-t0)/1000).toFixed(1)}s (${dur.toFixed(2)}s audio), STT ${((t2-t1)/1000).toFixed(1)}s, ${sttRes.words.length} words`);

    sections.push({
      id: `s${i+1}`,
      text: s.narration,
      scene: { nvl_version: "0.1", objects: s.objects as any, timeline: [] },
      audio_chunk_path: wavPath,
      audio_duration_s: dur,
      stt_words: sttRes.words,
      stt_segments: sttRes.segments,
      events: s.events.map((e) => ({
        id: e.id, kind: e.kind, action: e.action, target: e.target,
        trigger: e.trigger, duration: e.duration, payload: e.payload ?? {},
      })),
    });
  }

  // 3. Pack
  console.log("\nStep 3: pack + validate");
  const input: RawLessonInput = {
    lesson: { title: plan.title, description: plan.description, objectives: plan.objectives },
    voice: VOICE, language: "en", sections,
  };
  let pkg;
  try {
    pkg = packLesson(input);
  } catch (e) {
    console.error(`  PACKING FAILED: ${(e as Error).message}`);
    throw e;
  }
  const errors = validatePackage(pkg);
  if (errors.length) {
    console.error(`  VALIDATION FAILED:`);
    for (const e of errors) console.error(`    - ${e}`);
    throw new Error("validation failed");
  }
  console.log(`  OK: ${pkg.sections.length} sections, ${pkg.events.length} events, ${pkg.total_duration_s.toFixed(2)}s total`);

  // 4. Write package.json + meta.json with public paths
  const pkgPublic = JSON.parse(JSON.stringify(pkg));
  for (const c of pkgPublic.audio.chunks) {
    c.path = `/${slug}/${c.path.split("/").slice(-1)[0]}`;
  }
  writeFileSync(join(lessonDir, "lesson-package.json"), JSON.stringify(pkgPublic, null, 2));
  const metaObj = {
    slug, title: plan.title, description: plan.description,
    objectives: plan.objectives, sections_count: plan.sections.length,
    total_duration_s: pkg.total_duration_s,
    generated_at: new Date().toISOString(),
  };
  writeFileSync(join(lessonDir, "meta.json"), JSON.stringify(metaObj, null, 2));
  updateManifest({
    slug, title: plan.title, description: plan.description,
    objectives: plan.objectives, total_duration_s: pkg.total_duration_s,
    generated_at: metaObj.generated_at,
  });
  console.log(`\nwritten to ${lessonDir}`);
  return { slug, duration: pkg.total_duration_s };
}

async function main() {
  const topics = process.argv.slice(2).filter(a => !a.startsWith("--"));
  if (topics.length === 0) {
    console.error("usage: tsx generate-lesson.ts \"topic one\" \"topic two\" ...");
    process.exit(1);
  }
  const results = [];
  for (const t of topics) {
    try {
      results.push(await generateOne(t));
    } catch (e) {
      console.error(`\nFAILED for "${t}": ${(e as Error).message}`);
      results.push({ slug: slugify(t), duration: 0, failed: true });
    }
  }
  console.log("\n=== summary ===");
  for (const r of results) {
    if ((r as any).failed) console.log(`  FAILED: ${r.slug}`);
    else console.log(`  ${r.slug}  ${r.duration.toFixed(2)}s  →  /lesson/${r.slug}`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
