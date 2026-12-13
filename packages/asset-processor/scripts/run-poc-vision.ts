import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { visionMapChambers } from "../src/vision.js";
import { compare, type GroundTruth } from "../src/validate.js";

const POC = "/opt/ailex/scripts/poc/heart";
const HEARTS = ["Heart_circulation_diagram", "Heart_numlabels", "Heart_vsd"];

function loadEnv(path: string): void {
  if (!existsSync(path)) return;
  const txt = readFileSync(path, "utf-8");
  for (const line of txt.split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) { console.error("GROQ_API_KEY not set"); process.exit(1); }

  await mkdir(join(POC, "predictions"), { recursive: true });
  await mkdir(join(POC, "reports"), { recursive: true });

  const summary: string[] = [
    "# POC Turn 2 — Vision Mapping vs Ground Truth",
    "",
    "Model chain: qwen/qwen3.8-27b → llama-4-scout → llama-4-maverick",
    "",
    "| Heart | LV | RV | LA | RA | Correct | Pass |",
    "|---|---|---|---|---|---|---|",
  ];
  let total_pass = 0;

  for (const h of HEARTS) {
    console.log(`\n═══ ${h} ═══`);
    const pngPath = join(POC, "annotated", `${h}-annotated.png`);
    if (!existsSync(pngPath)) {
      console.error(`  MISSING ${pngPath} — skipping`);
      summary.push(`| ${h} | — | — | — | — | — | MISSING PNG |`);
      continue;
    }
    const truth: GroundTruth = JSON.parse(await readFile(join(POC, "ground-truth", `${h}.json`), "utf-8"));
    const vision = await visionMapChambers(pngPath, KEY);

    if (!vision.ok || !vision.predictions) {
      console.error(`  VISION FAILED: ${vision.error}`);
      await writeFile(
        join(POC, "predictions", `${h}.json`),
        JSON.stringify({ error: vision.error, model: vision.model }, null, 2) + "\n",
      );
      summary.push(`| ${h} | — | — | — | — | — | VISION FAILED |`);
      continue;
    }

    await writeFile(
      join(POC, "predictions", `${h}.json`),
      JSON.stringify({ model: vision.model, elapsed_ms: vision.elapsed_ms, predictions: vision.predictions, raw: vision.raw_response }, null, 2) + "\n",
    );

    const cmp = compare(vision.predictions, truth);
    await writeFile(
      join(POC, "reports", `${h}-comparison.json`),
      JSON.stringify(cmp, null, 2) + "\n",
    );

    console.log(`  model: ${vision.model}`);
    console.log(`  ─────────────────────────────────────────────`);
    for (const p of cmp.per_structure) {
      const mark = p.correct ? "✓" : "✗";
      console.log(`  ${mark}  ${p.structure.padEnd(16)} pred=${String(p.predicted).padStart(4)}   truth=[${p.expected.join(",")}]   ${p.note}`);
    }
    console.log(`  RESULT: ${cmp.correct_count}/4 ${cmp.pass ? "PASS" : "FAIL"}`);

    if (cmp.pass) total_pass++;
    const row = cmp.per_structure.map(p => p.correct ? "✓" : "✗");
    summary.push(`| ${h} | ${row[0]} | ${row[1]} | ${row[2]} | ${row[3]} | ${cmp.correct_count}/4 | ${cmp.pass ? "PASS" : "FAIL"} |`);
  }

  summary.push("");
  summary.push(`## Gate: 2 of 3 hearts fully correct → ${total_pass}/3 pass → ${total_pass >= 2 ? "**PASS**" : "**FAIL**"}`);
  await writeFile(join(POC, "reports", "poc-summary.md"), summary.join("\n") + "\n");

  console.log(`\n${summary.join("\n")}`);
  console.log(`\nWritten to ${join(POC, "reports", "poc-summary.md")}`);
}

main().catch(e => { console.error(e); process.exit(1); });
