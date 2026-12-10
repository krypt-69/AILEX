import { NextRequest } from "next/server";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { generateFullLesson } from "@ailex/lesson-pipeline";
import type { PipelineProgress } from "@ailex/lesson-pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

function loadGroqKey(): string | null {
  if (process.env.GROQ_API_KEY) return process.env.GROQ_API_KEY;
  // Fallback for local dev: read from apps/api/.env
  const cwd = process.cwd();
  const candidates = [
    join(cwd, "..", "api", ".env"),
    join(cwd, "apps", "api", ".env"),
  ];
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, "utf-8").split("\n")) {
      const m = line.match(/^GROQ_API_KEY=(.*)$/);
      if (m && m[1].trim()) return m[1].trim();
    }
  }
  return null;
}

export async function POST(req: NextRequest): Promise<Response> {
  const body = await req.json().catch(() => ({}));
  const topic: string = (body.topic ?? "").toString().trim();

  if (topic.length < 3) {
    return Response.json({ error: "topic too short" }, { status: 400 });
  }
  if (topic.length > 300) {
    return Response.json({ error: "topic too long" }, { status: 400 });
  }

  const api_key = loadGroqKey();
  if (!api_key) {
    return Response.json(
      { error: "GROQ_API_KEY not configured (checked process.env and apps/api/.env)" },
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
      const on_progress = (ev: PipelineProgress) => send({ type: "progress", ...ev });

      try {
        send({ type: "start", topic });
        const result = await generateFullLesson(topic, {
          api_key,
          output_dir,
          voice: "autumn",
          on_progress,
        });
        send({
          type: "complete",
          slug: result.slug,
          title: result.title,
          duration_s: result.duration_s,
        });
      } catch (e) {
        send({ type: "error", message: (e as Error).message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
