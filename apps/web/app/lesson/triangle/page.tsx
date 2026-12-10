"use client";

import { useEffect, useState, type ComponentType } from "react";

export default function TrianglePage() {
  const [Player, setPlayer] = useState<ComponentType | null>(null);
  useEffect(() => {
    import("./Player").then((m) => setPlayer(() => m.default));
  }, []);
  if (!Player) {
    return <div style={{ padding: 24, fontFamily: "system-ui" }}>Loading…</div>;
  }
  return (
    <main style={{ maxWidth: 1000, margin: "0 auto" }}>
      <div style={{ padding: "24px 24px 0" }}>
        <a href="/" style={{ fontSize: 14, color: "#2563eb" }}>← Back</a>
        <h1 style={{ marginTop: 12, fontFamily: "system-ui" }}>Triangle — a watchable lesson</h1>
        <p style={{ color: "#475569", marginBottom: 0, fontFamily: "system-ui" }}>
          Three sections. Voice, animated triangle, labelled. Seek anywhere.
        </p>
      </div>
      <Player />
    </main>
  );
}
