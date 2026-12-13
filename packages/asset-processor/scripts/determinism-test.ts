import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { sanitizeSvg } from "../src/sanitize.js";
import { extractCandidates } from "../src/extract.js";

const POC = "/opt/ailex/scripts/poc/heart";
const HEARTS = ["Heart_circulation_diagram", "Diagram_of_the_human_heart_multilingual_2_"];

async function runOnce(label: string) {
  console.log(`\n═══ ${label} ═══\n`);
  for (const h of HEARTS) {
    const raw = await readFile(join(POC, "source", `${h}.svg`), "utf-8").catch(() => null);
    if (!raw) {
      // try wide source dir
      const raw2 = await readFile(join(POC, "wide", "source", `${h}.svg`), "utf-8").catch(() => null);
      if (!raw2) { console.log(`  ${h}: NOT FOUND, skipping`); continue; }
      await analyze(h, raw2);
      continue;
    }
    await analyze(h, raw);
  }
}

async function analyze(h: string, raw: string) {
  const san = sanitizeSvg(raw);
  if (!san.ok) { console.log(`  ${h}: sanitize failed — ${san.reason}`); return; }
  const ext = extractCandidates(san.sanitized!);
  if (!ext.ok) { console.log(`  ${h}: extract failed`); return; }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of ext.candidates) {
    minX = Math.min(minX, c.bbox[0]); minY = Math.min(minY, c.bbox[1]);
    maxX = Math.max(maxX, c.bbox[2]); maxY = Math.max(maxY, c.bbox[3]);
  }
  const hcx = (minX + maxX) / 2, hcy = (minY + maxY) / 2;

  const byQ: Record<string, { badge: number; area: number; cx: number; cy: number }[]> = { TL: [], TR: [], BL: [], BR: [] };
  ext.candidates.forEach((c, i) => {
    const cx = (c.bbox[0] + c.bbox[2]) / 2;
    const cy = (c.bbox[1] + c.bbox[3]) / 2;
    const area = (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]);
    if (area < 15000) return;
    const q = cy < hcy ? (cx < hcx ? "TL" : "TR") : (cx < hcx ? "BL" : "BR");
    byQ[q].push({ badge: i + 1, area, cx: Math.round(cx), cy: Math.round(cy) });
  });

  const picks: string[] = [];
  for (const q of ["TL", "TR", "BL", "BR"]) {
    const arr = byQ[q].sort((a, b) => b.area - a.area);
    if (arr.length === 0) { picks.push(`${q}=—`); continue; }
    picks.push(`${q}=${arr[0].badge}(area=${Math.round(arr[0].area)})`);
    if (arr.length >= 2 && arr[0].area === arr[1].area) {
      console.log(`  ⚠ ${h} ${q} has TIE at ${arr[0].area}: badges ${arr.map(x => x.badge).join(",")}`);
    }
  }

  const sig = picks.join(" ");
  const cand_sig = ext.candidates.map(c => `${c.id}:${Math.round(c.bbox[0])},${Math.round(c.bbox[1])},${Math.round(c.bbox[2])},${Math.round(c.bbox[3])}`).join("|");
  const cand_hash = createHash("sha1").update(cand_sig).digest("hex").slice(0, 12);

  console.log(`  ${h}`);
  console.log(`    candidates: ${ext.candidates.length}`);
  console.log(`    picks:      ${sig}`);
  console.log(`    order_hash: ${cand_hash}   (should be identical across runs)`);
}

async function main() {
  console.log("=== Determinism test: 3 runs, same images, compare outputs ===\n");
  console.log("Hypothesis: extraction order or filter sorting is non-deterministic.");
  console.log("If order_hash differs between runs → extraction is the bug.");
  console.log("If order_hash is same but picks differ → area ties or floating point issue.");
  console.log("If both are same → pipeline is deterministic and something else (network?) explains the run-to-run variation.");
  for (let run = 1; run <= 3; run++) {
    await runOnce(`RUN ${run}/3`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
