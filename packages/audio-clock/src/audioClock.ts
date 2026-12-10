import type { ClockSource } from "@ailex/timeline-engine";
import type { AudioContextLike } from "./types.js";

/**
 * AudioClock — the master clock for lesson playback.
 *
 * Derives lesson-time from the AudioContext's real-time currentTime.
 * Contains no audio playback logic; that belongs to a WebAudioPlayer
 * (Phase F). The clock only answers "what lesson time is it right now?"
 *
 * Contract from TimelineEngine (§8 of the design doc):
 *  - current_time() is monotonic while playing
 *  - pause() freezes the clock; resume() continues from the frozen position
 *  - seek() jumps to an arbitrary position
 *  - set_rate() changes playback speed without losing position
 */
export class AudioClock implements ClockSource {
  private ctx: AudioContextLike;
  private duration: number;

  // Anchor: lesson position 'offset' corresponds to AudioContext.currentTime 'start_ctx_time'
  private offset = 0;
  private start_ctx_time = 0;
  private rate = 1.0;
  private playing = false;

  constructor(ctx: AudioContextLike, duration: number = Number.POSITIVE_INFINITY) {
    this.ctx = ctx;
    this.duration = duration;
  }

  current_time(): number {
    if (!this.playing) return this.offset;
    const elapsed = this.ctx.currentTime - this.start_ctx_time;
    return this.offset + elapsed * this.rate;
  }

  seek(t: number): void {
    t = Math.max(0, Math.min(t, this.duration));
    this.offset = t;
    if (this.playing) {
      this.start_ctx_time = this.ctx.currentTime;
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.offset = this.current_time();
    this.playing = false;
  }

  resume(): void {
    if (this.playing) return;
    this.start_ctx_time = this.ctx.currentTime;
    this.playing = true;
  }

  set_rate(rate: number): void {
    // Capture current position BEFORE the rate change takes effect
    const t = this.current_time();
    this.offset = t;
    this.start_ctx_time = this.ctx.currentTime;
    this.rate = rate;
  }

  // ---- Introspection (for tests, debugging, and player integration) ----
  is_playing(): boolean { return this.playing; }
  get_rate(): number { return this.rate; }
  get_duration(): number { return this.duration; }
}
