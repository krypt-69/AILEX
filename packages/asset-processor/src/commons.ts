import { writeFile, readFile, stat, unlink } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

export interface CommonsFile {
  title: string;
  url: string;
  description_url: string;
}

const API = "https://commons.wikimedia.org/w/api.php";
const UA = "AilexPOC/0.1 (research; contact: poc@ailex.local)";

// ─────────────────────────────────────────────────────────────
// curl fallback for JSON endpoints
//
// Node 20's undici fetch does NOT respect dns.setDefaultResultOrder
// and times out on Wikimedia's IPv6-first DNS even when IPv4 works
// fine. curl -4 bypasses undici entirely and reliably prefers IPv4.
// ─────────────────────────────────────────────────────────────
async function curlGetJson(url: string, timeoutSec = 25): Promise<any> {
  return new Promise((resolve, reject) => {
    const args = [
      "-fsSL",
      "-4",
      "--max-time", String(timeoutSec),
      "-A", UA,
      url,
    ];
    let stdout = "";
    let stderr = "";
    const child = spawn("curl", args, { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`curl timeout after ${timeoutSec + 5}s`));
    }, (timeoutSec + 5) * 1000);
    child.on("error", (e) => {
      clearTimeout(killTimer);
      reject(new Error(`curl spawn failed: ${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(killTimer);
      if (code !== 0) {
        reject(new Error(`curl exit ${code}: ${stderr.slice(0, 200)}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout));
      } catch (e: any) {
        reject(new Error(`curl returned non-JSON: ${stdout.slice(0, 200)}`));
      }
    });
  });
}

// ─────────────────────────────────────────────────────────────
// Simple in-memory cache for search results
// Key: full URL. TTL: 30 minutes.
// ─────────────────────────────────────────────────────────────
interface CacheEntry { value: any; ts: number }
const SEARCH_CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30 * 60 * 1000;

function cacheGet(key: string): any | null {
  const e = SEARCH_CACHE.get(key);
  if (!e) return null;
  if (Date.now() - e.ts > CACHE_TTL_MS) { SEARCH_CACHE.delete(key); return null; }
  return e.value;
}
function cacheSet(key: string, value: any): void {
  SEARCH_CACHE.set(key, { value, ts: Date.now() });
}

// ─────────────────────────────────────────────────────────────
// fetchJson: try Node fetch first (fast when it works),
// fall back to curl on any failure.
// ─────────────────────────────────────────────────────────────
async function fetchJson(url: string): Promise<any> {
  const cached = cacheGet(url);
  if (cached !== null) return cached;

  let nodeErr: string | null = null;
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const j = await res.json();
      cacheSet(url, j);
      return j;
    }
    nodeErr = `HTTP ${res.status}`;
  } catch (e: any) {
    const c = e?.cause;
    nodeErr = c ? `${c.code ?? c.name ?? "?"}: ${c.message ?? c}` : e.message;
  }

  // Fallback: curl -4
  try {
    const j = await curlGetJson(url);
    cacheSet(url, j);
    return j;
  } catch (e: any) {
    throw new Error(`fetchJson failed. node: ${nodeErr}. curl: ${e.message}`);
  }
}


export async function searchCommonsSvg(query: string, limit = 40): Promise<CommonsFile[]> {
  const params = new URLSearchParams({
    action: "query",
    list: "search",
    srsearch: query,
    srnamespace: "6",
    srlimit: String(limit),
    format: "json",
    origin: "*",
  });
  const url = `${API}?${params}`;
  const j = await fetchJson(url);
  const titles: string[] = (j.query?.search ?? []).map((s: any) => s.title);
  return titles
    .filter((t: string) => t.toLowerCase().endsWith(".svg"))
    .map((title: string) => ({
      title,
      url: "",
      description_url: `https://commons.wikimedia.org/wiki/${encodeURIComponent(title)}`,
    }));
}

export async function resolveDirectUrl(title: string): Promise<string | null> {
  const cleanTitle = title.startsWith("File:") ? title : `File:${title}`;
  const bareTitle = cleanTitle.replace(/^File:/, "");

  const params = new URLSearchParams({
    action: "query",
    titles: cleanTitle,
    prop: "imageinfo",
    iiprop: "url",
    format: "json",
    origin: "*",
  });
  const url = `${API}?${params}`;

  try {
    const j = await fetchJson(url);
    const pages = j.query?.pages ?? {};
    for (const pid of Object.keys(pages)) {
      const directUrl = pages[pid].imageinfo?.[0]?.url;
      if (directUrl) return directUrl;
    }
  } catch (e: any) {
    console.warn(`    resolveDirectUrl failed for ${cleanTitle}: ${e.message}`);
  }

  // Fallback: Special:FilePath (redirects to upload.wikimedia.org;
  // downloadFile() will use curl to fetch it)
  const specialUrl = `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(bareTitle)}`;
  return specialUrl;
}

async function curlDownload(url: string, outPath: string, ipv4: boolean): Promise<{ bytes: number }> {
  const tmp = join(tmpdir(), `ailex-dl-${randomBytes(6).toString("hex")}`);
  return new Promise((resolve, reject) => {
    const args = [
      "-fsSL",
      ipv4 ? "-4" : "-6",
      "--max-time", "45",
      "-A", UA,
      "-o", tmp,
      url,
    ];
    const child = spawn("curl", args, { stdio: "ignore" });
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`curl ${ipv4 ? "-4" : "-6"} timed out after 35s`));
    }, 35_000);

    child.on("error", (e) => {
      clearTimeout(killTimer);
      reject(new Error(`curl spawn failed: ${e.message}`));
    });
    child.on("close", async (code) => {
      clearTimeout(killTimer);
      if (code !== 0) {
        unlink(tmp).catch(() => {});
        reject(new Error(`curl ${ipv4 ? "-4" : "-6"} exited ${code}`));
        return;
      }
      try {
        const st = await stat(tmp);
        if (st.size === 0) throw new Error("curl produced empty file");
        if (st.size > 5 * 1024 * 1024) throw new Error(`too large (${st.size} bytes)`);
        await writeFile(outPath, await readFile(tmp));
        await unlink(tmp);
        resolve({ bytes: st.size });
      } catch (e) {
        unlink(tmp).catch(() => {});
        reject(e as Error);
      }
    });
  });
}

export async function downloadFile(url: string, outPath: string): Promise<{ bytes: number }> {
  let fetchErr = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20_000);
    try {
      const res = await fetch(url, {
        redirect: "follow",
        headers: { "User-Agent": UA },
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > 5 * 1024 * 1024) throw new Error(`too large (${buf.length} bytes)`);
      await writeFile(outPath, buf);
      return { bytes: buf.length };
    } catch (e: any) {
      const c = e?.cause;
      fetchErr = c
        ? `${c.code ?? c.name ?? "?"}: ${c.message ?? c}`
        : e.message;
      if (attempt < 2) await new Promise(r => setTimeout(r, 1000));
    } finally {
      clearTimeout(timer);
    }
  }

  const curlErrors: string[] = [];
  try {
    const r = await curlDownload(url, outPath, true);
    return r;
  } catch (e) {
    curlErrors.push(`curl -4: ${(e as Error).message}`);
  }
  try {
    const r = await curlDownload(url, outPath, false);
    return r;
  } catch (e) {
    curlErrors.push(`curl -6: ${(e as Error).message}`);
  }

  throw new Error(
    `download failed. node-fetch: ${fetchErr}. ${curlErrors.join(" | ")}. url: ${url}`
  );
}
