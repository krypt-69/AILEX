import { z } from "zod";
import { ObjectType } from "./registry.js";
import { Op, Motion, Easing, PresentKind } from "./ops.js";

export const Vec2 = z.object({ x: z.number(), y: z.number() });
export type Vec2 = z.infer<typeof Vec2>;

export const Properties = z.object({
  fill: z.string().optional(),
  stroke: z.string().optional(),
  strokeWidth: z.number().nonnegative().optional(),
  opacity: z.number().min(0).max(1).optional(),
  rotation: z.number().optional(),
  scale: z.number().positive().optional(),
});
export type Properties = z.infer<typeof Properties>;

export const Geometry = z.object({
  kind: z.string().optional(),
  side: z.number().positive().optional(),
  radius: z.number().positive().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  points: z.array(Vec2).optional(),
}).passthrough();
export type Geometry = z.infer<typeof Geometry>;

export const SceneObject = z.object({
  id: z.string().min(1),
  type: ObjectType,
  geometry: Geometry.optional(),
  properties: Properties.optional(),
  position: Vec2.optional(),
  z: z.number().int().optional(),
});
export type SceneObject = z.infer<typeof SceneObject>;

export const TimelineEvent = z.object({
  op: Op,
  target: z.string().optional(),
  at: z.number().min(0),
  duration: z.number().min(0).optional(),
  motion: Motion.optional(),
  easing: Easing.optional(),
  kind: PresentKind.optional(),
  text: z.string().optional(),
  props: z.record(z.unknown()).optional(),
});
export type TimelineEvent = z.infer<typeof TimelineEvent>;

export const Scene = z.object({
  nvl_version: z.literal("0.1"),
  scene_id: z.string().min(1),
  objects: z.array(SceneObject),
  timeline: z.array(TimelineEvent),
});
export type Scene = z.infer<typeof Scene>;

// Semantic checks beyond shape: every `target` must exist, every `at`
// must be >= 0, and timelines should be sortable.
export function validateScene(scene: Scene): string[] {
  const errors: string[] = [];
  const ids = new Set(scene.objects.map((o) => o.id));
  for (const ev of scene.timeline) {
    if (ev.target && !ids.has(ev.target)) {
      errors.push(`Unknown target "${ev.target}" at t=${ev.at}`);
    }
    if (ev.op === "create" && !ev.target) {
      errors.push(`create op missing target at t=${ev.at}`);
    }
    if (ev.op === "animate" && !ev.motion) {
      errors.push(`animate op missing motion at t=${ev.at}`);
    }
  }
  return errors;
}
