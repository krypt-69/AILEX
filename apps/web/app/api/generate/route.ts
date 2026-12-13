import { NextRequest } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateFullLesson } from "@ailex/lesson-pipeline";
import { generateImageLessonForTopic, slugify } from "@ailex/lesson-pipeline";
import type { PipelineProgress } from "@ailex/lesson-pipeline";
import type { ImageLessonProgress } from "@ailex/lesson-pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

function loadGroqKey(): string | null {
  if (process.env.GROQ_API_KEY) return process.env.GROQ_API_KEY;
  const cwd = process.cwd();
  const candidates = [
    join(cwd, "..", "api", ".env"),
    join(cwd, "apps", "api", ".env"),
    "/opt/ailex/apps/api/.env",
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf-8").split("\n")) {
      const m = line.match(/^GROQ_API_KEY=(.*)$/);
      if (m && m[1].trim()) return m[1].trim().replace(/^["']|["']$/g, "");
    }
  }
  return null;
}

export async function POST(req: NextRequest): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const topic: string = (body.topic ?? "").toString().trim();
  const preferredMode: string = (body.mode ?? "auto").toString();

  if (topic.length < 3) {
    return Response.json({ error: "topic too short" }, { status: 400 });
  }
  if (topic.length > 300) {
    return Response.json({ error: "topic too long" }, { status: 400 });
  }

  const api_key = loadGroqKey();
  if (!api_key) {
    return Response.json(
      { error: "GROQ_API_KEY not configured" },
      { status: 500 },
    );
  }

  const output_dir = join(process.cwd(), "public");
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (data: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(data)}\n\n`));
      };

      try {
        send({ type: "start", topic, mode: preferredMode });

        // ─────── TRY IMAGE PIPELINE (unless text was forced) ───────
        if (preferredMode !== "text") {
          const onProgress = (ev: ImageLessonProgress) => {
            send({
              type: "progress",
              mode: "image",
              stage: ev.stage,
              message: ev.message,
              current: ev.current,
              total: ev.total,
              slug: ev.slug,
              title: ev.title,
              duration_s: ev.duration_s,
            });
          };

          const imageResult = await generateImageLessonForTopic(topic, {
            api_key,
            output_dir,
            on_progress: onProgress,
          });

          if (imageResult.ok) {
            send({
              type: "complete",
              mode: "image",
              slug: imageResult.slug,
              title: imageResult.title,
              duration_s: imageResult.duration_s,
            });
            controller.close();
            return;
          }

          // Image pipeline failed. Send a fallback notice then try text.
          send({
            type: "progress",
            mode: "image",
            stage: "fallback",
            message: `No usable image diagram (${imageResult.reason}). Falling back to text lesson…`,
          });
        }

        // ─────── FALLBACK: TEXT PIPELINE ───────
        const onTextProgress = (ev: PipelineProgress) => {
          send({
            type: "progress",
            mode: "text",
            stage: ev.stage,
            message: ev.message,
            current: ev.current,
            total: ev.total,
          });
        };

        const textResult = await generateFullLesson(topic, {
          api_key,
          output_dir,
          voice: "autumn",
          on_progress: onTextProgress,
        });

        send({
          type: "complete",
          mode: "text",
          slug: textResult.slug,
          title: textResult.title,
          duration_s: textResult.duration_s,
        });
      } catch (e) {
        const err = e as any;
        send({ type: "error", message: err?.message ?? String(e) });
      } finally {
        try { controller.close(); } catch { /* already closed */ }
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
