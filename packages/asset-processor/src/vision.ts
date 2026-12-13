import { readFile } from "node:fs/promises";

export interface VisionResult {
  ok: boolean;
  model: string;
  predictions?: {
    left_ventricle: number | null;
    right_ventricle: number | null;
    left_atrium: number | null;
    right_atrium: number | null;
  };
  raw_response?: string;
  error?: string;
  elapsed_ms: number;
}

const GROQ_API = "https://api.groq.com/openai/v1/chat/completions";

const VISION_PROMPT = `This is an anatomical diagram of the human heart.
Every colored region has a black circle badge with a white number on it.
The number identifies the region.

Look at the image carefully and determine which badge number corresponds to
each of these four anatomical structures:

  left_ventricle:  the biggest pumping chamber, located on the viewer's RIGHT
                   side and toward the BOTTOM of the heart
  right_ventricle: the other large pumping chamber, on the viewer's LEFT side,
                   toward the BOTTOM
  left_atrium:     smaller chamber above the left ventricle, TOP-RIGHT
  right_atrium:    smaller chamber above the right ventricle, TOP-LEFT

Important: in anatomy diagrams the "anatomical left" appears on the viewer's
right because the patient is facing us. Use the positions described above,
not words alone.

Reply with ONLY this JSON, no prose, no markdown:
{
  "left_ventricle": <integer badge number, or null if not visible>,
  "right_ventricle": <integer badge number, or null>,
  "left_atrium": <integer badge number, or null>,
  "right_atrium": <integer badge number, or null>
}`;

const MODEL_CHAIN = [
  "qwen/qwen3.8-27b",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
];

function stripFences(s: string): string {
  let t = s.trim();
  if (t.startsWith("```")) {
    t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "");
  }
  return t.trim();
}

async function callOneModel(model: string, pngBase64: string, apiKey: string): Promise<VisionResult> {
  const t0 = Date.now();
  try {
    const r = await fetch(GROQ_API, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages: [{
          role: "user",
          content: [
            { type: "text", text: VISION_PROMPT },
            { type: "image_url", image_url: { url: `data:image/png;base64,${pngBase64}` } },
          ],
        }],
        response_format: { type: "json_object" },
        temperature: 0,
        max_tokens: 300,
      }),
    });
    const elapsed_ms = Date.now() - t0;
    if (!r.ok) {
      const body = await r.text();
      return { ok: false, model, error: `HTTP ${r.status}: ${body.slice(0, 300)}`, elapsed_ms };
    }
    const j: any = await r.json();
    const content = j.choices?.[0]?.message?.content ?? "";
    const cleaned = stripFences(content);
    let parsed: any;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return { ok: false, model, error: `not JSON: ${cleaned.slice(0, 200)}`, raw_response: content, elapsed_ms };
    }
    const coerce = (v: any): number | null =>
      typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
    return {
      ok: true,
      model,
      predictions: {
        left_ventricle: coerce(parsed.left_ventricle),
        right_ventricle: coerce(parsed.right_ventricle),
        left_atrium: coerce(parsed.left_atrium),
        right_atrium: coerce(parsed.right_atrium),
      },
      raw_response: content,
      elapsed_ms,
    };
  } catch (e: any) {
    return { ok: false, model, error: e.message, elapsed_ms: Date.now() - t0 };
  }
}

export async function visionMapChambers(
  pngPath: string,
  apiKey: string,
): Promise<VisionResult> {
  const buf = await readFile(pngPath);
  const base64 = buf.toString("base64");
  const errors: string[] = [];
  for (const model of MODEL_CHAIN) {
    console.log(`    trying ${model} ...`);
    const r = await callOneModel(model, base64, apiKey);
    if (r.ok) {
      console.log(`    ✓ ${model} responded in ${r.elapsed_ms}ms`);
      return r;
    }
    console.log(`    ✗ ${model}: ${r.error}`);
    errors.push(`${model}: ${r.error}`);
  }
  return {
    ok: false,
    model: "none",
    error: `all models failed. ${errors.join(" | ")}`,
    elapsed_ms: 0,
  };
}
