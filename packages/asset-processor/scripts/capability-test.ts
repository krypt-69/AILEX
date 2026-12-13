import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const POC = "/opt/ailex/scripts/poc/heart";
const IMG = "Heart_circulation_diagram";

function loadEnv(p: string): void {
  if (!existsSync(p)) return;
  for (const l of readFileSync(p, "utf-8").split("\n")) {
    const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

const PROMPT = `This is an anatomical diagram of the human heart with 4 colored regions: one RED, one BLUE, one YELLOW, one GREEN.

Identify which COLOR corresponds to each anatomical structure. Use anatomical position:
- LEFT ventricle: largest pumping chamber, on the viewer's BOTTOM-RIGHT of the heart
- RIGHT ventricle: other large pumping chamber, on the viewer's BOTTOM-LEFT
- LEFT atrium: smaller chamber, on the viewer's TOP-RIGHT
- RIGHT atrium: smaller chamber, on the viewer's TOP-LEFT

Return JSON only:
{"left_ventricle":"red|blue|yellow|green","right_ventricle":"red|blue|yellow|green","left_atrium":"red|blue|yellow|green","right_atrium":"red|blue|yellow|green"}`;

async function callOnce(b64: string, key: string, n: number): Promise<any> {
  const t0 = Date.now();
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen/qwen3.8-27b",
      messages: [{ role: "user", content: [
        { type: "text", text: PROMPT },
        { type: "image_url", image_url: { url: `data:image/png;base64,${b64}` } },
      ]}],
      response_format: { type: "json_object" },
      temperature: 0,
      max_tokens: 200,
    }),
  });
  const ms = Date.now() - t0;
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 150)}`);
  const j: any = await r.json();
  let c = j.choices?.[0]?.message?.content ?? "";
  if (c.startsWith("```")) c = c.replace(/^```[a-z]*\s*/, "").replace(/```\s*$/, "");
  return { answer: JSON.parse(c.trim()), ms, call: n };
}

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) { console.error("GROQ_API_KEY missing"); process.exit(1); }

  const pngPath = join(POC, "color-test", `${IMG}-colors.png`);
  const b64 = (await readFile(pngPath)).toString("base64");
  await mkdir(join(POC, "capability-test"), { recursive: true });

  console.log(`=== Capability test: ${IMG} ===\n`);
  console.log("Same prompt, same image, 5 calls, temperature=0.");
  console.log("Expected (our pick): red=left_ventricle, blue=right_ventricle, yellow=left_atrium, green=right_atrium\n");

  const expected: Record<string, string> = {
    left_ventricle: "red", right_ventricle: "blue",
    left_atrium: "yellow", right_atrium: "green",
  };

  const results: Array<{ call: number; ms: number; answer: any; score: number }> = [];

  for (let i = 1; i <= 5; i++) {
    if (i > 1) {
      console.log(`  [waiting 22s for rate limit]`);
      await new Promise(r => setTimeout(r, 22_000));
    }
    try {
      console.log(`  call ${i}/5 ...`);
      const r = await callOnce(b64, KEY, i);
      let correct = 0;
      for (const k of Object.keys(expected)) {
        if (String(r.answer[k] ?? "").toLowerCase() === expected[k]) correct++;
      }
      results.push({ call: i, ms: r.ms, answer: r.answer, score: correct });
      console.log(`    ${correct}/4 (${r.ms}ms)   ${JSON.stringify(r.answer)}`);
    } catch (e: any) {
      console.log(`    ERROR: ${e.message}`);
      results.push({ call: i, ms: 0, answer: { error: e.message }, score: -1 });
    }
  }

  console.log(`\n=== Distribution of answers ===`);
  const bundles = results.map(r => JSON.stringify(r.answer));
  const uniq = new Map<string, number>();
  for (const b of bundles) uniq.set(b, (uniq.get(b) ?? 0) + 1);
  for (const [b, n] of uniq) console.log(`  ×${n}  ${b}`);

  const scores = results.filter(r => r.score >= 0).map(r => r.score);
  const avg = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
  const allSame = new Set(bundles).size === 1;
  const passCount = results.filter(r => r.score === 4).length;

  console.log(`\n=== Verdict ===`);
  console.log(`  calls attempted: ${results.length}`);
  console.log(`  calls succeeded: ${scores.length}`);
  console.log(`  avg score: ${avg.toFixed(2)}/4`);
  console.log(`  unanimous (all 5 same answer): ${allSame}`);
  console.log(`  4/4 passes out of 5: ${passCount}`);

  let verdict: string;
  if (allSame && avg === 4) {
    verdict = "CAPABILITY CONFIRMED — model is stable and correct on this image";
  } else if (allSame && avg < 4) {
    verdict = "MODEL CONSISTENTLY WRONG — stable but identifies chambers differently from us. Our picks likely wrong, not model.";
  } else if (!allSame && passCount >= 3) {
    verdict = "MODEL CAN DO IT, WITH VOTING — 4/4 majority is achievable via majority-vote; add voting to production.";
  } else if (!allSame && avg < 2.5) {
    verdict = "CAPABILITY ABSENT — model is unstable and mostly wrong. Pivot needed.";
  } else {
    verdict = "BORDERLINE — mixed results, no clear direction.";
  }
  console.log(`  VERDICT: ${verdict}`);

  await writeFile(
    join(POC, "capability-test", `${IMG}-5calls.json`),
    JSON.stringify({ image: IMG, expected, results, verdict, unanimous: allSame, avg: Number(avg.toFixed(2)) }, null, 2) + "\n"
  );

  console.log(`\n  Written to ${join(POC, "capability-test", `${IMG}-5calls.json`)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
