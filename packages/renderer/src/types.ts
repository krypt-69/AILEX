import type { ResolvedEvent } from "@ailex/timeline-engine";

export type { ResolvedEvent };

export interface StateChange {
  target: string;
  props: Record<string, unknown>;
  reason: "reset" | "state" | "animation_progress" | "final";
  /** For animation_progress / final: the event action, so the renderer knows
   *  which motion to apply (draw, pulse, slide-in, bounce, fade-in). */
  action?: string;
}

export interface InstantFired {
  event_id: string;
  target: string;
  action: string;
  seekMode: boolean;
}

export interface AnimationStarted {
  event_id: string;
  target: string;
  action: string;
  duration_s: number;
}

export interface RendererListener {
  onStateChange?(change: StateChange): void;
  onInstant?(fired: InstantFired): void;
  onAnimationStart?(started: AnimationStarted): void;
}
