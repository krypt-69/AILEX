"use client";

import { useEffect, useRef, useState } from "react";
import type { LessonPackage } from "@ailex/timeline-engine";

interface Meta {
  title: string;
  description: string;
  objectives: string[];
  total_duration_s: number;
}

function findSection(pkg: LessonPackage, t: number): number {
  for (let i = 0; i < pkg.sections.length; i++) {
    const s = pkg.sections[i];
    if (t >= s.start_s && t < s.end_s) return i;
  }
  return pkg.sections.length - 1;
}

function Captions({ pkg, t }: { pkg: LessonPackage; t: number }) {
  const section_idx = findSection(pkg, t);
  const section = pkg.sections[section_idx];
  if (!section) return null;
  const section_words = pkg.words.filter(
    (w) => w.normalized.start >= section.start_s && w.normalized.end <= section.end_s + 0.1,
  );
  if (section_words.length === 0) return null;

  const by_seg = new Map<number, typeof section_words>();
  for (const w of section_words) {
    if (!by_seg.has(w.segment_index)) by_seg.set(w.segment_index, []);
    by_seg.get(w.segment_index)!.push(w);
  }
  const seg_idxs = Array.from(by_seg.keys()).sort((a, b) => a - b);
  let active_seg = seg_idxs[0];
  for (const idx of seg_idxs) {
    const words = by_seg.get(idx)!;
    if (t >= words[0].normalized.start) active_seg = idx;
    if (t < words[words.length - 1].normalized.end) break;
  }
  const active_words = by_seg.get(active_seg) ?? [];

  return (
    <div
      style={{
        position: "absolute", bottom: 0, left: 0, right: 0,
        padding: "32px 32px 20px",
        background: "linear-gradient(transparent, rgba(15,23,42,0.82))",
        textAlign: "center",
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontSize: 26, lineHeight: 1.55, pointerEvents: "none", fontWeight: 500,
      }}
    >
      {active_words.map((w, i) => {
        const is_active = t >= w.normalized.start && t < w.normalized.end;
        const is_past = t >= w.normalized.end;
        return (
          <span key={i} style={{
            display: "inline",
            padding: is_active ? "2px 8px" : "2px 2px",
            marginRight: 4, borderRadius: 6,
            background: is_active ? "rgba(59,130,246,0.95)" : "transparent",
            color: is_active ? "white" : is_past ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.92)",
            fontWeight: is_active ? 700 : 500,
            transition: "background 0.15s, color 0.15s",
          }}>{w.word}</span>
        );
      })}
    </div>
  );
}

export default function Player({ id }: { id: string }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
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
        if (cancelled || !hostRef.current) return;

        setStatus("Initialising renderer…");
        const PIXI = await import("pixi.js");
        const { TimelineEngine } = await import("@ailex/timeline-engine");
        const { AudioPlayer } = await import("@ailex/audio-player");
        const { ContractRenderer, PixiAdapter } = await import("@ailex/renderer");

        const app = new PIXI.Application();
        const host = hostRef.current;
        const rect = host.getBoundingClientRect();
        await app.init({
          background: "#f8fafc",
          width: Math.max(400, Math.floor(rect.width)) || 900,
          height: 600, antialias: true,
        });
        if (cancelled) { app.destroy(true); return; }
        const canvas = app.canvas as HTMLCanvasElement;
        canvas.style.display = "block";
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        host.appendChild(canvas);

        const root = new PIXI.Container();
        app.stage.addChild(root);
        const adapter = new PixiAdapter(app, root);
        adapter.buildScene(p.sections as any);
        const renderer = new ContractRenderer();
        adapter.attach(renderer);

        setStatus("Loading audio…");
        const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
        const player = new AudioPlayer(ctx as any);
        const urls = p.audio.chunks.map((c: any) => c.path);
        await player.load(urls);
        if (cancelled) { player.pause(); return; }

        const engine = new TimelineEngine(p, player as any, renderer);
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
        return () => cancelAnimationFrame(raf);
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

  const sectionIdx = pkg ? findSection(pkg, time) : 0;

  return (
    <div style={{ padding: 24, fontFamily: "system-ui, -apple-system, sans-serif", maxWidth: 1000, margin: "0 auto" }}>
      <div style={{ marginBottom: 16 }}>
        <a href="/" style={{ fontSize: 14, color: "#2563eb" }}>← Home</a>
        {meta && (
          <>
            <h1 style={{ marginTop: 8, marginBottom: 4 }}>{meta.title}</h1>
            <p style={{ color: "#475569", margin: 0 }}>{meta.description}</p>
          </>
        )}
      </div>

      <div style={{ position: "relative", width: "100%", height: 600, borderRadius: 12, overflow: "hidden", boxShadow: "0 4px 24px rgba(0,0,0,0.1)", marginBottom: 16 }}>
        <div ref={hostRef} style={{ width: "100%", height: "100%" }} />
        {pkg && (
          <div style={{ position: "absolute", top: 16, left: 16, padding: "6px 14px", background: "rgba(15,23,42,0.7)", color: "white", borderRadius: 20, fontSize: 13, fontWeight: 600, letterSpacing: 0.5 }}>
            {sectionIdx + 1} / {pkg.sections.length}
          </div>
        )}
        {pkg && <Captions pkg={pkg} t={time} />}
      </div>

      <div style={{ display: "flex", gap: 12, alignItems: "center", marginBottom: 8 }}>
        <button onClick={togglePlay} style={{ padding: "10px 24px", fontSize: 16, borderRadius: 8, border: "1px solid #3b82f6", background: playing ? "#3b82f6" : "white", color: playing ? "white" : "#3b82f6", cursor: "pointer", fontWeight: 600 }}>
          {playing ? "Pause" : "Play"}
        </button>
        <input type="range" min={0} max={duration || 1} step={0.01} value={time} onChange={(e) => handleSeek(Number(e.target.value))} style={{ flex: 1 }} />
        <span style={{ fontVariantNumeric: "tabular-nums", color: "#475569", minWidth: 100 }}>
          {time.toFixed(2)} / {duration.toFixed(2)}s
        </span>
      </div>
      <p style={{ fontSize: 13, color: "#64748b", margin: 0 }}>{status}</p>
    </div>
  );
}
