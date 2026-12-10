import type { RawWord, Segment } from "@ailex/timeline-normalizer";

export type EventKind = "state" | "instant" | "duration" | "transition";

export type Trigger =
  | { at_s: number }
  | { word: string; occurrence: number; anchor: "start" | "end" }
  | { segment: number; anchor: "start" | "end" };

export type DurationSpec =
  | { seconds: number }
  | { from: Trigger; to: Trigger };

export interface RawEvent {
  id: string;
  kind: EventKind;
  action: string;
  target: string;
  trigger: Trigger;
  duration?: DurationSpec;
  payload: Record<string, unknown>;
}

export interface RawSceneObject {
  id: string;
  type: string;
  properties?: Record<string, unknown>;
  position?: { x: number; y: number };
  geometry?: Record<string, unknown>;
  /** Semantic layout — resolved to position at packing time. */
  layout?: {
    kind: "row" | "column" | "grid" | "circle" | "left-right";
    group: string;
    order?: number;
    columns?: number;
    gap?: number;
    center?: { x: number; y: number };
  };
}

export interface RawScene {
  nvl_version: string;
  objects: RawSceneObject[];
  timeline: unknown[];
}

export interface RawSection {
  id: string;
  text: string;
  scene: RawScene;
  audio_chunk_path: string;
  audio_duration_s: number;
  stt_words: RawWord[];
  stt_segments: Segment[];
  events: RawEvent[];
}

export interface LessonMeta {
  title: string;
  description?: string;
  subject?: string;
  objectives: string[];
}

export interface RawLessonInput {
  lesson: LessonMeta;
  voice: string;
  language: string;
  sections: RawSection[];
}
