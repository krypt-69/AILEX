import { readFile } from "node:fs/promises";

export interface IdentifiedComponent {
  badge: number;
  name: string;
  role: "primary" | "supporting" | "decoration";
  confidence: number;
}

export interface IdentifyResult {
  ok: true;
  topic: string;
  components: IdentifiedComponent[];
  model: string;
  elapsed_ms: number;
}

export interface IdentifyFailure {
  ok: false;
  reason: string;
  raw?: string;
}

function stripFences(s: string): string {
  let t = s.trim();
  if (t.startsWith("```")) t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "");
  return t.trim();
}

const IDENTIFY_PROMPT = (topic: string, maxBadge: number) => `Educational diagram about "${topic}".

There are ${maxBadge} colored regions, each marked with a numbered black circle badge (1 to ${maxBadge}). Badge 1 is on the LARGEST visible region, badge ${maxBadge} on the smallest.

For EACH badge, tell me what structure it represents. If you cannot identify a badge with confidence, use the name "unknown".

Return ONLY this JSON, no prose, no markdown:
{
  "components": [
    { "badge": 1, "name": "left ventricle", "confidence": 0.9 },
    { "badge": 2, "name": "unknown", "confidence": 0.0 }
  ]
}

Rules:
- Include all ${maxBadge} badges in the array, one per badge.
- Use "unknown" when you are not sure. Do NOT guess.
- Use 2-4 word anatomical/technical names. Prefer textbook terminology.
- Confidence is 0.0 to 1.0. Be honest; use ≤0.5 if unsure.`;

export async function identifyComponents(
  annotatedPngPath: string,
  topic: string,
  candidateCount: number,
  apiKey: string,
): Promise<IdentifyResult | IdentifyFailure> {
  let b64: string;
  try {
    b64 = (await readFile(annotatedPngPath)).toString("base64");
  } catch (e: any) {
    return { ok: false, reason: `could not read annotated png: ${e.message}` };
  }

  // Two-phase request strategy:
  //   Phase A: use response_format: json_object (server validates + guarantees JSON)
  //   Phase B: if server rejects with json_validate_failed, retry WITHOUT
  //            response_format. The model writes JSON freely; we strip fences.
  //   This handles the case where the model gets confused and returns
  //   malformed JSON under the strict mode.

  type Attempt = {
    max_tokens: number;
    json_mode: boolean;
    wait_before_ms: number;
    label: string;
  };

  const attempts: Attempt[] = [
    { max_tokens: 1000, json_mode: true,  wait_before_ms: 0,     label: "json mode, 1000" },
    { max_tokens: 1000, json_mode: false, wait_before_ms: 3000,  label: "no json mode, 1000" },
    { max_tokens: 800,  json_mode: false, wait_before_ms: 65000, label: "no json mode, 800 (post-429 full-minute wait)" },
  ];

  let lastError = "";
  let content = "";
  let elapsed_ms = 0;

  for (let attempt = 0; attempt < attempts.length; attempt++) {
    const a = attempts[attempt];
    if (a.wait_before_ms > 0) await new Promise(r => setTimeout(r, a.wait_before_ms));

    const reqBody: any = {
      model: "qwen/qwen3.8-27b",
      messages: [{
        role: "user",
        content: [
          { type: "text", text: IDENTIFY_PROMPT(topic, candidateCount) },
          { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
        ],
      }],
      temperature: 0,
      max_tokens: a.max_tokens,
    };
    if (a.json_mode) reqBody.response_format = { type: "json_object" };

    const t0 = Date.now();
    let r: Response;
    try {
      r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify(reqBody),
      });
    } catch (e: any) {
      lastError = `network (${a.label}): ${e.message}`;
      continue;
    }
    elapsed_ms = Date.now() - t0;

    if (r.ok) {
      const j: any = await r.json();
      content = j.choices?.[0]?.message?.content ?? "";
      if (content) break;
      lastError = `empty content (${a.label})`;
      continue;
    }

    const errBody = await r.text();
    // json_validate_failed is retryable without response_format
    const isJsonValidateFail = errBody.includes("json_validate_failed");
    const is429 = r.status === 429;

    if ((isJsonValidateFail || is429) && attempt < attempts.length - 1) {
      lastError = `${a.label}: HTTP ${r.status} ${isJsonValidateFail ? "(json_validate_failed)" : "(429)"}`;
      console.warn(`      [identify] ${a.label} failed (${isJsonValidateFail ? "json invalid" : "rate limit"}), trying next attempt`);
      continue;
    }
    return { ok: false, reason: `HTTP ${r.status} (${a.label}): ${errBody.slice(0, 200)}` };
  }

  if (!content) {
    return { ok: false, reason: lastError || "no content from model" };
  }

  const cleaned = stripFences(content);

  let parsed: any;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return { ok: false, reason: "not JSON", raw: content.slice(0, 400) };
  }

  if (parsed.not_about_topic === true) {
    return { ok: false, reason: "diagram is not about the requested topic" };
  }
  if (!Array.isArray(parsed.components)) {
    return { ok: false, reason: "response missing 'components' array", raw: content.slice(0, 400) };
  }

  // Collect components — new schema is {badge, name, confidence}, no role.
  // Filter out "unknown" entries.
  const rawComponents: IdentifiedComponent[] = [];
  for (const c of parsed.components) {
    if (typeof c.badge !== "number" || typeof c.name !== "string") continue;
    if (c.badge < 1 || c.badge > candidateCount) continue;
    const name = c.name.toLowerCase().trim();
    if (!name || name === "unknown" || name === "n/a") continue;
    const conf = typeof c.confidence === "number" ? c.confidence : 0.5;
    if (conf < 0.4) continue;  // low-confidence guesses are noise
    rawComponents.push({
      badge: c.badge,
      name,
      role: "primary",  // no role field from model anymore
      confidence: conf,
    });
  }

  // Dedupe by name — keep the highest-confidence badge for each name.
  // (Diagrams often have two visual instances of the same conceptual
  //  component; we teach the concept once, so one badge is enough.)
  const byName = new Map<string, IdentifiedComponent>();
  for (const c of rawComponents) {
    const existing = byName.get(c.name);
    if (!existing || c.confidence > existing.confidence) {
      byName.set(c.name, c);
    }
  }
  const components = Array.from(byName.values());

  if (components.length < 2) {
    return {
      ok: false,
      reason: `only ${components.length} unique components identified (need ≥2)`,
      raw: content.slice(0, 400),
    };
  }

  components.sort((a, b) => b.confidence - a.confidence);
  const top = components.slice(0, 6);

  return { ok: true, topic, components: top, model: "qwen/qwen3.8-27b", elapsed_ms };
}

// ─────────────────────────────────────────────────────────────
// Fallback: when component identification fails, ask vision
// to describe the diagram in plain prose. That description is
// used as the "visual context" for narration even when no
// per-region highlighting is possible.
// ─────────────────────────────────────────────────────────────

const DESCRIBE_PROMPT = (topic: string) => `Describe what this diagram shows in 2 to 3 sentences.

The student is trying to learn about: ${topic}

Focus your description on:
- What KIND of diagram it is (anatomy, graph, schematic, flowchart, chart, map, etc.)
- What the main visual elements are
- What specific concept or process it illustrates

Be concrete. If it is a graph, mention what is on each axis. If it is a schematic, mention what connects to what. If it is a process diagram, describe the flow.

Return ONLY the description text. No JSON, no markdown, no preamble.`;

export interface DescribeResult {
  ok: true;
  description: string;
  elapsed_ms: number;
}

export interface DescribeFailure {
  ok: false;
  reason: string;
}

export async function describeImage(
  pngPath: string,
  topic: string,
  apiKey: string,
): Promise<DescribeResult | DescribeFailure> {
  let b64: string;
  try {
    b64 = (await readFile(pngPath)).toString("base64");
  } catch (e: any) {
    return { ok: false, reason: `read: ${e.message}` };
  }

  const t0 = Date.now();
  let r: Response;
  try {
    r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "qwen/qwen3.8-27b",
        messages: [{
          role: "user",
          content: [
            { type: "text", text: DESCRIBE_PROMPT(topic) },
            { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
          ],
        }],
        temperature: 0.2,
        max_tokens: 300,
      }),
    });
  } catch (e: any) {
    return { ok: false, reason: `network: ${e.message}` };
  }

  const elapsed_ms = Date.now() - t0;
  if (!r.ok) {
    return { ok: false, reason: `HTTP ${r.status}` };
  }

  const j: any = await r.json();
  const content = (j.choices?.[0]?.message?.content ?? "").trim();
  if (content.length < 20) {
    return { ok: false, reason: "description too short" };
  }

  return { ok: true, description: content, elapsed_ms };
}
