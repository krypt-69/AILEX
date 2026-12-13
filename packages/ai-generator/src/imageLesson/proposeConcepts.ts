import type { GenerateImageLessonOptions } from "./types.js";

export interface VisualConcept {
  concept: string;       // what the diagram shows, e.g. "supply and demand"
  queries: string[];     // 1-3 search queries most likely to find such a diagram
  rationale: string;     // why this concept teaches the topic
}

export interface ConceptProposalResult {
  ok: true;
  topic: string;
  concepts: VisualConcept[];
  tokens_in: number;
  tokens_out: number;
  latency_ms: number;
}

export interface ConceptProposalFailure {
  ok: false;
  reason: string;
  raw?: string;
}

const PROPOSE_PROMPT = (topic: string) => `You are designing the VISUAL component of a lesson.

The student asked: "${topic}"

Your job: propose 3 to 5 SPECIFIC visual concepts that would let a teacher explain "${topic}" using a diagram.

A good visual concept:
- Is a specific system, process, or relationship that CAN BE DRAWN as a diagram
- Has standard educational diagrams available (Wikimedia Commons, textbooks)
- ACTUALLY helps teach "${topic}", either directly or as a foundational concept

Examples of good decompositions:
- Topic: "money"
  → "supply and demand" (shows how prices work)
  → "circular flow of income" (shows how money moves in an economy)
  → "central bank operations" (shows who controls money supply)
  → "inflation curve" (shows money losing value)
- Topic: "how the heart pumps blood"
  → "human heart anatomy" (shows chambers and flow)
  → "cardiac cycle" (shows the pumping sequence)
- Topic: "how a computer works"
  → "CPU architecture" (shows the processor)
  → "Von Neumann architecture" (shows the stored-program model)

Examples of BAD proposals:
- Topic: "money" → "a money diagram" (there is no such diagram)
- Topic: "love" → "love chart" (too abstract)
- Topic: "how the heart pumps blood" → "an arrow diagram" (too generic)

IMPORTANT: If the topic is genuinely un-teachable through diagrams (love, philosophy, ethics, emotions, abstract ideas) — return an EMPTY array. The system will fall back to a text-only lesson for that topic. Do NOT invent concepts for the sake of having concepts.

For each concept, provide 1-3 short search queries (2-4 words each) that would find such a diagram on Wikimedia Commons. Use the terms textbooks and diagram files use.

Return ONLY this JSON, no prose, no markdown:
{
  "concepts": [
    {
      "concept": "supply and demand",
      "queries": ["supply demand diagram", "supply and demand curve"],
      "rationale": "shows how prices are set, which is central to understanding money"
    }
  ]
}`;

function stripFences(s: string): string {
  let t = s.trim();
  if (t.startsWith("```")) t = t.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "");
  return t.trim();
}

export async function proposeVisualConcepts(
  topic: string,
  opts: GenerateImageLessonOptions,
): Promise<ConceptProposalResult | ConceptProposalFailure> {
  const t0 = Date.now();
  let r: Response;
  try {
    r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${opts.api_key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: opts.model ?? "openai/gpt-oss-120b",
        messages: [
          { role: "system", content: "You design visual teaching strategies. Reply with JSON only." },
          { role: "user", content: PROPOSE_PROMPT(topic) },
        ],
        response_format: { type: "json_object" },
        temperature: 0.5,
        max_tokens: 800,
        reasoning_effort: "low",
      }),
    });
  } catch (e: any) {
    return { ok: false, reason: `network: ${e.message}` };
  }

  const elapsed_ms = Date.now() - t0;
  if (!r.ok) {
    return { ok: false, reason: `HTTP ${r.status}: ${(await r.text()).slice(0, 200)}` };
  }

  const j: any = await r.json();
  const content = j.choices?.[0]?.message?.content ?? "";
  const tokens_in = j.usage?.prompt_tokens ?? 0;
  const tokens_out = j.usage?.completion_tokens ?? 0;

  let parsed: any;
  try {
    parsed = JSON.parse(stripFences(content));
  } catch {
    return { ok: false, reason: "not JSON", raw: content.slice(0, 400) };
  }

  if (!Array.isArray(parsed.concepts)) {
    return { ok: false, reason: "response missing 'concepts' array", raw: content.slice(0, 400) };
  }

  const concepts: VisualConcept[] = [];
  for (const c of parsed.concepts) {
    if (typeof c.concept !== "string") continue;
    if (!Array.isArray(c.queries) || c.queries.length === 0) continue;
    const validQueries = c.queries.filter((q: any) =>
      typeof q === "string" && q.trim().length > 0 && q.length < 80,
    );
    if (validQueries.length === 0) continue;
    concepts.push({
      concept: c.concept.trim().slice(0, 100),
      queries: validQueries.slice(0, 3),
      rationale: typeof c.rationale === "string" ? c.rationale.slice(0, 200) : "",
    });
  }

  // Empty array is a valid answer (topic is un-teachable visually)
  return {
    ok: true,
    topic,
    concepts: concepts.slice(0, 5),
    tokens_in,
    tokens_out,
    latency_ms: elapsed_ms,
  };
}
