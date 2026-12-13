import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");

import { sanitizeSvg, extractCandidates } from "@ailex/asset-processor";
import { packLesson, validatePackage } from "@ailex/lpf-packager";
import type { RawLessonInput, RawSection, RawEvent } from "@ailex/lpf-packager";

const POC = "/opt/ailex/scripts/poc/heart";
const OUT = "/opt/ailex/apps/web/public/poc-heart";
const ASSET_SHA = "30672891105935db3d2eafab098d75e020b9bab9";
const ASSET_URL = `/assets/${ASSET_SHA}/heart.svg`;

const NARRATION =
  "Blood enters the right atrium. " +
  "It flows into the right ventricle. " +
  "Oxygenated blood arrives at the left atrium. " +
  "Then it moves to the left ventricle, which pumps blood everywhere.";

function loadEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

async function tts(apiKey: string, text: string): Promise<Buffer> {
  const r = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "canopylabs/orpheus-v1-english",
      input: text,
      voice: "autumn",
      response_format: "wav",
    }),
  });
  if (!r.ok) throw new Error(`TTS ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}

interface RawSttWord { word: string; start: number; end: number; }
interface RawSttSegment { text: string; start: number; end: number; }

async function stt(apiKey: string, wav: Buffer): Promise<{ words: RawSttWord[]; segments: RawSttSegment[] }> {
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

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) throw new Error("GROQ_API_KEY missing");

  console.log("=== Build POC heart lesson ===\n");

  // 1. Extract components
  console.log("[1/5] Extracting components from Heart_circulation_diagram.svg");
  const raw = await readFile(join(POC, "source/Heart_circulation_diagram.svg"), "utf-8");
  const san = sanitizeSvg(raw);
  if (!san.ok) throw new Error(`sanitize: ${san.reason}`);
  const ext = extractCandidates(san.sanitized!);
  if (!ext.ok) throw new Error(`extract: ${ext.reason}`);

  // Badge N corresponds to candidates[N-1] in the extraction order
  const chamberMap = [
    { id: "right_atrium",    name: "Right Atrium",    badge: 2,  idx: 1,  phrase: "right atrium" },
    { id: "right_ventricle", name: "Right Ventricle", badge: 4,  idx: 3,  phrase: "right ventricle" },
    { id: "left_atrium",     name: "Left Atrium",     badge: 9,  idx: 8,  phrase: "left atrium" },
    { id: "left_ventricle",  name: "Left Ventricle",  badge: 13, idx: 12, phrase: "left ventricle" },
  ];

  const components = chamberMap.map(c => {
    const cand = ext.candidates[c.idx];
    if (!cand) throw new Error(`badge ${c.badge} not found at index ${c.idx}`);
    return {
      id: c.id,
      name: c.name,
      bbox: cand.bbox as [number, number, number, number],
      geometries: [{ kind: "svg_path" as const, d: cand.transformed_d }],
    };
  });

  console.log(`      viewBox: [${ext.viewBox.join(", ")}]`);
  console.log(`      ${components.length} components:`);
  for (const c of components) {
    console.log(`        ${c.name.padEnd(20)} bbox=[${c.bbox.map(n => Math.round(n)).join(",")}]`);
  }

  // 2. TTS
  console.log(`\n[2/5] TTS: ${NARRATION.length} chars`);
  const wavBuf = await tts(KEY, NARRATION);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "s1.wav"), wavBuf);
  const dur = wavDuration(join(OUT, "s1.wav"));
  console.log(`      WAV: ${wavBuf.length} bytes, ${dur.toFixed(2)}s`);

  // 3. STT
  console.log(`\n[3/5] STT (whisper-large-v3)`);
  const stt_res = await stt(KEY, wavBuf);
  console.log(`      words: ${stt_res.words.length}, segments: ${stt_res.segments.length}`);
  const preview = stt_res.words.slice(0, 10).map(w => w.word).join(" ");
  console.log(`      transcript head: "${preview}..."`);

  // 4. Events (2 per chamber: highlight-in at its phrase, fade-out at next)
  console.log(`\n[4/5] Building region events`);
  const events: RawEvent[] = [];
  for (let i = 0; i < chamberMap.length; i++) {
    const c = chamberMap[i];
    events.push({
      id: `hl_${c.id}`,
      kind: "duration",
      action: "region_opacity",
      target: c.id,
      trigger: { phrase: c.phrase },
      duration: { seconds: 0.4 },
      payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.55 } },
    });
    const isLast = i === chamberMap.length - 1;
    const fadeTrigger = isLast
      ? { at_s: Math.max(dur - 1.0, 0.5) }
      : { phrase: chamberMap[i + 1].phrase };
    events.push({
      id: `fade_${c.id}`,
      kind: "duration",
      action: "region_opacity",
      target: c.id,
      trigger: fadeTrigger,
      duration: { seconds: 0.3 },
      payload: { property: "opacity", from: { opacity: 0.55 }, to: { opacity: 0 } },
    });
  }
  console.log(`      ${events.length} events (${chamberMap.length} chambers × 2)`);

  // 5. Pack
  console.log(`\n[5/5] Packaging`);
  const input: RawLessonInput = {
    lesson: {
      title: "Heart Chambers",
      objectives: ["Identify the four chambers", "Understand right-to-left flow"],
    },
    voice: "autumn",
    language: "en",
    sections: [{
      id: "s1",
      text: NARRATION,
      scene: {
        kind: "image_overlay",
        asset_id: ASSET_SHA,
        image_url: ASSET_URL,
        viewBox: ext.viewBox as [number, number, number, number],
        components,
      },
      audio_chunk_path: "/poc-heart/s1.wav",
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
    throw new Error("packaging failed");
  }

  await writeFile(join(OUT, "lesson-package.json"), JSON.stringify(pkg, null, 2));
  await writeFile(join(OUT, "meta.json"), JSON.stringify({
    slug: "poc-heart",
    title: "Heart Chambers",
    description: "Interactive anatomy diagram with synchronized highlights.",
    objectives: ["Identify chambers", "Understand blood flow"],
    sections_count: 1,
    total_duration_s: pkg.total_duration_s,
    generated_at: new Date().toISOString(),
  }, null, 2));

  console.log(`      package OK: ${pkg.events.length} events, ${pkg.total_duration_s.toFixed(2)}s total\n`);
  console.log(`✓ Wrote:`);
  console.log(`    ${join(OUT, "lesson-package.json")}`);
  console.log(`    ${join(OUT, "meta.json")}`);
  console.log(`    ${join(OUT, "s1.wav")}`);

  console.log(`\n=== Event timeline (resolved audio times) ===`);
  console.log(`   at_s    +dur   target            from → to`);
  for (const e of pkg.events) {
    const p = e.payload as any;
    console.log(`  ${e.at_s.toFixed(2).padStart(6)}s  +${(e.duration_s ?? 0).toFixed(2)}s  ${e.target.padEnd(16)}  ${p?.from?.opacity ?? "—"} → ${p?.to?.opacity ?? "—"}`);
  }

  console.log(`\n→ Open in browser: http://localhost:3000/lesson/poc-heart`);
  console.log(`   (restart dev server first: Ctrl+C then 'pnpm dev:web')`);
}

main().catch(e => { console.error(e); process.exit(1); });
