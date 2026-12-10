"use client";

import { useEffect, useRef, useState } from "react";
import { Application } from "pixi.js";
import { NvlRenderer } from "@ailex/renderer";
import { Scene, validateScene } from "@ailex/nvl-schema";
import example from "@ailex/nvl-schema/src/scene.example.json";

export default function TrianglePlayer() {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<NvlRenderer | null>(null);
  const [t, setT] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const app = new Application();
    const renderer = new NvlRenderer(app);

    (async () => {
      await app.init();
      if (cancelled) return;
      if (hostRef.current) hostRef.current.appendChild(app.canvas);
      rendererRef.current = renderer;
      const scene = example as unknown as Scene;
      const errors = validateScene(scene);
      if (errors.length) console.warn("Scene errors:", errors);
      renderer.seekTo(scene, 0);
    })();

    return () => {
      cancelled = true;
      renderer.destroy();
      rendererRef.current = null;
    };
  }, []);

  useEffect(() => {
    const r = rendererRef.current;
    if (!r) return;
    r.seekTo(example as unknown as Scene, t);
  }, [t]);

  return (
    <div>
      <div
        ref={hostRef}
        style={{
          width: "100%",
          height: 520,
          background: "white",
          borderRadius: 12,
          boxShadow: "0 1px 3px rgba(0,0,0,0.06)",
          overflow: "hidden",
        }}
      />
      <div style={{ marginTop: 16, display: "flex", gap: 12, alignItems: "center" }}>
        <input
          type="range"
          min={0}
          max={3}
          step={0.05}
          value={t}
          onChange={(e) => setT(Number(e.target.value))}
          style={{ flex: 1 }}
        />
        <span style={{ fontVariantNumeric: "tabular-nums", color: "#475569" }}>
          t = {t.toFixed(2)}s
        </span>
      </div>
    </div>
  );
}
