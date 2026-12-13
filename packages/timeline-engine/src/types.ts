export type EventKind = "state" | "instant" | "duration" | "transition";

export interface ResolvedWord {
  word: string;
  normalized: { start: number; end: number };
  segment_index: number;
}

export interface ResolvedSegment {
  start: number;
  end: number;
  text: string;
}

export interface ResolvedEvent {
  id: string;
  kind: EventKind;
  action: string;
  target: string;
  at_s: number;
  duration_s: number | null;
  payload: Record<string, unknown>;
}

export interface RawObjectDef {
  id: string;
  type: string;
  properties?: Record<string, unknown>;
  position?: { x: number; y: number };
  geometry?: Record<string, unknown>;
}

export interface ImageSceneGeometry {
  kind: "svg_path" | "bbox";
  d?: string;
  transform?: string;
  fillRule?: "nonzero" | "evenodd";
  box?: [number, number, number, number];
}

export interface ImageSceneComponent {
  id: string;
  name: string;
  geometries: ImageSceneGeometry[];
  bbox: [number, number, number, number];
}

export interface ImageSceneDef {
  kind: "image_overlay";
  asset_id: string;
  image_url: string;
  viewBox: [number, number, number, number];
  components: ImageSceneComponent[];
}

export interface SectionDef {
  id: string;
  start_s: number;
  end_s: number;
  initial_state: Record<string, Record<string, unknown>>;
  objects?: RawObjectDef[];
  /** Present only for image_overlay scenes. NVL-based scenes leave this undefined. */
  scene?: ImageSceneDef;
}

export interface LessonPackage {
  audio: {
    duration_s: number;
    chunks: Array<{ chunk_index: number; start_s: number; duration_s: number; path?: string }>;
  };
  words: ResolvedWord[];
  segments: ResolvedSegment[];
  events: ResolvedEvent[];
  sections: SectionDef[];
  total_duration_s: number;
}

export interface ClockSource {
  current_time(): number;
  seek(t: number): void;
  pause(): void;
  resume(): void;
  set_rate(rate: number): void;
}

export interface RendererContract {
  resetTo(initialState: Record<string, Record<string, unknown>>): void;
  applyState(event: ResolvedEvent): void;
  fireInstant(event: ResolvedEvent, seekMode: boolean): void;
  startAnimation(event: ResolvedEvent): void;
  applyInterpolatedState(event: ResolvedEvent, progress: number): void;
  applyFinalState(event: ResolvedEvent): void;
  setAudioClock(t: number): void;
}
