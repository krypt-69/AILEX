import type { GeneratedLessonPlan, GeneratorOptions } from "./types.js";
import { SYSTEM_PROMPT, REPAIR_PROMPT } from "./prompt.js";
import { validatePlan } from "./schema.js";
import { postProcessConcepts } from "./postProcess.js";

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
  opts: GeneratorOptions,
): Promise<{ content: string; tokens_in: number; tokens_out: number }> {
  const max_attempts = 4;  // 1 original + 3 retries
  let last_error_detail = "";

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
          temperature: 0.3,
          max_tokens: 2500,
          reasoning_effort: "low",
        }),
      });
    } catch (fetch_err) {
      // Node fetch throws bare "fetch failed" — the underlying cause is in .cause
      const cause = (fetch_err as any)?.cause;
      const code = cause?.code ?? cause?.errno ?? "unknown";
      const msg = cause?.message ?? String(cause ?? fetch_err);
      last_error_detail = `${code}: ${msg}`;
      console.warn(`[generator] network error attempt ${attempt}/${max_attempts}: ${last_error_detail}`);
      if (attempt === max_attempts) {
        throw new Error(`Groq unreachable after ${max_attempts} attempts. Last error: ${last_error_detail}`);
      }
      // Exponential backoff: 3s, 6s, 12s
      const wait_s = 3 * Math.pow(2, attempt - 1);
      await new Promise(resolve => setTimeout(resolve, wait_s * 1000));
      continue;
    }

    // We got an HTTP response — check status
    if (r.ok) {
      const j = await r.json();
      return {
        content: j.choices?.[0]?.message?.content ?? "",
        tokens_in: j.usage?.prompt_tokens ?? 0,
        tokens_out: j.usage?.completion_tokens ?? 0,
      };
    }

    // Rate limits: retry with backoff
    if (r.status === 413 || r.status === 429) {
      const body = await r.text();
      const retry_after = r.headers.get("retry-after");
      const wait_s = retry_after ? parseInt(retry_after, 10) : (attempt * 20);
      console.warn(`[generator] ${r.status} rate limit — waiting ${wait_s}s before retry ${attempt}/${max_attempts}`);
      if (attempt === max_attempts) {
        throw new Error(`Groq ${r.status} after ${max_attempts} retries: ${body.slice(0, 300)}`);
      }
      await new Promise(resolve => setTimeout(resolve, wait_s * 1000));
      continue;
    }

    // Other HTTP errors — do NOT retry (they won't fix themselves)
    const body = await r.text();
    throw new Error(`Groq ${r.status}: ${body.slice(0, 300)}`);
  }

  throw new Error(`callGroq: unreachable (last: ${last_error_detail})`);
}

export interface GenerateResult {
  plan: GeneratedLessonPlan;
  attempts: number;
  tokens_in: number;
  tokens_out: number;
  latency_ms: number;
}

export async function generateLesson(
  topic: string,
  opts: GeneratorOptions,
): Promise<GenerateResult> {
  const log = opts.on_log ?? (() => {});
  const max_attempts = opts.max_attempts ?? 3;
  const t0 = Date.now();
  let tokens_in = 0;
  let tokens_out = 0;

  const messages: Array<{ role: string; content: string }> = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `Topic: ${topic}` },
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

    const errors = validatePlan(parsed);
    if (errors.length === 0) {
      log(`  OK (${r.tokens_in} in, ${r.tokens_out} out)`);
      const postProcessed = postProcessConcepts(parsed as GeneratedLessonPlan);
      return {
        plan: postProcessed,
        attempts: attempt,
        tokens_in,
        tokens_out,
        latency_ms: Date.now() - t0,
      };
    }

    log(`  ${errors.length} validation error(s): ${errors[0]}`);
    messages.push({ role: "assistant", content: r.content });
    messages.push({ role: "user", content: REPAIR_PROMPT(errors.join("\n")) });
    // Space out retries to stay within Groq's TPM limit
    await new Promise(resolve => setTimeout(resolve, 5000));
  }

  throw new Error(`generateLesson: failed after ${max_attempts} attempts`);
}
