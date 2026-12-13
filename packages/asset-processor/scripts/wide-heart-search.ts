import { readFile, writeFile, mkdir } from "node:fs/promises";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { sanitizeSvg } from "../src/sanitize.js";
import { extractCandidates } from "../src/extract.js";
import { searchCommonsSvg, resolveDirectUrl, downloadFile } from "../src/commons.js";

const POC = "/opt/ailex/scripts/poc/heart";
const WIDE = join(POC, "wide");

function loadEnv(p: string): void {
  if (!existsSync(p)) return;
  for (const l of readFileSync(p, "utf-8").split("\n")) {
    const m = l.match(/^([A-Z_][A-Z0-9_]*)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  }
}

interface Pick { q: "TL"|"TR"|"BL"|"BR"; badge: number; area: number; d: string; }

function pickBigFour(raw: string): Pick[] | null {
  const san = sanitizeSvg(raw);
  if (!san.ok) return null;
  const ext = extractCandidates(san.sanitized!);
  if (!ext.ok) return null;
  if (ext.candidates.length < 8) return null;

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of ext.candidates) {
    minX = Math.min(minX, c.bbox[0]); minY = Math.min(minY, c.bbox[1]);
    maxX = Math.max(maxX, c.bbox[2]); maxY = Math.max(maxY, c.bbox[3]);
  }
  const hcx = (minX + maxX) / 2, hcy = (minY + maxY) / 2;

  const byQ: Record<string, Pick[]> = { TL: [], TR: [], BL: [], BR: [] };
  ext.candidates.forEach((c, i) => {
    const cx = (c.bbox[0] + c.bbox[2]) / 2;
    const cy = (c.bbox[1] + c.bbox[3]) / 2;
    const area = (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]);
    if (area < 15000) return;  // must be chamber-sized, not tiny detail
    const q = cy < hcy ? (cx < hcx ? "TL" : "TR") : (cx < hcx ? "BL" : "BR");
    byQ[q].push({ q: q as any, badge: i + 1, area, d: c.transformed_d });
  });

  const out: Pick[] = [];
  for (const q of ["TL", "TR", "BL", "BR"] as const) {
    if (!byQ[q].length) return null;
    byQ[q].sort((a, b) => b.area - a.area);
    // Sanity: biggest in quadrant must be reasonably large (≥ 40k) to be a chamber
    if (byQ[q][0].area < 40000) return null;
    out.push(byQ[q][0]);
  }
  return out;
}

function buildColorSvg(clean: string, picks: Pick[]): string {
  // picks order: TL, TR, BL, BR
  const [tl, tr, bl, br] = picks;
  const overlays =
    `<path d="${br.d}" fill="#e11d48" fill-opacity="0.72" stroke="#e11d48" stroke-width="4"/>` +  // red = BR = LV
    `<path d="${bl.d}" fill="#2563eb" fill-opacity="0.72" stroke="#2563eb" stroke-width="4"/>` +  // blue = BL = RV
    `<path d="${tr.d}" fill="#eab308" fill-opacity="0.72" stroke="#eab308" stroke-width="4"/>` +  // yellow = TR = LA
    `<path d="${tl.d}" fill="#16a34a" fill-opacity="0.72" stroke="#16a34a" stroke-width="4"/>`;   // green = TL = RA
  if (!/<\/svg>\s*$/i.test(clean)) throw new Error("no closing svg");
  return clean.replace(/<\/svg>\s*$/i, overlays + "</svg>");
}

async function rasterize(svg: string, png: string): Promise<void> {
  return new Promise((res, rej) => {
    const c = spawn("convert", ["-density", "160", svg, "-resize", "1200x", png], { stdio: "ignore" });
    c.on("close", (code) => code === 0 ? res() : rej(new Error(`convert exit ${code}`)));
  });
}

const PROMPT = `This is an anatomical diagram of the human heart with 4 colored regions: RED, BLUE, YELLOW, GREEN.

Identify which COLOR is which anatomical structure based on position:
- LEFT ventricle: largest pumping chamber, on the VIEWER'S BOTTOM-RIGHT of the heart
- RIGHT ventricle: other large pumping chamber, on the VIEWER'S BOTTOM-LEFT
- LEFT atrium: smaller chamber on the VIEWER'S TOP-RIGHT
- RIGHT atrium: smaller chamber on the VIEWER'S TOP-LEFT

Reply ONLY with JSON, no prose:
{"left_ventricle":"red|blue|yellow|green|null","right_ventricle":"red|blue|yellow|green|null","left_atrium":"red|blue|yellow|green|null","right_atrium":"red|blue|yellow|green|null"}`;

async function askQwen(b64: string, key: string): Promise<any> {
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
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j: any = await r.json();
  let c = j.choices?.[0]?.message?.content ?? "";
  if (c.startsWith("```")) c = c.replace(/^```[a-z]*\s*/, "").replace(/```\s*$/, "");
  return JSON.parse(c.trim());
}

async function main() {
  loadEnv("/opt/ailex/apps/api/.env");
  const KEY = process.env.GROQ_API_KEY;
  if (!KEY) { console.error("GROQ_API_KEY missing"); process.exit(1); }
  await mkdir(join(WIDE, "source"), { recursive: true });
  await mkdir(join(WIDE, "png"), { recursive: true });

  console.log("Searching Commons for more heart diagrams ...");
  const queries = [
    "heart anatomy unlabeled", "heart anatomy no labels", "human heart diagram simple",
    "heart four chambers", "cardiac chambers diagram", "human heart schematic",
    "heart internal anatomy", "heart sections diagram",
  ];
  const seen = new Set<string>();
  const candidates: Array<{ title: string }> = [];
  for (const q of queries) {
    try {
      const r = await searchCommonsSvg(q, 20);
      for (const f of r) {
        if (!seen.has(f.title)) { seen.add(f.title); candidates.push(f); }
      }
    } catch (e: any) {
      console.warn(`  query "${q}" failed: ${e.message}`);
    }
  }
  console.log(`Found ${candidates.length} total SVG candidates`);

  // Download + filter + test each. Stop after 5 confirmed passes or 15 attempts.
  const results: Array<{ title: string; status: string; score?: string; reason?: string }> = [];
  let pass_count = 0;
  let attempt = 0;
  let call_count = 0;

  for (const c of candidates) {
    if (pass_count >= 5 || attempt >= 15) break;
    attempt++;
    const safe = c.title.replace(/^File:/, "").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60);
    if (!safe.toLowerCase().endsWith(".svg")) continue;
    const local = join(WIDE, "source", safe);
    const png = join(WIDE, "png", safe.replace(/\.svg$/, ".png"));
    const svg_out = join(WIDE, "png", safe.replace(/\.svg$/, "-colors.svg"));

    try {
      const url = await resolveDirectUrl(c.title);
      if (!url) { results.push({ title: safe, status: "skip", reason: "no url" }); continue; }
      await downloadFile(url, local);
      const raw = await readFile(local, "utf-8");
      const san = sanitizeSvg(raw);
      if (!san.ok) { results.push({ title: safe, status: "skip", reason: san.reason }); continue; }

      const picks = pickBigFour(raw);
      if (!picks) { results.push({ title: safe, status: "skip", reason: "no clean 4 chambers (need ≥40k area each)" }); continue; }

      const svg = buildColorSvg(san.sanitized!, picks);
      await writeFile(svg_out, svg);
      await rasterize(svg_out, png);

      // Rate limit: 28s between calls, 2338 tokens each
      if (call_count > 0) {
        console.log(`  [wait 28s for rate limit]`);
        await new Promise(r => setTimeout(r, 28_000));
      }
      call_count++;

      console.log(`  testing ${safe} ...`);
      const b64 = (await readFile(png)).toString("base64");
      const ans = await askQwen(b64, KEY);
      const expected: Record<string, string> = {
        left_ventricle: "red", right_ventricle: "blue",
        left_atrium: "yellow", right_atrium: "green",
      };
      const chambers = ["left_ventricle", "right_ventricle", "left_atrium", "right_atrium"] as const;
      let correct = 0;
      for (const ch of chambers) {
        if (String(ans[ch] ?? "").toLowerCase() === expected[ch]) correct++;
      }
      const status = correct === 4 ? "PASS" : "FAIL";
      if (correct === 4) pass_count++;
      results.push({ title: safe, status, score: `${correct}/4` });
      console.log(`    ${status} ${correct}/4`);
    } catch (e: any) {
      results.push({ title: safe, status: "error", reason: e.message.slice(0, 80) });
    }
  }

  console.log(`\n=== SUMMARY: ${pass_count} passes from ${attempt} attempts, ${call_count} vision calls ===`);
  for (const r of results) {
    const line = `  ${r.status.padEnd(7)} ${r.score ?? ""}  ${r.title}${r.reason ? " — " + r.reason : ""}`;
    console.log(line);
  }

  await writeFile(join(WIDE, "summary.txt"),
    `pass_count=${pass_count}\nattempts=${attempt}\nvision_calls=${call_count}\n\n` +
    results.map(r => `${r.status}\t${r.score ?? ""}\t${r.title}\t${r.reason ?? ""}`).join("\n") + "\n"
  );
  console.log(`\nWritten to ${join(WIDE, "summary.txt")}`);
}

main().catch(e => { console.error(e); process.exit(1); });
