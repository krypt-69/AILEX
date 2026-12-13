import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { sanitizeSvg } from "./sanitize.js";
import { extractCandidates } from "./extract.js";
import { makeContactSheet } from "./annotate.js";
import { searchCommonsSvg, resolveDirectUrl, downloadFile } from "./commons.js";

export interface DiscoveredAsset {
  ok: true;
  topic: string;
  title: string;
  sha1: string;
  sourceUrl: string;
  localSvgPath: string;
  sanitizedSvgPath: string;
  annotatedPngPath: string;
  viewBox: [number, number, number, number];
  candidateCount: number;
  score: number;
}

export interface DiscoverFailure {
  ok: false;
  topic: string;
  reason: string;
  tried: Array<{ title: string; reason: string }>;
}

const CACHE_DIR = "/opt/ailex/scripts/poc/discovery";

// Heuristic quality score for an extracted SVG. Higher is better.
// A good educational diagram:
//  - Has 8..40 candidate regions (too few = no content, too many = cluttered)
//  - Has no <text> (labels baked in make overlay ambiguous)
//  - Has chambers/components whose areas are within a reasonable spread
// Sort by area descending, keep top N. Ensures the badges the vision
// model sees are the LARGEST regions — those are almost always the
// meaningful structures, not decorative strokes.
export function sortAndLimitCandidates<T extends { bbox: [number, number, number, number] }>(
  candidates: T[],
  maxN: number,
): T[] {
  const withArea = candidates.map((c, i) => ({
    c,
    i,
    area: (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]),
  }));
  withArea.sort((a, b) => b.area - a.area || a.i - b.i);  // stable tie-break
  return withArea.slice(0, maxN).map(w => w.c);
}

function scoreExtraction(
  candidateCount: number,
  textCount: number,
  viewBox: [number, number, number, number],
  candidates: Array<{ bbox: [number, number, number, number] }>,
): number {
  let s = 0;
  // Candidate count sweet spot
  if (candidateCount >= 8 && candidateCount <= 40) s += 40;
  else if (candidateCount >= 5 && candidateCount <= 60) s += 20;
  else s -= 30;

  // Text on the diagram = baked-in labels vision can't read reliably.
  // Hard-reject anything with more than 8 text elements — those are
  // labelled diagrams that produce 0-component identification results.
  if (textCount > 8) s -= 200;  // effectively reject
  else if (textCount === 0) s += 30;
  else if (textCount <= 3) s += 5;
  else s += 0;  // 4-8 text elements: neutral

  // Reasonable aspect ratio
  const [_, __, w, h] = viewBox;
  const ar = w / h;
  if (ar >= 0.4 && ar <= 2.5) s += 10;

  // Component size spread: prefer components of varied sizes
  // (a real diagram has big structures and small details)
  if (candidates.length >= 3) {
    const areas = candidates.slice(0, 15).map(c => (c.bbox[2] - c.bbox[0]) * (c.bbox[3] - c.bbox[1]));
    const maxA = Math.max(...areas);
    const minA = Math.min(...areas.filter(a => a > 0));
    if (maxA > 0 && minA > 0) {
      const ratio = maxA / minA;
      // Healthy spread: 5x to 500x
      if (ratio >= 5 && ratio <= 500) s += 20;
      else s -= 10;
    }
  }
  return s;
}

// Turn a topic into multiple Commons queries.
// Wikimedia search is literal, so we try a few phrasings.
// Common English stopwords + adjectives + verbs we don't want as search keywords
const STOPWORDS = new Set([
  "a", "an", "the", "of", "to", "for", "in", "on", "with", "from", "by",
  "and", "or", "but", "not", "is", "are", "was", "were", "be", "been",
  "being", "how", "why", "what", "when", "where", "which", "who", "whose",
  "does", "do", "did", "can", "will", "would", "could", "should", "may",
  "might", "must", "this", "that", "these", "those", "it", "its", "they",
  "them", "their", "he", "she", "his", "her", "we", "us", "our", "you",
  "your", "i", "me", "my",
  "works", "work", "working", "worked",
  "happens", "happen", "happening", "happened",
  "operates", "operate", "operating", "operated",
  "functions", "function", "functioning", "functioned",
  "made", "make", "makes", "making",
  "using", "use", "uses", "used",
  "pump", "pumps", "pumping", "pumped",
  "simple", "basic", "easy", "complex", "small", "large", "big",
  "main", "common", "general", "typical", "standard", "typical",
  "some", "any", "many", "much", "few", "more", "most", "very",
  "explain", "explains", "explaining", "explained",
  "teach", "teaches", "teaching", "taught",
  "show", "shows", "showing", "showed", "shown",
  "tell", "tells", "telling", "told",
  "understand", "understands", "understanding", "understood",
]);

function buildQueries(topic: string): string[] {
  // Strip common prompt prefixes
  let clean = topic.toLowerCase().trim();
  clean = clean.replace(
    /^(teach me about|teach me|explain|show me|tell me about|tell me|help me understand|what is|what are|how does|how do|how is|how)\s+/i,
    "",
  );

  const all = clean.match(/[a-z]+/g) ?? [];
  const keywords = all.filter(w => !STOPWORDS.has(w) && w.length > 2);
  const primary = keywords.length > 0 ? keywords : all;
  if (primary.length === 0) return [topic];

  const queries: string[] = [];

  // 1. Raw cleaned prompt + "diagram"
  queries.push(`${clean} diagram`);

  // 2. First 3 keywords + "diagram"
  queries.push(`${primary.slice(0, 3).join(" ")} diagram`);

  // 3. First 3 keywords
  queries.push(primary.slice(0, 3).join(" "));

  // 4-5. First 2 keywords, with and without "diagram"
  if (primary.length >= 2) {
    queries.push(`${primary.slice(0, 2).join(" ")} diagram`);
    queries.push(primary.slice(0, 2).join(" "));
  }

  // 6-7. First keyword alone, with and without "diagram"
  queries.push(`${primary[0]} diagram`);
  queries.push(primary[0]);

  // Dedupe, preserve order
  return [...new Set(queries)];
}

export async function discoverAsset(
  topic: string,
  options: {
    maxCandidates?: number;
    onLog?: (msg: string) => void;
    /** When provided, use these queries directly instead of buildQueries(topic).
     *  Used by the concept-proposal flow where the AI has already decided
     *  what to search for (e.g. "supply demand diagram" for topic "money"). */
    preQueries?: string[];
  } = {},
): Promise<DiscoveredAsset | DiscoverFailure> {
  const log = options.onLog ?? (() => {});
  const maxCandidates = options.maxCandidates ?? 10;

  await mkdir(CACHE_DIR, { recursive: true });

  const queries = options.preQueries && options.preQueries.length > 0
    ? options.preQueries
    : buildQueries(topic);
  log(`search queries: ${queries.join(" | ")}`);

  const seen = new Set<string>();
  const allFiles: Array<{ title: string }> = [];
  for (const q of queries) {
    try {
      const r = await searchCommonsSvg(q, 20);
      log(`  "${q}": ${r.length} SVG results`);
      for (const f of r) {
        if (!seen.has(f.title)) { seen.add(f.title); allFiles.push(f); }
      }
    } catch (e: any) {
      log(`  "${q}": FAILED — ${e.message}`);
    }
  }
  log(`found ${allFiles.length} unique SVG candidates total`);

  const tried: Array<{ title: string; reason: string }> = [];
  let best: DiscoveredAsset | null = null;
  let attempt = 0;

  for (const f of allFiles) {
    if (attempt >= maxCandidates) break;
    if (best && best.score >= 80) break; // good enough, stop early
    attempt++;

    const safe = f.title.replace(/^File:/, "").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 60);
    if (!safe.toLowerCase().endsWith(".svg")) continue;

    try {
      const directUrl = await resolveDirectUrl(f.title);
      if (!directUrl) { tried.push({ title: safe, reason: "no direct url" }); continue; }

      const localSvg = join(CACHE_DIR, safe);
      if (!existsSync(localSvg)) {
        await downloadFile(directUrl, localSvg);
      }

      const raw = await readFile(localSvg, "utf-8");
      const san = sanitizeSvg(raw);
      if (!san.ok) { tried.push({ title: safe, reason: san.reason ?? "sanitize fail" }); continue; }

      const ext = extractCandidates(san.sanitized!);
      if (!ext.ok) { tried.push({ title: safe, reason: ext.reason ?? "extract fail" }); continue; }

      const score = scoreExtraction(ext.candidates.length, ext.textCount, ext.viewBox, ext.candidates);
      if (score < 20) {
        tried.push({ title: safe, reason: `low score ${score}` });
        continue;
      }
      if (ext.textCount > 8) {
        tried.push({ title: safe, reason: `${ext.textCount} text elements (labelled diagram, vision will fail)` });
        continue;
      }

      // Sort+limit before annotation. Badges go from largest to smallest.
      const MAX_BADGES = 8;
      const picked = sortAndLimitCandidates(ext.candidates, MAX_BADGES);

      // Rasterize annotated contact sheet — badges 1..picked.length
      const svgOut = makeContactSheet(san.sanitized!, picked, ext.viewBox);
      const sanitizedSvgPath = join(CACHE_DIR, safe.replace(/\.svg$/i, "-sanitized.svg"));
      const annotatedPngPath = join(CACHE_DIR, safe.replace(/\.svg$/i, "-annotated.png"));
      await writeFile(sanitizedSvgPath, svgOut);

      // Use convert (ImageMagick) — same as earlier blocks
      const { spawn } = await import("node:child_process");
      await new Promise<void>((resolve, reject) => {
        const c = spawn("convert", ["-density", "120", sanitizedSvgPath, "-resize", "900x", annotatedPngPath], { stdio: "ignore" });
        c.on("close", (code) => code === 0 ? resolve() : reject(new Error(`convert exit ${code}`)));
      });

      const sha1 = createHash("sha1").update(raw).digest("hex");

      const result: DiscoveredAsset = {
        ok: true,
        topic,
        title: safe.replace(/\.svg$/i, ""),
        sha1,
        sourceUrl: directUrl,
        localSvgPath: localSvg,
        sanitizedSvgPath,
        annotatedPngPath,
        viewBox: ext.viewBox,
        candidateCount: picked.length,
        score,
      };

      if (!best || result.score > best.score) best = result;
      log(`  ${safe}: score=${score} candidates=${ext.candidates.length} text=${ext.textCount}`);
    } catch (e: any) {
      tried.push({ title: safe, reason: e.message.slice(0, 60) });
    }
  }

  if (!best) {
    return { ok: false, topic, reason: "no suitable SVG found on Commons", tried };
  }
  return best;
}
