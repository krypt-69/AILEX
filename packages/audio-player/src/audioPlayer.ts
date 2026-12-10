import { AudioClock } from "@ailex/audio-clock";
import type { ClockSource } from "@ailex/timeline-engine";
import type { AudioContextSurface } from "./types.js";

/**
 * AudioPlayer — Web Audio playback wrapper around AudioClock.
 *
 * Composes:
 *  - AudioClock (Phase C): pure timing, audited for pause/resume/seek/set_rate
 *  - AudioBufferSourceNode scheduling: actual audible playback
 *
 * The ClockSource interface is satisfied because pause/resume/seek/set_rate
 * all update the internal AudioClock, which is what the timeline engine reads.
 *
 * The AudioClock's timing was already proven correct in Phase C. What this
 * class adds is: (a) loading WAV files and concatenating them into a single
 * master buffer, (b) scheduling Web Audio source nodes on play/resume/seek.
 */
export class AudioPlayer implements ClockSource {
  private ctx: AudioContextSurface;
  private clock: AudioClock;
  private buffer: AudioBuffer | null = null;
  private source: AudioBufferSourceNode | null = null;
  private playing = false;
  private rate = 1.0;

  constructor(ctx: AudioContextSurface) {
    this.ctx = ctx;
    this.clock = new AudioClock({ get currentTime() { return ctx.currentTime; } });
  }

  /** Load audio chunks over HTTP, decode, concatenate into one master buffer. */
  async load(urls: string[]): Promise<void> {
    const buffers: AudioBuffer[] = [];
    for (const url of urls) {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`AudioPlayer.load: ${url} → HTTP ${r.status}`);
      buffers.push(await this.ctx.decodeAudioData(await r.arrayBuffer()));
    }
    this.load_buffers(buffers);
  }

  /** Public for tests and for callers that already hold decoded buffers. */
  load_buffers(buffers: AudioBuffer[]): void {
    if (buffers.length === 0) {
      throw new Error("AudioPlayer.load_buffers: need at least one buffer");
    }
    this.buffer = this.concat(buffers);
    const ctx = this.ctx;
    this.clock = new AudioClock(
      { get currentTime() { return ctx.currentTime; } },
      this.buffer.duration,
    );
  }

  /** Concatenate N AudioBuffers into one. Assumes all share sample rate/channels. */
  private concat(buffers: AudioBuffer[]): AudioBuffer {
    const rate = buffers[0].sampleRate;
    const channels = buffers[0].numberOfChannels;
    let total = 0;
    for (const b of buffers) total += b.length;
    const out = this.ctx.createBuffer(channels, total, rate);
    let offset = 0;
    for (const b of buffers) {
      for (let c = 0; c < channels; c++) {
        out.getChannelData(c).set(b.getChannelData(c), offset);
      }
      offset += b.length;
    }
    return out;
  }

  get duration(): number { return this.buffer?.duration ?? 0; }
  get is_playing(): boolean { return this.playing; }

  // ---- ClockSource interface (delegated to AudioClock) ----
  current_time(): number { return this.clock.current_time(); }

  seek(t: number): void {
    if (this.playing) {
      this.stop_source();
      this.clock.seek(t);
      this.start_source(this.clock.current_time());
    } else {
      this.clock.seek(t);
    }
  }

  pause(): void {
    if (!this.playing) return;
    this.stop_source();
    this.clock.pause();
    this.playing = false;
  }

  /** Async version for callers who want to wait for the AudioContext to resume. */
  async play(): Promise<void> {
    if (this.playing || !this.buffer) return;
    if (this.ctx.state === "suspended") await this.ctx.resume();
    this.clock.resume();
    this.start_source(this.clock.current_time());
    this.playing = true;
  }

  /** Sync version required by ClockSource interface — delegates to play(). */
  resume(): void {
    void this.play();
  }

  set_rate(rate: number): void {
    this.rate = rate;
    this.clock.set_rate(rate);
    if (this.playing) {
      const t = this.clock.current_time();
      this.stop_source();
      this.start_source(t);
    }
  }

  // ---- Web Audio scheduling ----
  private start_source(offset: number): void {
    if (!this.buffer) return;
    const src = this.ctx.createBufferSource();
    src.buffer = this.buffer;
    src.playbackRate.value = this.rate;
    src.connect(this.ctx.destination);
    src.start(0, offset);
    this.source = src;
    src.onended = () => {
      if (this.source === src && this.playing) {
        this.playing = false;
        this.clock.pause();
      }
    };
  }

  private stop_source(): void {
    if (this.source) {
      try { this.source.stop(); } catch { /* already stopped */ }
      this.source = null;
    }
  }
}
