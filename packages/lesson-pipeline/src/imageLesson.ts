import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");

import {
  discoverAsset,
  identifyComponents,
  sanitizeSvg,
  extractCandidates,
  sortAndLimitCandidates,
} from "@ailex/asset-processor";
import { generateImageLesson, proposeVisualConcepts } from "@ailex/ai-generator";
import { packLesson, validatePackage } from "@ailex/lpf-packager";
import { normalizeTokens } from "@ailex/lpf-packager/src/triggers.js";
import { slugify } from "./slug.js";
import type { RawLessonInput, RawEvent } from "@ailex/lpf-packager";

export interface ImageLessonProgress {
  stage:
    | "proposing"     // NEW: AI is proposing visual concepts
    | "discovering"
    | "identified"
    | "narrating"
    | "audio"
    | "packing"
    | "writing"
    | "complete"
    | "fallback"
    | "error";
  message: string;
  current?: number;
  total?: number;
  slug?: string;
  title?: string;
  duration_s?: number;
  error?: string;
}

export interface ImageLessonResult {
  ok: true;
  slug: string;
  title: string;
  duration_s: number;
}

export interface ImageLessonFailure {
  ok: false;
  reason: string;
  stage: string;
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

function countMatchesInText(phrase: string, text: string): number {
  const phraseTokens = normalizeTokens(phrase);
  const textTokens = normalizeTokens(text);
  if (phraseTokens.length === 0) return 0;
  let count = 0;
  for (let i = 0; i <= textTokens.length - phraseTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < phraseTokens.length; j++) {
      if (textTokens[i + j] !== phraseTokens[j]) { ok = false; break; }
    }
    if (ok) count++;
  }
  return count;
}

function countPhraseOccurrences(
  phrase: string,
  sections: Array<{ text: string }>,
  upToExclusive: number,
): number {
  let count = 0;
  for (let i = 0; i < upToExclusive && i < sections.length; i++) {
    count += countMatchesInText(phrase, sections[i].text);
  }
  return count;
}

function buildEvents(
  aiSections: Array<{ text: string; focus_component: string; trigger_phrase: string }>,
  totalDuration: number,
): RawEvent[] {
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
    const startPhrase = aiSections[run.startSection].trigger_phrase;
    const startOccurrence = 1 + countPhraseOccurrences(startPhrase, aiSections, run.startSection);
    const nextSection = run.endSection + 1;
    events.push({
      id: `hl_${r}_${run.component}`, kind: "duration", action: "region_opacity",
      target: run.component,
      trigger: { phrase: startPhrase, occurrence: startOccurrence },
      duration: { seconds: 0.4 },
      payload: { property: "opacity", from: { opacity: 0 }, to: { opacity: 0.55 } },
    });
    if (nextSection >= aiSections.length) {
      events.push({
        id: `fade_${r}_${run.component}`, kind: "duration", action: "region_opacity",
        target: run.component,
        trigger: { at_s: Math.max(totalDuration - 0.5, 0.5) },
        duration: { seconds: 0.3 },
        payload: { property: "opacity", from: { opacity: 0.55 }, to: { opacity: 0 } },
      });
    } else {
      const fadePhrase = aiSections[nextSection].trigger_phrase;
      const fadeOccurrence = 1 + countPhraseOccurrences(fadePhrase, aiSections, nextSection);
      events.push({
        id: `fade_${r}_${run.component}`, kind: "duration", action: "region_opacity",
        target: run.component,
        trigger: { phrase: fadePhrase, occurrence: fadeOccurrence },
        duration: { seconds: 0.3 },
        payload: { property: "opacity", from: { opacity: 0.55 }, to: { opacity: 0 } },
      });
    }
  }
  return events;
}

function updateManifest(outputDir: string, entry: {
  slug: string; title: string; description: string;
  objectives: string[]; total_duration_s: number;
  generated_at: string; mode: "image" | "text";
}): void {
  const manifestPath = join(outputDir, "lessons-manifest.json");
  let manifest: any[] = [];
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
      if (Array.isArray(parsed)) manifest = parsed;
    } catch { /* start fresh */ }
  }
  manifest = manifest.filter((m) => m.slug !== entry.slug);
  manifest.unshift(entry);
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

export async function generateImageLessonForTopic(
  topic: string,
  opts: {
    api_key: string;
    output_dir: string;
    voice?: string;
    on_progress?: (ev: ImageLessonProgress) => void;
  },
): Promise<ImageLessonResult | ImageLessonFailure> {
  const progress = opts.on_progress ?? (() => {});
  const slug = slugify(topic);

  try {
    // ─── STEP A: AI proposes visual concepts ───
    // Strip natural-language prefixes ("teach me about", "explain", etc.)
    // so the proposal prompt sees the clean subject.
    const cleanTopic = topic
      .replace(/^(teach me about|teach me|explain|show me|tell me about|tell me|help me understand|what is|what are|how does|how do|how is|how)\s+/i, "")
      .trim() || topic;

    progress({ stage: "proposing", message: `Thinking about what visuals would teach "${cleanTopic}"…` });
    const proposals = await proposeVisualConcepts(cleanTopic, { api_key: opts.api_key });

    if (!proposals.ok) {
      progress({ stage: "proposing", message: `Concept proposal failed: ${proposals.reason}` });
      return { ok: false, reason: proposals.reason, stage: "proposing" };
    }

    if (proposals.concepts.length === 0) {
      progress({
        stage: "proposing",
        message: `"${topic}" can't be meaningfully diagrammed. Falling back to text.`,
      });
      return { ok: false, reason: `AI determined "${topic}" is not diagrammable`, stage: "proposing" };
    }

    progress({
      stage: "proposing",
      message: `Proposed ${proposals.concepts.length} visual concept(s): ${proposals.concepts.map(c => c.concept).join(", ")}`,
    });

    // ─── STEP B: try each concept in order ───
    // Advance to the next concept on EITHER discovery failure OR vision
    // identification failure. Only stop when we have BOTH a usable diagram
    // AND identified components.
    let discovery: Awaited<ReturnType<typeof discoverAsset>> | null = null;
    let identification: Awaited<ReturnType<typeof identifyComponents>> | null = null;
    let chosenConcept: typeof proposals.concepts[0] | null = null;
    const triedConcepts: string[] = [];

    for (const concept of proposals.concepts) {
      progress({
        stage: "discovering",
        message: `Trying "${concept.concept}" — searching for ${concept.queries.join(" / ")}…`,
      });

      const result = await discoverAsset(concept.concept, {
        maxCandidates: 6,
        preQueries: concept.queries,
        onLog: (m) => progress({ stage: "discovering", message: `  ${m}` }),
      });

      if (!result.ok) {
        triedConcepts.push(`${concept.concept} (no diagram: ${result.reason})`);
        continue;
      }

      progress({
        stage: "identified",
        message: `Found "${result.title}" for concept "${concept.concept}" — identifying components…`,
      });

      const ident = await identifyComponents(
        result.annotatedPngPath,
        topic,
        result.candidateCount,
        opts.api_key,
      );

      if (!ident.ok) {
        triedConcepts.push(`${concept.concept} (vision failed: ${ident.reason})`);
        progress({
          stage: "discovering",
          message: `  vision failed on "${result.title}" — trying next concept`,
        });
        continue;
      }

      // Both succeeded — lock in this concept
      discovery = result;
      identification = ident;
      chosenConcept = concept;
      break;
    }

    if (!discovery || !identification || !chosenConcept) {
      progress({
        stage: "fallback",
        message: `No concept produced a usable lesson. Tried: ${triedConcepts.join("; ")}`,
      });
      return {
        ok: false,
        reason: `no usable diagram+identification for any proposed concept`,
        stage: "discovering",
      };
    }

    const identComponents = (identification as any).components as Array<{ badge: number; name: string; role: string; confidence: number }>;
    progress({
      stage: "identified",
      message: `Identified ${identComponents.length} components: ${identComponents.map(c => c.name).join(", ")}`,
    });

    // Extract geometry
    const raw = await readFile(discovery.localSvgPath, "utf-8");
    const san = sanitizeSvg(raw);
    if (!san.ok) return { ok: false, reason: san.reason ?? "sanitize failed", stage: "identified" };
    const ext = extractCandidates(san.sanitized!);
    if (!ext.ok) return { ok: false, reason: ext.reason ?? "extract failed", stage: "identified" };

    const picked = sortAndLimitCandidates(ext.candidates, discovery.candidateCount);

    const componentMap = identComponents.map(c => {
      const cand = picked[c.badge - 1];
      if (!cand) throw new Error(`badge ${c.badge} not in picked list (have ${picked.length})`);
      return {
        id: c.name.replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 30),
        name: c.name.replace(/\b\w/g, ch => ch.toUpperCase()),
        badge: c.badge,
        cand,
      };
    });

    progress({
      stage: "narrating",
      message: `AI writing narration that teaches "${topic}" via the "${chosenConcept.concept}" diagram…`,
    });
    const gen = await generateImageLesson(
      topic,
      componentMap.map(c => ({ id: c.id, name: c.name })),
      {
        api_key: opts.api_key,
        visual_context: chosenConcept.concept,
        on_log: (m) => progress({ stage: "narrating", message: `  ${m}` }),
      },
    );

    progress({
      stage: "narrating",
      message: `"${gen.lesson.title}" — ${gen.lesson.sections.length} sections written`,
      title: gen.lesson.title,
    });

    const outDir = join(opts.output_dir, slug);
    await mkdir(outDir, { recursive: true });

    progress({ stage: "audio", message: "Generating audio and aligning word timestamps…" });
    const fullNarration = gen.lesson.sections.map(s => s.text).join(" ");
    const wavBuf = await tts(opts.api_key, fullNarration);
    await writeFile(join(outDir, "s1.wav"), wavBuf);
    const dur = wavDuration(join(outDir, "s1.wav"));
    const stt_res = await stt(opts.api_key, wavBuf);

    progress({ stage: "packing", message: `Packing lesson (${dur.toFixed(1)}s, ${stt_res.words.length} words)…` });
    const assetUrl = `/assets/${discovery.sha1}/${discovery.title}.svg`;
    const assetDir = join(opts.output_dir, "assets", discovery.sha1);
    await mkdir(assetDir, { recursive: true });
    await writeFile(join(assetDir, `${discovery.title}.svg`), raw);

    const events = buildEvents(gen.lesson.sections, dur);
    const input: RawLessonInput = {
      lesson: { title: gen.lesson.title, objectives: gen.lesson.objectives },
      voice: opts.voice ?? "autumn", language: "en",
      sections: [{
        id: "s1", text: fullNarration,
        scene: {
          kind: "image_overlay",
          asset_id: discovery.sha1,
          image_url: assetUrl,
          viewBox: discovery.viewBox as [number, number, number, number],
          components: componentMap.map(c => ({
            id: c.id, name: c.name,
            bbox: c.cand.bbox as [number, number, number, number],
            geometries: [{ kind: "svg_path" as const, d: c.cand.transformed_d }],
          })),
        },
        audio_chunk_path: `/${slug}/s1.wav`,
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
      return { ok: false, reason: `pack: ${e.message}`, stage: "packing" };
    }
    const errs = validatePackage(pkg);
    if (errs.length) {
      return { ok: false, reason: `validation: ${errs[0]}`, stage: "packing" };
    }

    progress({ stage: "writing", message: "Writing lesson files…" });
    await writeFile(join(outDir, "lesson-package.json"), JSON.stringify(pkg, null, 2));
    const meta = {
      slug, title: gen.lesson.title, description: gen.lesson.description,
      objectives: gen.lesson.objectives, sections_count: 1,
      total_duration_s: pkg.total_duration_s,
      generated_at: new Date().toISOString(),
      source_asset: { title: discovery.title, sha1: discovery.sha1, url: discovery.sourceUrl },
      visual_concept: {
        concept: chosenConcept.concept,
        rationale: chosenConcept.rationale,
        all_proposals: proposals.concepts.map(c => c.concept),
      },
    };
    await writeFile(join(outDir, "meta.json"), JSON.stringify(meta, null, 2));
    updateManifest(opts.output_dir, { ...meta, mode: "image" });

    progress({
      stage: "complete",
      message: `"${gen.lesson.title}" ready — ${dur.toFixed(1)}s`,
      slug, title: gen.lesson.title, duration_s: dur,
    });

    return { ok: true, slug, title: gen.lesson.title, duration_s: dur };
  } catch (e: any) {
    return { ok: false, reason: e.message, stage: "error" };
  }
}
