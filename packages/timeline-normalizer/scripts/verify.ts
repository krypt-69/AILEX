/** Run normalizer against the 4 saved fixtures. Asserts invariants + spot-checks. */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { normalize, RawWord, Segment } from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const reportsDir = join(here, "..", "..", "..", "apps", "api", "reports");

function findLatestReport(): string {
  const dirs = readdirSync(reportsDir)
    .filter(d => d.startsWith("rule-b-validation-"))
    .map(d => ({ d, m: statSync(join(reportsDir, d)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  if (dirs.length === 0) throw new Error("no rule-b-validation-* report dir");
  return join(reportsDir, dirs[0].d, "report.json");
}

interface Spot { start: number; end: number; rules: string[]; }
const SPOT: Record<string, Record<string, Spot>> = {
  reference: {
    "circle.": { start: 1.24, end: 2.84, rules: ["B"] },
    "Then,":   { start: 2.84, end: 3.54, rules: ["D"] },
    "radius.": { start: 6.62, end: 7.60, rules: ["B"] },
  },
  multi_sentence: {
    "circle.":   { start: 1.56, end: 1.88, rules: ["B"] },
    "triangle.": { start: 4.28, end: 4.74, rules: ["B"] },
  },
  commas_only: {},
  technical: {
    "r.":       { start: 1.86, end: 2.74, rules: [] },
    "squared.": { start: 5.62, end: 7.04, rules: ["B"] },
  },
};

const TOL = 0.02;
const reportPath = findLatestReport();
console.log(`report: ${reportPath}\n`);
const data = JSON.parse(readFileSync(reportPath, "utf-8"));
let failures = 0;

for (const c of data.cases) {
  if ("error" in c) continue;
  const words: RawWord[] = c.words.map((w: any) => ({ word: w.word, start: w.start, end: w.end }));
  const segments: Segment[] = c.segments.map((s: any) => ({ text: s.text, start: s.start, end: s.end }));
  const result = normalize(words, segments, c.script);

  console.log(`=== [${c.id}] ===`);
  let caseFail = 0;

  // Spot checks
  const spot = SPOT[c.id] ?? {};
  for (const [wordText, expected] of Object.entries(spot)) {
    const candidates = result.words.filter(w => w.word === wordText);
    if (candidates.length === 0) {
      console.log(`  FAIL spot: '${wordText}' not found`);
      caseFail++; continue;
    }
    const hit = candidates[0];
    const dStart = Math.abs(hit.normalized.start - expected.start);
    const dEnd = Math.abs(hit.normalized.end - expected.end);
    const rulesOk = JSON.stringify(hit.rules_applied) === JSON.stringify(expected.rules);
    if (dStart > TOL || dEnd > TOL || !rulesOk) {
      console.log(`  FAIL spot '${wordText}': expected ${JSON.stringify(expected)} got ${JSON.stringify({
        start: hit.normalized.start, end: hit.normalized.end, rules: hit.rules_applied,
      })}`);
      caseFail++;
    } else {
      console.log(`  ✓ spot '${wordText}'  start=${hit.normalized.start.toFixed(2)} end=${hit.normalized.end.toFixed(2)} rules=${JSON.stringify(hit.rules_applied)}`);
    }
  }

  // Invariant: no overlaps
  for (let i = 0; i < result.words.length - 1; i++) {
    const w = result.words[i], nw = result.words[i + 1];
    if (w.normalized.end > nw.normalized.start + TOL) {
      console.log(`  FAIL overlap: '${w.word}' end=${w.normalized.end.toFixed(2)} > '${nw.word}' start=${nw.normalized.start.toFixed(2)}`);
      caseFail++;
    }
  }

  // Invariant: normalized within raw bounds, start <= end
  for (const w of result.words) {
    if (w.normalized.start < w.raw.start - TOL || w.normalized.end > w.raw.end + TOL) {
      console.log(`  FAIL bounds: '${w.word}' norm=[${w.normalized.start}, ${w.normalized.end}] outside raw=[${w.raw.start}, ${w.raw.end}]`);
      caseFail++;
    }
    if (w.normalized.start > w.normalized.end + TOL) {
      console.log(`  FAIL order: '${w.word}' start > end`);
      caseFail++;
    }
  }

  if (caseFail === 0) console.log(`  PASS (${result.words.length} words)`);
  else { console.log(`  ${caseFail} failure(s)`); failures += caseFail; }
  console.log();
}

if (failures > 0) { console.error(`TOTAL: ${failures} failure(s)`); process.exit(1); }
console.log("ALL PASS");
