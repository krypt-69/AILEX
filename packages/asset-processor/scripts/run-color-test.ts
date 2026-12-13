import { readFile, writeFile, mkdir } from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { sanitizeSvg } from "../src/sanitize.js";
import { extractCandidates } from "../src/extract.js";

const POC = "/opt/ailex/scripts/poc/heart";
const HEARTS = ["Heart_circulation_diagram", "Heart_numlabels", "Heart_vsd"];

function loadEnv(path: string): void {
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf-8").split("\n")) {
    const m = line.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

interface Colored {
  quadrant: "TL" | "TR" | "BL" | "BR";
  color_name: string;
  hex: string;
  expected_chamber: string;
  badge: number;
  d: string;
}

function pickFourQuadrantBiggest(raw: string): Colored[] | null {
  const san = sanitizeSvg(raw);
  if (!san.ok) return null;
  const ext = extractCandidates(san.sanitized!);
  if (!ext.ok) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of ext.candidates) {
    minX = Math.min(minX, c.bbox[0]); minY = Math.min(minY, c.bbox[1]);
    maxX = Math.max(maxX, c.bbox[2]); maxY = Math.max(maxY, c.bbox[3]);
  }
  const hcx = (minX + maxX) / 2, hcy = (minY + maxY) / 2;

  const byQ: Record<string, { badge: number; area: number; d: string }[]> = { TL: [], TR: [], BL: [], BR: [] };
  ext.candidates.forEach((c, i) => {
    const cx = (c.bbox[0] + c.bbox[2]) / 2;
    const cy = (c.bbox[1] + c.bbox[3]) / 2;
    const area = (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]);
    if (area < 5000) return;
    const q = cy < hcy ? (cx < hcx ? "TL" : "TR") : (cx < hcx ? "BL" : "BR");
    byQ[q].push({ badge: i + 1, area, d: c.transformed_d });
  });

  const spec: Array<{ q: "TL"|"TR"|"BL"|"BR"; name: string; hex: string; chamber: string }> = [
    { q: "BR", name: "red",    hex: "#e11d48", chamber: "left_ventricle" },
    { q: "BL", name: "blue",   hex: "#2563eb", chamber: "right_ventricle" },
    { q: "TR", name: "yellow", hex: "#eab308", chamber: "left_atrium" },
    { q: "TL", name: "green",  hex: "#16a34a", chamber: "right_atrium" },
  ];

  const out: Colored[] = [];
  for (const s of spec) {
    const arr = byQ[s.q];
    if (!arr || arr.length === 0) return null;
    arr.sort((a, b) => b.area - a.area);
    out.push({ quadrant: s.q, color_name: s.name, hex: s.hex, expected_chamber: s.chamber, badge: arr[0].badge, d: arr[0].d });
  }
  return out;
}

function buildColorSvg(cleanSvg: string, colored: Colored[]): string {
  const overlays = colored.map(c =>
    `<path d="${c.d}" fill="${c.hex}" fill-opacity="0.72" stroke="${c.hex}" stroke-width="4"/>`
  ).join("");
  if (!/<\/svg>\s*$/i.test(cleanSvg)) throw new Error("no closing </svg>");
  return cleanSvg.replace(/<\/svg>\s*$/i, overlays + "</svg>");
}

async function rasterize(svgPath: string, pngPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("convert", ["-density", "180", svgPath, "-resize", "1400x", pngPath], { stdio: "ignore" });
    child.on("close", (c) => c === 0 ? resolve() : reject(new Error(`convert exit ${c}`)));
  });
}

const VISION_PROMPT = `This is an anatomical diagram of the human heart with 4 colored regions highlighted: one RED region, one BLUE region, one YELLOW region, one GREEN region.

For each of the 4 anatomical structures below, tell me which COLOR region corresponds to it. Consider anatomical position:
- The LEFT ventricle is the largest pumping chamber, located on the VIEWER'S BOTTOM-RIGHT of the heart.
- The RIGHT ventricle is the other large pumping chamber, on the VIEWER'S BOTTOM-LEFT.
- The LEFT atrium is a smaller chamber on the VIEWER'S TOP-RIGHT.
- The RIGHT atrium is a smaller chamber on the VIEWER'S TOP-LEFT.

Reply with ONLY this JSON, no prose, no markdown:
{
  "left_ventricle": "red" | "blue" | "yellow" | "green" | null,
  "right_ventricle": "red" | "blue" | "yellow" | "green" | null,
  "left_atrium": "red" | "blue" | "yellow" | "green" | null,
  "right_atrium": "red" | "blue" | "yellow" | "green" | null
}`;

async function askQwen(pngBase64: string, apiKey: string): Promise<any> {
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen/qwen3.8-27b",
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
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j: any = await r.json();
  let content = j.choices?.[0]?.message?.content ?? "";
  if (content.startsWith("```")) content = content.replace(/^```[a-zA-Z]*\s*/, "").replace(/```\s*$/, "");
  return JSON.parse(content.trim());
}

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) { console.error("GROQ_API_KEY missing"); process.exit(1); }
  await mkdir(join(POC, "color-test"), { recursive: true });

  const summary: string[] = [];
  summary.push("# POC Color Test — position-based anatomical identification");
  summary.push("");
  summary.push("Each heart: 4 regions tinted 4 distinct colors. Qwen asked which color is which chamber.");
  summary.push("Expected: RED=left_ventricle (BR), BLUE=right_ventricle (BL), YELLOW=left_atrium (TR), GREEN=right_atrium (TL).");
  summary.push("");
  summary.push("| Heart | LV | RV | LA | RA | Score | Pass |");
  summary.push("|---|---|---|---|---|---|---|");
  let pass_count = 0;

  for (let i = 0; i < HEARTS.length; i++) {
    const h = HEARTS[i];
    console.log(`\n═══ ${h} ═══`);
    if (i > 0) {
      console.log(`  waiting 28s (rate limit: 7000 ITPM / 2338 per call)`);
      await new Promise(r => setTimeout(r, 28_000));
    }

    const raw = await readFile(join(POC, "source", `${h}.svg`), "utf-8");
    const san = sanitizeSvg(raw);
    if (!san.ok) { console.error(`  sanitize failed: ${san.reason}`); summary.push(`| ${h} | — | — | — | — | — | SANITIZE FAIL |`); continue; }
    const colored = pickFourQuadrantBiggest(raw);
    if (!colored) { console.error(`  could not identify 4 quadrants`); summary.push(`| ${h} | — | — | — | — | — | NO QUADRANTS |`); continue; }

    console.log(`  picked: BR=${colored[0].badge}(red/LV), BL=${colored[1].badge}(blue/RV), TR=${colored[2].badge}(yellow/LA), TL=${colored[3].badge}(green/RA)`);
    const svgOut = buildColorSvg(san.sanitized!, colored);
    const svgPath = join(POC, "color-test", `${h}-colors.svg`);
    const pngPath = join(POC, "color-test", `${h}-colors.png`);
    await writeFile(svgPath, svgOut);
    await rasterize(svgPath, pngPath);
    console.log(`  wrote ${pngPath}`);

    let answer: any;
    try {
      console.log(`  calling qwen/qwen3.8-27b ...`);
      const base64 = (await readFile(pngPath)).toString("base64");
      answer = await askQwen(base64, KEY);
      console.log(`  qwen says: ${JSON.stringify(answer)}`);
    } catch (e: any) {
      console.error(`  VISION FAILED: ${e.message}`);
      summary.push(`| ${h} | — | — | — | — | — | ${e.message.slice(0, 40)} |`);
      continue;
    }

    // Check: expected color for each chamber, from our spec
    const expected: Record<string, string> = {
      left_ventricle: "red", right_ventricle: "blue",
      left_atrium: "yellow", right_atrium: "green",
    };
    const chambers = ["left_ventricle", "right_ventricle", "left_atrium", "right_atrium"] as const;
    const row: string[] = [];
    let correct = 0;
    console.log(`  ─────────────────────────────────────────────`);
    for (const c of chambers) {
      const qwen_color = String(answer[c] ?? "null").toLowerCase();
      const exp_color = expected[c];
      const ok = qwen_color === exp_color;
      if (ok) correct++;
      row.push(ok ? "✓" : "✗");
      console.log(`  ${ok ? "✓" : "✗"}  ${c.padEnd(16)} qwen=${qwen_color.padEnd(8)} expected=${exp_color}`);
    }
    const pass = correct === 4;
    if (pass) pass_count++;
    console.log(`  RESULT: ${correct}/4 ${pass ? "PASS" : "FAIL"}`);
    summary.push(`| ${h} | ${row[0]} | ${row[1]} | ${row[2]} | ${row[3]} | ${correct}/4 | ${pass ? "PASS" : "FAIL"} |`);

    await writeFile(join(POC, "color-test", `${h}-qwen.json`), JSON.stringify({ expected, qwen_answer: answer, correct, pass }, null, 2) + "\n");
  }

  summary.push("");
  summary.push(`## Gate: ${pass_count}/3 hearts fully correct → ${pass_count >= 2 ? "**PASS**" : "**FAIL**"}`);
  await writeFile(join(POC, "color-test", "summary.md"), summary.join("\n") + "\n");
  console.log(`\n${summary.join("\n")}`);
}

main().catch(e => { console.error(e); process.exit(1); });
