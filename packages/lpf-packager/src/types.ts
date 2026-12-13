import type { RawWord, Segment } from "@ailex/timeline-normalizer";

export type EventKind = "state" | "instant" | "duration" | "transition";

export interface PhraseTrigger {
  phrase: string;
  preceding_phrase?: string;
  occurrence?: number;
}

export type Trigger =
  | { at_s: number }
  | { word: string; occurrence: number; anchor: "start" | "end" }
  | { segment: number; anchor: "start" | "end" }
  | PhraseTrigger;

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

export interface RawImageSceneComponent {
  id: string;
  name: string;
  geometries: Array<
    | { kind: "svg_path"; d: string; transform?: string; fillRule?: "nonzero" | "evenodd" }
    | { kind: "bbox"; box: [number, number, number, number] }
  >;
  bbox: [number, number, number, number];
}

export interface RawImageScene {
  kind: "image_overlay";
  asset_id: string;
  image_url: string;
  viewBox: [number, number, number, number];
  components: RawImageSceneComponent[];
}

export interface RawNvlScene {
  nvl_version: string;
  objects: RawSceneObject[];
  timeline: unknown[];
}

export type RawScene = RawNvlScene | RawImageScene;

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
