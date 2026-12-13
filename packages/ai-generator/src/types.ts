export type ObjectType =
  | "triangle" | "circle" | "square" | "rectangle"
  | "line" | "arrow" | "text" | "label"
  | "icon" | "emoji";

export type EventAction =
  | "show"
  | "draw"
  | "pulse"
  | "slide-in"
  | "bounce"
  | "fade-in"
  | "zoom-in"
  | "zoom-out"
  | "move-right"
  | "move-left"
  | "sway"
  | "spin"
  | "flow"
  // Phase 1c: entrance variety
  | "drop-in"
  | "rise-up"
  | "flip-in-x"
  | "flip-in-y"
  | "shake"
  | "wobble"
  | "burst";

export interface GeneratedObject {
  id: string;
  type: ObjectType;
  position?: { x: number; y: number };
  properties?: Record<string, unknown>;
  geometry: Record<string, unknown>;
  layout?: {
    kind: "row" | "column" | "grid" | "circle" | "left-right";
    group: string;
    order?: number;
    columns?: number;
    gap?: number;
    center?: { x: number; y: number };
  };
}

export interface GeneratedEvent {
  id: string;
  kind: "state" | "duration";
  action: EventAction;
  target: string;
  trigger: { word: string; occurrence: number; anchor: "start" | "end" };
  duration?: { seconds: number };
  payload?: Record<string, unknown>;
}

export interface GeneratedSection {
  narration: string;
  objects: GeneratedObject[];
  events: GeneratedEvent[];
}

export interface GeneratedLessonPlan {
  title: string;
  description: string;
  objectives: string[];
  sections: GeneratedSection[];
}

export interface GeneratorOptions {
  api_key: string;
  model?: string;
  max_attempts?: number;
  on_log?: (msg: string) => void;
  visual_context?: string;
}
