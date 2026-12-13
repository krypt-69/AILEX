export interface ManifestComponent {
  id: string;
  name: string;
}

export interface ImageLessonSection {
  text: string;
  focus_component: string;
  trigger_phrase: string;
}

export interface ImageLessonDraft {
  title: string;
  description: string;
  objectives: string[];
  sections: ImageLessonSection[];
}

export interface GenerateImageLessonOptions {
  api_key: string;
  model?: string;
  max_attempts?: number;
  on_log?: (msg: string) => void;
  /** What the chosen diagram actually shows, e.g. "supply and demand".
   *  When present, the narration prompt tells the AI: user asked about X,
   *  but this diagram shows Y — teach X through Y. */
  visual_context?: string;
  /** "with_components" (default): normal lesson with per-region highlights.
   *  "image_only": image as visual backdrop, no region highlighting —
   *  used when vision can't identify components but the image is still
   *  useful as context. */
  mode?: "with_components" | "image_only";
}

export interface GenerateImageLessonResult {
  lesson: ImageLessonDraft;
  attempts: number;
  tokens_in: number;
  tokens_out: number;
  latency_ms: number;
}
