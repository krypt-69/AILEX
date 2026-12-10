import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { generateLesson } from "@ailex/ai-generator";
import { packLesson, validatePackage } from "@ailex/lpf-packager";
import type { RawLessonInput, RawSection } from "@ailex/lpf-packager";
import { ttsWithChunking, stt } from "./groq.js";
import { wavDuration } from "./wav.js";
import { slugify } from "./slug.js";

export type PipelineStage =
  | "designing" | "audio" | "transcribing"
  | "packing" | "writing" | "done" | "error";

export interface PipelineProgress {
  stage: PipelineStage;
  message: string;
  current?: number;
  total?: number;
  slug?: string;
  title?: string;
  duration_s?: number;
  error?: string;
}

export interface PipelineOptions {
  api_key: string;
  output_dir: string;
  voice?: string;
  model?: string;
  on_progress?: (ev: PipelineProgress) => void;
}

export interface PipelineResult {
  slug: string;
  title: string;
  duration_s: number;
  meta: Record<string, unknown>;
  pkg: unknown;
}

function updateManifest(output_dir: string, meta: Record<string, unknown>): void {
  const manifestPath = join(output_dir, "lessons-manifest.json");
  let manifest: any[] = [];
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(readFileSync(manifestPath, "utf-8"));
      if (Array.isArray(parsed)) manifest = parsed;
    } catch { /* start fresh */ }
  }
  manifest = manifest.filter((m) => m.slug !== meta.slug);
  manifest.unshift({
    slug: meta.slug,
    title: meta.title,
    description: meta.description,
    objectives: meta.objectives,
    total_duration_s: meta.total_duration_s,
    generated_at: meta.generated_at,
  });
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
}

export async function generateFullLesson(
  topic: string,
  opts: PipelineOptions,
): Promise<PipelineResult> {
  const voice = opts.voice ?? "autumn";
  const progress = opts.on_progress ?? (() => {});
  const slug = slugify(topic);
  const outDir = join(opts.output_dir, slug);

  const fail = (err: Error): never => {
    if (existsSync(outDir)) {
      try { rmSync(outDir, { recursive: true, force: true }); } catch { /* best effort */ }
    }
    progress({ stage: "error", message: err.message, error: err.message, slug });
    throw err;
  };

  try {
    progress({ stage: "designing", message: `Designing lesson plan for "${topic}"…` });
    const gen = await generateLesson(topic, {
      api_key: opts.api_key,
      model: opts.model ?? "openai/gpt-oss-120b",
      max_attempts: 3,
    });
    const plan = gen.plan;

    if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
    mkdirSync(outDir, { recursive: true });

    const sections: RawSection[] = [];
    const total = plan.sections.length;

    for (let i = 0; i < total; i++) {
      const s = plan.sections[i];
      progress({
        stage: "audio", current: i + 1, total,
        message: `Audio ${i + 1}/${total}: "${s.narration.slice(0, 50)}…"`,
      });
      const wavBuf = await ttsWithChunking(opts.api_key, s.narration, voice);
      const wavPath = join(outDir, `s${i + 1}.wav`);
      writeFileSync(wavPath, wavBuf);
      const dur = wavDuration(wavPath);

      progress({
        stage: "transcribing", current: i + 1, total,
        message: `Aligning ${i + 1}/${total}…`,
      });
      const sttRes = await stt(opts.api_key, wavBuf);

      sections.push({
        id: `s${i + 1}`,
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

    progress({ stage: "packing", message: "Packing lesson…" });
    const input: RawLessonInput = {
      lesson: { title: plan.title, description: plan.description, objectives: plan.objectives },
      voice, language: "en", sections,
    };
    const pkg = packLesson(input);
    const errors = validatePackage(pkg);
    if (errors.length) return fail(new Error(`validation failed: ${errors[0]}`));

    progress({ stage: "writing", message: "Writing lesson files…" });
    const pkgPublic = JSON.parse(JSON.stringify(pkg));
    for (const c of pkgPublic.audio.chunks) {
      c.path = `/${slug}/${c.path.split("/").slice(-1)[0]}`;
    }
    writeFileSync(join(outDir, "lesson-package.json"), JSON.stringify(pkgPublic, null, 2));

    const meta = {
      slug,
      title: plan.title,
      description: plan.description,
      objectives: plan.objectives,
      sections_count: plan.sections.length,
      total_duration_s: pkg.total_duration_s,
      generated_at: new Date().toISOString(),
    };
    writeFileSync(join(outDir, "meta.json"), JSON.stringify(meta, null, 2));
    updateManifest(opts.output_dir, meta);

    progress({
      stage: "done",
      message: `"${plan.title}" ready — ${pkg.total_duration_s.toFixed(1)}s`,
      slug, title: plan.title, duration_s: pkg.total_duration_s,
    });

    return { slug, title: plan.title, duration_s: pkg.total_duration_s, meta, pkg };
  } catch (e) {
    if ((e as any)?.__already_failed) throw e;
    return fail(e as Error);
  }
}
