import { z } from "zod";

// Object registry — the named objects the AI may reference.
// Numeric code is kept for the wire format / versioning, but generation
// uses the name. Add entries only when a reference lesson requires them.
export const ObjectType = z.enum([
  "triangle",
  "circle",
  "square",
  "rectangle",
  "line",
  "arrow",
  "text",
  "label",
  "icon",
  "emoji",
]);
export type ObjectType = z.infer<typeof ObjectType>;

export const OBJECT_CODES: Record<ObjectType, string> = {
  triangle: "0101",
  circle: "0102",
  square: "0103",
  rectangle: "0104",
  line: "0201",
  arrow: "0202",
  text: "0801",
  label: "0802",
  icon: "0901",
  emoji: "0902",
};

export const MOTION_CODES = {
  move: "4001",
  rotate: "4002",
  draw: "4004",
  fade: "4005",
} as const;
