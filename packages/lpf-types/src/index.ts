import type { Scene } from "@ailex/nvl-schema";

export interface PackageMeta {
  lpf_version: "0.1";
  nvl_version: "0.1";
  created_at: string; // ISO
  generator: { model: string; tts: string; aligner: string };
}

export interface LessonSection {
  id: string;
  title: string;
  start: number;      // seconds in lesson
  end: number;        // seconds in lesson
  narration: string;  // script text for this section
  audio_url?: string;
  scene: Scene;
  words?: WordStamp[]; // filled after alignment
}

export interface WordStamp {
  word: string;
  start: number; // seconds, relative to section start
  end: number;
}

export interface LessonPackage {
  meta: PackageMeta;
  title: string;
  description?: string;
  subject?: string;
  difficulty?: "intro" | "intermediate" | "advanced";
  objectives: string[];
  sections: LessonSection[];
  assets: { id: string; url: string; kind: "audio" | "image" | "data" }[];
}
