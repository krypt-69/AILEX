import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sanitizeSvg } from "../src/sanitize.js";
import { extractCandidates } from "../src/extract.js";

const POC = "/opt/ailex/scripts/poc/heart";
const HEARTS = ["Heart_circulation_diagram", "Heart_numlabels", "Heart_vsd"];

type Quad = "TL" | "TR" | "BL" | "BR" | "CENTER";

interface Info {
  badge: number;
  id: string;
  tag: string;
  cx: number;
  cy: number;
  area: number;
  fill?: string;
}

async function analyzeOne(name: string): Promise<void> {
  const path = join(POC, "source", `${name}.svg`);
  const raw = await readFile(path, "utf-8");
  const san = sanitizeSvg(raw);
  if (!san.ok) { console.error(`SKIP ${name}: ${san.reason}`); return; }
  const ext = extractCandidates(san.sanitized!);
  if (!ext.ok) { console.error(`SKIP ${name}: extract failed`); return; }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of ext.candidates) {
    minX = Math.min(minX, c.bbox[0]);
    minY = Math.min(minY, c.bbox[1]);
    maxX = Math.max(maxX, c.bbox[2]);
    maxY = Math.max(maxY, c.bbox[3]);
  }
  const hcx = (minX + maxX) / 2;
  const hcy = (minY + maxY) / 2;
  const threshold = Math.min(maxX - minX, maxY - minY) * 0.08;

  const byQuad: Record<Quad, Info[]> = { TL: [], TR: [], BL: [], BR: [], CENTER: [] };

  ext.candidates.forEach((c, i) => {
    const cx = (c.bbox[0] + c.bbox[2]) / 2;
    const cy = (c.bbox[1] + c.bbox[3]) / 2;
    const area = (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]);
    const dx = cx - hcx;
    const dy = cy - hcy;
    const dist = Math.sqrt(dx * dx + dy * dy);
    let q: Quad;
    if (dist < threshold) q = "CENTER";
    else if (dy < 0 && dx < 0) q = "TL";
    else if (dy < 0) q = "TR";
    else if (dx < 0) q = "BL";
    else q = "BR";
    byQuad[q].push({ badge: i + 1, id: c.id, tag: c.tag, cx, cy, area, fill: c.fill });
  });

  for (const k of Object.keys(byQuad) as Quad[]) {
    byQuad[k].sort((a, b) => b.area - a.area);
  }

  console.log(`\n═══════════════════════════════════════════════════════════════`);
  console.log(` ${name}   (${ext.candidates.length} candidates, heart ${Math.round(maxX - minX)}×${Math.round(maxY - minY)}px)`);
  console.log(`═══════════════════════════════════════════════════════════════`);
  for (const q of ["TL", "TR", "BL", "BR", "CENTER"] as Quad[]) {
    const top = byQuad[q].slice(0, 4);
    if (top.length === 0) continue;
    console.log(`\n  ${q}:`);
    for (const it of top) {
      console.log(`    Badge ${String(it.badge).padStart(2)}  ${it.tag.padEnd(7)}  area=${String(it.area).padStart(6)}  center=(${Math.round(it.cx)},${Math.round(it.cy)})  fill=${it.fill ?? "—"}`);
    }
  }

  const guess = {
    left_ventricle: byQuad.BR.slice(0, 1).map(x => x.badge),
    right_ventricle: byQuad.BL.slice(0, 1).map(x => x.badge),
    left_atrium: byQuad.TR.slice(0, 1).map(x => x.badge),
    right_atrium: byQuad.TL.slice(0, 1).map(x => x.badge),
  };

  console.log(`\n  MY BEST GUESS (anterior view: TL=right atrium, TR=left atrium, BL=right ventricle, BR=left ventricle):`);
  console.log(`    left_ventricle:  ${JSON.stringify(guess.left_ventricle)}   (BR quadrant)`);
  console.log(`    right_ventricle: ${JSON.stringify(guess.right_ventricle)}   (BL quadrant)`);
  console.log(`    left_atrium:     ${JSON.stringify(guess.left_atrium)}   (TR quadrant)`);
  console.log(`    right_atrium:    ${JSON.stringify(guess.right_atrium)}   (TL quadrant)`);

  const gtPath = join(POC, "ground-truth", `${name}.json`);
  const gt = JSON.parse(await readFile(gtPath, "utf-8"));
  gt.structures.left_ventricle.badge_numbers = guess.left_ventricle;
  gt.structures.right_ventricle.badge_numbers = guess.right_ventricle;
  gt.structures.left_atrium.badge_numbers = guess.left_atrium;
  gt.structures.right_atrium.badge_numbers = guess.right_atrium;
  gt.notes = "AUTO-GUESSED from quadrant position — user must verify against annotated SVG.";
  await writeFile(gtPath, JSON.stringify(gt, null, 2) + "\n");
  console.log(`\n  ✓ Wrote guesses to ${gtPath}`);
}

async function main() {
  console.log("=== POC Analysis — candidate positions ===\n");
  for (const h of HEARTS) await analyzeOne(h);

  console.log(`\n═══════════════════════════════════════════════════════════════`);
  console.log(` YOUR NEXT STEPS`);
  console.log(`═══════════════════════════════════════════════════════════════`);
  console.log(`\n  STEP A. Open each annotated SVG and LOOK AT the badge numbers:`);
  for (const h of HEARTS) console.log(`    xdg-open ${POC}/annotated/${h}-annotated.svg &`);
  console.log(`\n  STEP B. Open each ground-truth JSON in Sublime to correct my guess if wrong:`);
  for (const h of HEARTS) console.log(`    subl ${POC}/ground-truth/${h}.json &`);
  console.log(`\n  STEP C. In Sublime, verify: does the badge number match the chamber in the image?`);
  console.log(`          If YES: leave it. If NO: replace with the correct badge number. Save.`);
  console.log(`\n  STEP D. When done, paste back the JSONs:`);
  console.log(`    cd /opt/ailex && cat scripts/poc/heart/ground-truth/*.json | xclip -selection clipboard && xclip -selection clipboard -o`);
}

main().catch(e => { console.error(e); process.exit(1); });
