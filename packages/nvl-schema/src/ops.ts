import { z } from "zod";

export const Op = z.enum([
  "create",
  "set",
  "define",
  "animate",
  "relate",
  "present",
  "control",
  "delete",
  "group",
]);
export type Op = z.infer<typeof Op>;

export const Motion = z.enum(["move", "fade", "draw", "rotate"]);
export type Motion = z.infer<typeof Motion>;

export const Easing = z.enum([
  "linear",
  "easeIn",
  "easeOut",
  "easeInOut",
]);
export type Easing = z.infer<typeof Easing>;

export const PresentKind = z.enum(["label", "caption", "measurement", "arrow"]);
export type PresentKind = z.infer<typeof PresentKind>;
