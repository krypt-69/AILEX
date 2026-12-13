"use client";

import type { LessonPackage, SectionDef } from "@ailex/timeline-engine";

interface Props {
  pkg: LessonPackage;
  section: SectionDef;
  t: number;
}

const REGION_COLOR = "#e11d48";

export default function ImageOverlay({ pkg, section, t }: Props) {
  const scene = section.scene;
  if (!scene || scene.kind !== "image_overlay") return null;

  const opacities = new Map<string, number>();
  for (const comp of scene.components) {
    const initial = (section.initial_state[comp.id]?.opacity as number | undefined) ?? 0;
    const events = pkg.events
      .filter(e => e.target === comp.id && e.action === "region_opacity")
      .sort((a, b) => a.at_s - b.at_s);

    if (events.length === 0) { opacities.set(comp.id, initial); continue; }

    let opacity = initial;
    for (const ev of events) {
      const dur = ev.duration_s ?? 0;
      const from = ((ev.payload as any)?.from?.opacity as number | undefined) ?? initial;
      const to = ((ev.payload as any)?.to?.opacity as number | undefined) ?? 0;

      if (t < ev.at_s) break;
      else if (t < ev.at_s + dur) {
        const progress = dur > 0 ? (t - ev.at_s) / dur : 1;
        opacity = from + (to - from) * progress;
        break;
      } else opacity = to;
    }
    opacities.set(comp.id, opacity);
  }

  const [vx, vy, vw, vh] = scene.viewBox;

  // Fill parent, letterbox preserving aspect ratio.
  // <img> uses objectFit:contain; <svg> uses preserveAspectRatio="xMidYMid meet".
  // Both share the same aspect ratio (vw:vh) and the same parent, so they
  // letterbox identically — pixel-perfect alignment at any container size.
  return (
    <div style={{ position: "relative", width: "100%", height: "100%" }}>
      <img
        src={scene.image_url}
        alt=""
        style={{
          position: "absolute", inset: 0,
          width: "100%", height: "100%",
          objectFit: "contain",
        }}
      />
      <svg
        viewBox={`${vx} ${vy} ${vw} ${vh}`}
        preserveAspectRatio="xMidYMid meet"
        style={{
          position: "absolute", inset: 0,
          width: "100%", height: "100%",
          pointerEvents: "none",
        }}
      >
        {scene.components.map(comp => {
          const opacity = opacities.get(comp.id) ?? 0;
          if (opacity < 0.005) return null;
          return (
            <g key={comp.id} opacity={Math.min(1, opacity)}>
              {comp.geometries.map((g, i) => {
                if (g.kind === "svg_path" && g.d) {
                  return (
                    <path
                      key={i}
                      d={g.d}
                      transform={g.transform}
                      fillRule={g.fillRule}
                      fill={REGION_COLOR}
                      fillOpacity={0.55}
                      stroke={REGION_COLOR}
                      strokeWidth={4}
                    />
                  );
                }
                if (g.kind === "bbox" && g.box) {
                  const [x1, y1, x2, y2] = g.box;
                  return (
                    <rect
                      key={i}
                      x={x1} y={y1}
                      width={Math.max(0, x2 - x1)}
                      height={Math.max(0, y2 - y1)}
                      fill={REGION_COLOR}
                      fillOpacity={0.4}
                      stroke={REGION_COLOR}
                      strokeWidth={3}
                    />
                  );
                }
                return null;
              })}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
