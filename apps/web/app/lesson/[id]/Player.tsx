"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import type { LessonPackage } from "@ailex/timeline-engine";

interface Meta {
  title: string;
  description: string;
  objectives: string[];
  total_duration_s: number;
}

import ImageOverlay from "./ImageOverlay";

function findSectionForTime(pkg: LessonPackage, t: number): number {
  for (let i = 0; i < pkg.sections.length; i++) {
    const s = pkg.sections[i];
    if (t >= s.start_s && t < s.end_s) return i;
  }
  return pkg.sections.length - 1;
}

function SectionText({ pkg, meta, t }: { pkg: LessonPackage; meta: Meta | null; t: number }) {
  // Show the ENTIRE lesson document. All words, all sections, all paragraphs.
  // Karaoke highlight moves through the whole text as audio plays.
  const all_words = pkg.words;
  if (all_words.length === 0) return null;

  const sectionOf = (start_s: number): number => {
    for (let i = 0; i < pkg.sections.length; i++) {
      const s = pkg.sections[i];
      if (start_s >= s.start_s && start_s < s.end_s) return i;
    }
    return pkg.sections.length - 1;
  };

  interface Para { section: number; seg: number; words: typeof all_words; }
  const paragraphs: Para[] = [];
  const index = new Map<string, number>();
  for (const w of all_words) {
    const sec = sectionOf(w.normalized.start);
    const key = `${sec}|${w.segment_index}`;
    let idx = index.get(key);
    if (idx === undefined) {
      idx = paragraphs.length;
      index.set(key, idx);
      paragraphs.push({ section: sec, seg: w.segment_index, words: [] });
    }
    paragraphs[idx].words.push(w);
  }

  let activeParaIdx = 0;
  for (let i = 0; i < paragraphs.length; i++) {
    const first = paragraphs[i].words[0];
    const last = paragraphs[i].words[paragraphs[i].words.length - 1];
    if (t >= first.normalized.start) activeParaIdx = i;
    if (t < last.normalized.end) break;
  }

  const containerRef = (el: HTMLDivElement | null) => {
    if (!el) return;
    const active = el.querySelector<HTMLElement>("[data-active='true']");
    if (!active) return;
    const elRect = el.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const targetY = activeRect.top - elRect.top - elRect.height / 2 + activeRect.height / 2;
    el.scrollTo({ top: el.scrollTop + targetY, behavior: "smooth" });
  };

  return (
    <div
      ref={containerRef}
      style={{
        width: "100%",
        height: "100%",
        overflowY: "auto",
        padding: "48px 24px 120px 24px",
        fontFamily:
          '"Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, system-ui, sans-serif',
        letterSpacing: -0.005,
        scrollBehavior: "smooth",
      }}
    >
      <div style={{ maxWidth: 900, margin: 0 }}>
        {meta?.title && (
          <h1 style={{
            fontSize: "clamp(30px, 3.6vw, 48px)",
            fontWeight: 800,
            textAlign: "center",
            margin: "0 0 16px 0",
            color: "#0f172a",
            letterSpacing: -0.02,
            lineHeight: 1.15,
          }}>{meta.title}</h1>
        )}
        {meta?.description && (
          <p style={{
            fontSize: "clamp(15px, 1.4vw, 19px)",
            fontWeight: 400,
            textAlign: "center",
            margin: "0 0 56px 0",
            color: "#64748b",
            lineHeight: 1.6,
          }}>{meta.description}</p>
        )}

        <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {paragraphs.map((para, pIdx) => {
            const prevSection = pIdx > 0 ? paragraphs[pIdx - 1].section : para.section;
            const isNewSection = pIdx > 0 && para.section !== prevSection;
            const isActivePara = pIdx === activeParaIdx;
            return (
              <li key={pIdx} style={{
                display: "flex",
                gap: 22,
                marginTop: isNewSection && pIdx > 0 ? "2.2em" : "1.4em",
                opacity: isActivePara ? 1 : 0.7,
                transition: "opacity 0.3s",
              }}>
                <span style={{
                  flexShrink: 0,
                  width: 40,
                  height: 40,
                  borderRadius: 20,
                  background: isActivePara ? "#2563eb" : "#e2e8f0",
                  color: isActivePara ? "#ffffff" : "#64748b",
                  fontSize: 17,
                  fontWeight: 700,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  marginTop: 6,
                  transition: "background 0.25s, color 0.25s",
                }}>{pIdx + 1}</span>
                <p style={{
                  flex: 1,
                  margin: 0,
                  fontSize: "clamp(18px, 1.9vw, 26px)",
                  lineHeight: 1.65,
                  fontWeight: 500,
                  color: "#0f172a",
                }}>
                  {para.words.map((w, i) => {
                    const is_active = t >= w.normalized.start && t < w.normalized.end;
                    const is_past = t >= w.normalized.end;
                    return (
                      <Fragment key={i}>
                        <span
                          data-active={is_active ? "true" : undefined}
                          style={{
                            color: is_active ? "#2563eb" : (is_past ? "#334155" : "#0f172a"),
                            fontWeight: is_active ? 800 : 500,
                            transition: "color 0.15s",
                          }}
                        >{w.word}</span>
                        {i < para.words.length - 1 ? " " : ""}
                      </Fragment>
                    );
                  })}
                </p>
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}

export default function Player({ id }: { id: string }) {
  const [pkg, setPkg] = useState<LessonPackage | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [status, setStatus] = useState<string>("Loading…");
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const engineRef = useRef<any>(null);
  const playerRef = useRef<any>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setStatus("Loading package…");
        const [p, m] = await Promise.all([
          fetch(`/${id}/lesson-package.json`).then(r => {
            if (!r.ok) throw new Error(`lesson package not found at /${id}/lesson-package.json`);
            return r.json();
          }),
          fetch(`/${id}/meta.json`).then(r => r.ok ? r.json() : null),
        ]);
        setPkg(p); setMeta(m);
        if (cancelled) return;

        setStatus("Loading audio…");
        const { TimelineEngine } = await import("@ailex/timeline-engine");
        const { AudioPlayer } = await import("@ailex/audio-player");

        const NoopRenderer = {
          resetTo(_: any) {},
          applyState(_: any) {},
          fireInstant(_: any, __: boolean) {},
          startAnimation(_: any) {},
          applyInterpolatedState(_: any, __: number) {},
          applyFinalState(_: any) {},
          setAudioClock(_: number) {},
        };

        const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
        const player = new AudioPlayer(ctx as any);
        const urls = p.audio.chunks.map((c: any) => c.path);
        await player.load(urls);
        if (cancelled) { player.pause(); return; }

        const engine = new TimelineEngine(p, player as any, NoopRenderer as any);
        engine.seekTo(0);
        playerRef.current = player;
        engineRef.current = engine;
        setDuration(p.total_duration_s);
        setStatus("Ready");

        let raf = 0;
        const loop = () => {
          if (cancelled) return;
          try {
            engine.tick();
            setTime(player.current_time());
          } catch (e) { setError((e as Error).message); return; }
          raf = requestAnimationFrame(loop);
        };
        raf = requestAnimationFrame(loop);

        return () => { cancelAnimationFrame(raf); };
      } catch (e) {
        setError((e as Error).message);
        setStatus("Error");
      }
    })();
    return () => { cancelled = true; };
  }, [id]);

  const togglePlay = async () => {
    const player = playerRef.current;
    if (!player) return;
    if (playing) { player.pause(); setPlaying(false); }
    else { await player.play(); setPlaying(true); }
  };

  const handleSeek = (t: number) => {
    if (!engineRef.current) return;
    engineRef.current.seekTo(t);
    setTime(t);
  };

  if (error) {
    return (
      <div style={{ padding: 24, fontFamily: "system-ui", color: "#b91c1c" }}>
        <h2>Error loading /{id}</h2>
        <pre style={{ background: "#fee2e2", padding: 12, borderRadius: 8 }}>{error}</pre>
      </div>
    );
  }

  return (
    <div style={{
      height: "100vh", display: "flex", flexDirection: "column",
      fontFamily: "system-ui, -apple-system, sans-serif",
      background: "#ffffff", overflow: "hidden",
    }}>
      <header style={{
        height: 64, flexShrink: 0,
        padding: "0 32px", display: "flex", alignItems: "center",
        borderBottom: "1px solid #e2e8f0", background: "#f8fafc",
      }}>
        <a href="/" style={{
          fontSize: 13, color: "#64748b", textDecoration: "none",
          marginRight: 20, fontWeight: 500,
        }}>← All lessons</a>
        <h1 style={{
          margin: 0, fontSize: 16, fontWeight: 600, color: "#334155",
          whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
          flex: 1,
        }}>{meta?.title ?? "Lesson"}</h1>
      </header>

      {pkg && (() => {
        const secIdx = findSectionForTime(pkg, time);
        const currentSection = pkg.sections[secIdx];
        const hasImage =
          currentSection?.scene?.kind === "image_overlay";
        if (!hasImage) {
          return (
            <div style={{ flex: 1, minHeight: 0, overflow: "hidden" }}>
              <SectionText pkg={pkg} meta={meta} t={time} />
            </div>
          );
        }
        return (
          <div style={{ flex: 1, minHeight: 0, display: "flex" }}>
            <div style={{
              flex: "1 1 50%", minWidth: 0, overflow: "hidden",
              borderRight: "1px solid #e2e8f0",
            }}>
              <SectionText pkg={pkg} meta={meta} t={time} />
            </div>
            <div style={{
              flex: "1 1 50%", minWidth: 0,
              display: "flex", alignItems: "center", justifyContent: "center",
              padding: 16, background: "#fafafa",
              overflow: "hidden",
            }}>
              <ImageOverlay pkg={pkg} section={currentSection} t={time} />
            </div>
          </div>
        );
      })()}

      <div style={{
        flexShrink: 0, padding: "12px 32px",
        borderTop: "1px solid #e2e8f0", background: "#ffffff",
        display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap",
      }}>
        <button
          onClick={togglePlay}
          style={{
            padding: "8px 20px", fontSize: 15, borderRadius: 8, border: "none",
            background: playing ? "#2563eb" : "#0f172a",
            color: "white", cursor: "pointer", fontWeight: 600, minWidth: 84,
          }}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <input
          type="range" min={0} max={duration || 1} step={0.01}
          value={time} onChange={(e) => handleSeek(Number(e.target.value))}
          style={{ flex: 1, minWidth: 200 }}
        />
        <span style={{
          fontVariantNumeric: "tabular-nums", color: "#64748b",
          fontSize: 13, minWidth: 90, textAlign: "right",
        }}>
          {time.toFixed(1)} / {duration.toFixed(1)}s
        </span>
        <span style={{ fontSize: 11, color: "#94a3b8", marginLeft: 8 }}>{status}</span>
      </div>
    </div>
  );
}
