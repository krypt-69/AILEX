"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";

interface LessonEntry {
  slug: string;
  title: string;
  description: string;
  objectives: string[];
  total_duration_s: number;
  generated_at: string;
}

interface ProgressEvent {
  type: "start" | "progress" | "complete" | "error";
  mode?: "image" | "text" | "auto";
  stage?: string;
  message?: string;
  cause?: string;
  current?: number;
  total?: number;
  slug?: string;
  title?: string;
  duration_s?: number;
  error?: string;
}

const SUGGESTIONS = [
  "Explain RSA encryption",
  "How does a binary search work",
  "Show how photosynthesis works",
  "Explain how a network packet travels",
  "Teach me about the water cycle",
];

export default function Home() {
  const [lessons, setLessons] = useState<LessonEntry[] | null>(null);
  const [topic, setTopic] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState<ProgressEvent[]>([]);
  const [result, setResult] = useState<{ slug: string; title: string; duration_s: number; mode?: "image" | "text" } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletingSlug, setDeletingSlug] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    fetchLessons();
  }, []);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [progress]);

  async function fetchLessons() {
    try {
      const r = await fetch("/lessons-manifest.json", { cache: "no-store" });
      if (!r.ok) { setLessons([]); return; }
      const d = await r.json();
      setLessons(Array.isArray(d) ? d : []);
    } catch {
      setLessons([]);
    }
  }

  async function generate() {
    const t = topic.trim();
    if (!t || submitting) return;
    setSubmitting(true);
    setError(null);
    setResult(null);
    setProgress([]);

    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: t }),
      });
      if (!res.ok || !res.body) {
        const msg = await res.text().catch(() => `HTTP ${res.status}`);
        throw new Error(msg);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() ?? "";
        for (const part of parts) {
          const line = part.split("\n").find((l) => l.startsWith("data: "));
          if (!line) continue;
          try {
            const ev: ProgressEvent = JSON.parse(line.slice(6));
            if (ev.type === "complete") {
              setResult({ slug: ev.slug!, title: ev.title!, duration_s: ev.duration_s!, mode: ev.mode as any });
              setTopic("");
              fetchLessons();
            } else if (ev.type === "error") {
              setError(ev.message ?? ev.error ?? "unknown error");
            } else {
              setProgress((p) => [...p, ev]);
            }
          } catch { /* ignore malformed */ }
        }
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(slug: string, title: string) {
    if (!confirm(`Delete "${title}"?\n\nThis will remove the lesson files and (if no other lesson uses it) the source image.`)) {
      return;
    }
    setDeletingSlug(slug);
    try {
      const r = await fetch(`/api/lessons/${slug}`, { method: "DELETE" });
      if (!r.ok) {
        const err = await r.json().catch(() => ({ error: `HTTP ${r.status}` }));
        throw new Error(err.error || `HTTP ${r.status}`);
      }
      // Refresh the list
      await fetchLessons();
    } catch (e) {
      alert(`Failed to delete: ${(e as Error).message}`);
    } finally {
      setDeletingSlug(null);
    }
  }

  return (
    <main style={{ padding: 32, maxWidth: 1000, margin: "0 auto", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      <h1 style={{ fontSize: 36, marginBottom: 4, letterSpacing: -0.5 }}>Ailex</h1>
      <p style={{ color: "#475569", marginBottom: 28, fontSize: 16 }}>
        Type a topic. Get a lesson.
      </p>

      {/* Chat form */}
      <div style={{
        padding: 20, background: "white", borderRadius: 12,
        border: "1px solid #e2e8f0", boxShadow: "0 1px 3px rgba(0,0,0,0.04)",
        marginBottom: 20,
      }}>
        <div style={{ display: "flex", gap: 10 }}>
          <input
            type="text"
            placeholder="e.g. explain RSA encryption, how binary search works, photosynthesis…"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") generate(); }}
            disabled={submitting}
            style={{
              flex: 1, padding: "12px 14px", fontSize: 15, borderRadius: 8,
              border: "1px solid #cbd5e1", outline: "none",
              background: submitting ? "#f8fafc" : "white",
            }}
          />
          <button
            onClick={generate}
            disabled={submitting || topic.trim().length < 3}
            style={{
              padding: "12px 22px", fontSize: 15, fontWeight: 600,
              borderRadius: 8, border: "none",
              background: submitting || topic.trim().length < 3 ? "#cbd5e1" : "#3b82f6",
              color: "white",
              cursor: submitting || topic.trim().length < 3 ? "not-allowed" : "pointer",
              minWidth: 120,
            }}
          >
            {submitting ? "Generating…" : "Generate"}
          </button>
        </div>

        {!submitting && !result && !error && (
          <div style={{ marginTop: 12, display: "flex", flexWrap: "wrap", gap: 8 }}>
            {SUGGESTIONS.map((s) => (
              <button key={s} onClick={() => setTopic(s)}
                style={{
                  padding: "6px 12px", fontSize: 12, borderRadius: 14,
                  border: "1px solid #e2e8f0", background: "#f8fafc",
                  color: "#475569", cursor: "pointer",
                }}>
                {s}
              </button>
            ))}
          </div>
        )}

        {(submitting || progress.length > 0) && !result && !error && (
          <div
            ref={logRef}
            style={{
              marginTop: 14, padding: 12, maxHeight: 160, overflowY: "auto",
              background: "#f8fafc", borderRadius: 8,
              fontSize: 12, color: "#475569", fontFamily: "ui-monospace, monospace",
              border: "1px solid #e2e8f0",
            }}
          >
            {progress.map((p, i) => (
              <div key={i} style={{ display: "flex", gap: 8 }}>
                <span style={{ color: "#94a3b8" }}>
                  {p.current !== undefined && p.total !== undefined
                    ? `${p.current}/${p.total}`
                    : "·"}
                </span>
                <span>{p.message ?? p.stage}</span>
              </div>
            ))}
            {submitting && progress.length === 0 && <div style={{ color: "#94a3b8" }}>Starting…</div>}
          </div>
        )}

        {result && (
          <div style={{
            marginTop: 14, padding: 14, background: "#ecfdf5",
            border: "1px solid #a7f3d0", borderRadius: 8,
            display: "flex", alignItems: "center", justifyContent: "space-between",
          }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <span style={{ fontWeight: 700, color: "#065f46" }}>✓ {result.title}</span>
                {result.mode === "image" && (
                  <span style={{
                    fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 10,
                    background: "#d1fae5", color: "#065f46",
                  }}>IMAGE LESSON</span>
                )}
                {result.mode === "text" && (
                  <span style={{
                    fontSize: 11, fontWeight: 700, padding: "2px 8px", borderRadius: 10,
                    background: "#e0e7ff", color: "#3730a3",
                  }}>TEXT ONLY</span>
                )}
              </div>
              <div style={{ fontSize: 13, color: "#047857", marginTop: 2 }}>
                {result.duration_s.toFixed(1)}s · ready to watch
              </div>
            </div>
            <Link href={`/lesson/${result.slug}`} style={{
              padding: "10px 20px", background: "#10b981", color: "white",
              borderRadius: 8, textDecoration: "none", fontWeight: 600, fontSize: 14,
            }}>
              Watch →
            </Link>
          </div>
        )}

        {error && (
          <div style={{
            marginTop: 14, padding: 12, background: "#fee2e2",
            border: "1px solid #fecaca", borderRadius: 8,
            fontSize: 13, color: "#b91c1c",
          }}>
            <strong>Generation failed:</strong> {error}
            {(error || "").toLowerCase().includes("unreachable") && (
              <div style={{ marginTop: 8, fontSize: 12, color: "#7f1d1d" }}>
                The AI service (Groq) could not be reached. This is usually a network
                or DNS blip — try again in a few seconds. If it persists, check that
                this machine can reach <code>api.groq.com</code> (try:{" "}
                <code>curl https://api.groq.com/</code>).
              </div>
            )}
          </div>
        )}
      </div>

      {/* Lessons grid */}
      <h2 style={{ fontSize: 16, color: "#334155", marginTop: 32, marginBottom: 12 }}>
        Your lessons {lessons && lessons.length > 0 ? `(${lessons.length})` : ""}
      </h2>

      {lessons === null && <div style={{ color: "#94a3b8", fontSize: 14 }}>Loading…</div>}

      {lessons !== null && lessons.length === 0 && (
        <div style={{
          padding: 20, background: "white", borderRadius: 12,
          border: "1px solid #e2e8f0", color: "#64748b", fontSize: 14,
        }}>
          No lessons yet. Type a topic above and press Generate.
        </div>
      )}

      {lessons !== null && lessons.length > 0 && (
        <div style={{
          display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))",
          gap: 14,
        }}>
          {lessons.map((l) => (
            <div key={l.slug} style={{ position: "relative" }}>
            <Link href={`/lesson/${l.slug}`}
              style={{
                display: "block", padding: 18, background: "white", borderRadius: 12,
                border: "1px solid #e2e8f0", textDecoration: "none", color: "inherit",
                boxShadow: "0 1px 3px rgba(0,0,0,0.04)",
              }}>
              <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>{l.title}</div>
              <div style={{ fontSize: 13, color: "#64748b", lineHeight: 1.5, marginBottom: 10 }}>
                {l.description}
              </div>
              <div style={{ fontSize: 12, color: "#94a3b8", display: "flex", justifyContent: "space-between" }}>
                <span>{l.total_duration_s.toFixed(1)}s</span>
                <span style={{ color: "#3b82f6", fontWeight: 600 }}>Watch →</span>
              </div>
            </Link>
            <button
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                handleDelete(l.slug, l.title);
              }}
              disabled={deletingSlug === l.slug}
              title={`Delete "${l.title}"`}
              style={{
                position: "absolute",
                top: 10,
                right: 10,
                width: 28,
                height: 28,
                borderRadius: 14,
                border: "none",
                background: deletingSlug === l.slug ? "#cbd5e1" : "#fee2e2",
                color: deletingSlug === l.slug ? "#64748b" : "#b91c1c",
                fontSize: 16,
                fontWeight: 700,
                cursor: deletingSlug === l.slug ? "wait" : "pointer",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                lineHeight: 1,
                padding: 0,
              }}
            >
              {deletingSlug === l.slug ? "…" : "×"}
            </button>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}
