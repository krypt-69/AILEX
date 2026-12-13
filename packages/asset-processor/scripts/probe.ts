import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sanitizeSvg } from "../src/sanitize.js";
import { extractCandidates } from "../src/extract.js";
import { makeContactSheet } from "../src/annotate.js";
import { searchCommonsSvg, resolveDirectUrl, downloadFile, type CommonsFile } from "../src/commons.js";

import { spawn } from "node:child_process";
import dns from "node:dns";
dns.setDefaultResultOrder("ipv4first");  // Node 20 prefers IPv6 for upload.wikimedia.org; force v4

const ROOT = "/opt/ailex/scripts/poc/heart";
const SOURCE = join(ROOT, "source");
const ANNOT = join(ROOT, "annotated");
const MAX_LABELED_TEXT = 3;   // > this many <text> → treat as labelled, reject
const MIN_CANDIDATES = 8;
const MAX_CANDIDATES = 50;

function safeName(t: string): string {
  return t.replace(/^File:/, "").replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
}



async function curlProbe(url: string, ipv4: boolean): Promise<{ ok: boolean; status: number; bytes: number; elapsedMs: number; err?: string }> {
  const args = [
    "-sSL", ...(ipv4 ? ["-4"] : ["-6"]),
    "--max-time", "15",
    "-o", "/dev/null",
    "-w", "%{http_code} %{size_download}",
    "-A", "AilexPOC/0.1 (poc@ailex.local)",
    url,
  ];
  const t0 = Date.now();
  return new Promise(resolve => {
    let stdout = "";
    let stderr = "";
    const child = spawn("curl", args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    const timer = setTimeout(() => { child.kill("SIGKILL"); }, 20_000);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, status: 0, bytes: 0, elapsedMs: Date.now() - t0, err: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const elapsed = Date.now() - t0;
      const parts = stdout.trim().split(/\s+/);
      const status = parseInt(parts[0] ?? "0", 10) || 0;
      const bytes = parseInt(parts[1] ?? "0", 10) || 0;
      const ok = code === 0 && status >= 200 && status < 400;
      resolve({ ok, status, bytes, elapsedMs: elapsed, err: ok ? undefined : (stderr || `exit ${code}`) });
    });
  });
}

async function diagnosticFetch(url: string, label: string): Promise<void> {
  console.log(`  [diag] ${label}`);
  console.log(`         url: ${url}`);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15_000);
  try {
    const res = await fetch(url, {
      redirect: "follow",
      headers: { "User-Agent": "AilexPOC/0.1 (poc@ailex.local)" },
      signal: ctrl.signal,
    });
    console.log(`         status: ${res.status}`);
    console.log(`         final:  ${res.url}`);
    const buf = await res.arrayBuffer();
    console.log(`         bytes:  ${buf.byteLength}`);
  } catch (e: any) {
    console.log(`         FAILED: ${e.message}`);
    const c = e?.cause;
    if (c) {
      console.log(`         cause.code:    ${c.code ?? "?"}`);
      console.log(`         cause.message: ${c.message ?? c}`);
      console.log(`         cause.name:    ${c.name ?? "?"}`);
    }
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  console.log("=== Ailex asset-processor probe ===");
  console.log(`workspace: ${ROOT}\n`);

  console.log("[0] Network diagnostic — testing Wikimedia endpoints ...");
  await diagnosticFetch("https://commons.wikimedia.org/w/api.php?action=query&format=json&meta=siteinfo",
    "commons API (JSON)");
  await diagnosticFetch("https://upload.wikimedia.org/wikipedia/commons/thumb/a/a4/Heart_symbol.svg/100px-Heart_symbol.svg.png",
    "upload.wikimedia.org (static file, Node fetch)");
  console.log("  [diag] curl probes on upload.wikimedia.org ...");
  const curlTestUrl = "https://upload.wikimedia.org/wikipedia/commons/e/e0/Heart_diagram-en.svg";
  const curl4 = await curlProbe(curlTestUrl, true);
  console.log(`         curl -4: ok=${curl4.ok} status=${curl4.status} bytes=${curl4.bytes} ${curl4.elapsedMs}ms${curl4.err ? " err=" + curl4.err : ""}`);
  const curl6 = await curlProbe(curlTestUrl, false);
  console.log(`         curl -6: ok=${curl6.ok} status=${curl6.status} bytes=${curl6.bytes} ${curl6.elapsedMs}ms${curl6.err ? " err=" + curl6.err : ""}`);
  console.log();

  console.log("[1] Searching Commons for heart anatomy SVGs ...");
  const queries = [
    "human heart anatomy",
    "heart anatomy diagram",
    "heart chambers diagram",
    "human heart unlabelled",
    "heart cross section",
    "heart chambers unlabelled",
    "human heart simplified diagram",
  ];
  const allResults: CommonsFile[] = [];
  const seen = new Set<string>();
  for (const q of queries) {
    try {
      const r = await searchCommonsSvg(q, 25);
      for (const f of r) {
        if (!seen.has(f.title)) { seen.add(f.title); allResults.push(f); }
      }
      console.log(`    "${q}": ${r.length} results`);
    } catch (e) {
      console.log(`    "${q}": FAILED (${(e as Error).message})`);
    }
  }
  const results = allResults;
  console.log(`    total: ${results.length} SVG candidates (deduped)\n`);

  const passing: Array<{ file: CommonsFile; local: string; count: number }> = [];
  const rejecting: Array<{ file: CommonsFile; reason: string }> = [];

  console.log("[2] Downloading + filtering top candidates ...\n");

  for (const r of results) {
    if (passing.length >= 3) break;
    const name = safeName(r.title);
    const local = join(SOURCE, name);
    try {
      const directUrl = await resolveDirectUrl(r.title);
      if (!directUrl) {
        rejecting.push({ file: r, reason: "could not resolve direct URL via imageinfo" });
        continue;
      }
      const { bytes } = await downloadFile(directUrl, local);
      const raw = await readFile(local, "utf-8");

      const san = sanitizeSvg(raw);
      if (!san.ok) { rejecting.push({ file: r, reason: san.reason! }); continue; }

      const ext = extractCandidates(san.sanitized!);
      if (!ext.ok) { rejecting.push({ file: r, reason: ext.reason! }); continue; }
      if (ext.candidates.length < MIN_CANDIDATES) {
        rejecting.push({ file: r, reason: `${ext.candidates.length} candidates (< ${MIN_CANDIDATES})` });
        continue;
      }
      if (ext.candidates.length > MAX_CANDIDATES) {
        rejecting.push({ file: r, reason: `${ext.candidates.length} candidates (> ${MAX_CANDIDATES}, too cluttered)` });
        continue;
      }
      if (ext.textCount > MAX_LABELED_TEXT) {
        rejecting.push({ file: r, reason: `${ext.textCount} <text> elements (likely labelled)` });
        continue;
      }

      const svgOut = makeContactSheet(san.sanitized!, ext.candidates, ext.viewBox);
      const annot = join(ANNOT, name.replace(/\.svg$/, "-annotated.svg"));
      await writeFile(annot, svgOut, "utf-8");

      passing.push({ file: r, local, count: ext.candidates.length });

      console.log(`PASS  ${name}`);
      console.log(`      ${(bytes/1024).toFixed(1)} KB, viewBox=[${ext.viewBox.join(",")}], ${ext.candidates.length} candidates, ${ext.textCount} text`);
      console.log(`      sheet: ${annot}\n`);
    } catch (e) {
      rejecting.push({ file: r, reason: (e as Error).message });
    }
  }

  console.log("[3] Rejected candidates:");
  for (const r of rejecting.slice(0, 15)) {
    console.log(`  ${safeName(r.file.title)}: ${r.reason}`);
  }
  console.log();

  if (passing.length < 3) {
    console.log(`WARNING: only ${passing.length}/3 images passed filters.`);
    console.log("Options: increase limit, loosen filters, or pick a different search query.\n");
  }

  console.log("=== NEXT STEP ===");
  console.log("Open the three annotated contact sheets in a browser:");
  for (const p of passing) {
    console.log(`  ${p.local.replace(".svg", "-annotated.svg").replace("/source/", "/annotated/")}`);
  }
  console.log();
  console.log("For each sheet, note the numbered badges that correspond to:");
  console.log("  left_ventricle, right_ventricle, left_atrium, right_atrium");
  console.log("Then write those into:");
  console.log("  scripts/poc/heart/ground-truth/<name>.json");
  console.log("Template structure:");
  console.log(`  {
    "asset_id": "<sha1 of file>",
    "verified_by": "human",
    "structures": {
      "left_ventricle":  { "svg_ids_or_badge_numbers": [14] },
      "right_ventricle": { "svg_ids_or_badge_numbers": [12] },
      "left_atrium":     { "svg_ids_or_badge_numbers": [22] },
      "right_atrium":    { "svg_ids_or_badge_numbers": [20] }
    }
  }`);
}

main().catch(e => { console.error("PROBE FAILED:", e.message); console.error(e.stack); process.exit(1); });
