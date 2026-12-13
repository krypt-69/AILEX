import type {
  GenerateImageLessonOptions, GenerateImageLessonResult, ImageLessonDraft,
  ManifestComponent,
} from "./types.js";
import { buildPrompt, REPAIR_PROMPT } from "./prompt.js";
import { validateImageLessonDraft } from "./validate.js";

const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";

function stripFences(s: string): string {
  let t = s.trim();
  if (t.startsWith("```")) {
    t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "");
  }
  return t.trim();
}

async function callGroq(
  messages: Array<{ role: string; content: string }>,
  opts: GenerateImageLessonOptions,
): Promise<{ content: string; tokens_in: number; tokens_out: number }> {
  const max_attempts = 4;
  for (let attempt = 1; attempt <= max_attempts; attempt++) {
    let r: Response;
    try {
      r = await fetch(GROQ_URL, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${opts.api_key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: opts.model ?? "openai/gpt-oss-120b",
          messages,
          response_format: { type: "json_object" },
          temperature: 0.4,
          max_tokens: 2000,
          reasoning_effort: "low",
        }),
      });
    } catch (e: any) {
      const c = e?.cause;
      if (attempt === max_attempts) {
        throw new Error(`Groq unreachable: ${c?.code ?? e.message}`);
      }
      await new Promise(res => setTimeout(res, 3000 * attempt));
      continue;
    }

    if (r.ok) {
      const j = await r.json();
      return {
        content: j.choices?.[0]?.message?.content ?? "",
        tokens_in: j.usage?.prompt_tokens ?? 0,
        tokens_out: j.usage?.completion_tokens ?? 0,
      };
    }

    if (r.status === 413 || r.status === 429) {
      const retry_after = r.headers.get("retry-after");
      const wait_s = retry_after ? parseInt(retry_after, 10) : (attempt * 25);
      console.warn(`[image-lesson] ${r.status} rate limit — waiting ${wait_s}s (retry ${attempt}/${max_attempts})`);
      if (attempt === max_attempts) {
        throw new Error(`Groq ${r.status} after ${max_attempts} retries`);
      }
      await new Promise(res => setTimeout(res, wait_s * 1000));
      continue;
    }

    throw new Error(`Groq ${r.status}: ${(await r.text()).slice(0, 200)}`);
  }
  throw new Error("callGroq: unreachable");
}

export async function generateImageLesson(
  topic: string,
  components: ManifestComponent[],
  opts: GenerateImageLessonOptions,
): Promise<GenerateImageLessonResult> {
  const log = opts.on_log ?? (() => {});
  const max_attempts = opts.max_attempts ?? 3;
  const t0 = Date.now();
  let tokens_in = 0;
  let tokens_out = 0;

  const messages: Array<{ role: string; content: string }> = [
    { role: "system", content: "You are a teaching assistant. Reply with valid JSON only." },
    { role: "user", content: buildPrompt({ topic, components }) },
  ];

  for (let attempt = 1; attempt <= max_attempts; attempt++) {
    log(`attempt ${attempt}/${max_attempts}...`);
    const r = await callGroq(messages, opts);
    tokens_in += r.tokens_in;
    tokens_out += r.tokens_out;

    let parsed: unknown;
    try {
      parsed = JSON.parse(stripFences(r.content));
    } catch (e) {
      log(`  JSON parse failed: ${(e as Error).message}`);
      messages.push({ role: "assistant", content: r.content });
      messages.push({
        role: "user",
        content: "Your output was not valid JSON. Return ONLY valid JSON, no markdown.",
      });
      continue;
    }

    const errors = validateImageLessonDraft(parsed, components);
    if (errors.length === 0) {
      log(`  OK (${r.tokens_in} in, ${r.tokens_out} out)`);
      return {
        lesson: parsed as ImageLessonDraft,
        attempts: attempt,
        tokens_in,
        tokens_out,
        latency_ms: Date.now() - t0,
      };
    }

    log(`  ${errors.length} validation error(s): ${errors[0]}`);
    messages.push({ role: "assistant", content: r.content });
    messages.push({ role: "user", content: REPAIR_PROMPT(errors.join("\n")) });
    await new Promise(res => setTimeout(res, 4000));
  }

  throw new Error(`generateImageLesson: failed after ${max_attempts} attempts`);
}
