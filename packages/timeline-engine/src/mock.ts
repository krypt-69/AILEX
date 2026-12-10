import type {
  ResolvedEvent, RendererContract, ClockSource,
} from "./types.js";

/** FakeClock — manipulated by tests. In production this is the Web Audio clock. */
export class FakeClock implements ClockSource {
  private t = 0;
  private paused = false;
  private rate = 1.0;

  advance(dt: number): void {
    if (!this.paused) this.t += dt * this.rate;
  }
  current_time(): number { return this.t; }
  seek(t: number): void { this.t = t; }
  pause(): void { this.paused = true; }
  resume(): void { this.paused = false; }
  set_rate(rate: number): void { this.rate = rate; }
  is_paused(): boolean { return this.paused; }
}

/** MockRenderer — logs every call, simulates active-animation progress on clock ticks. */
export class MockRenderer implements RendererContract {
  state = new Map<string, Record<string, unknown>>();
  active_animations = new Map<string, { at_s: number; dur: number; target: string }>();
  log: string[] = [];
  clock_calls: number[] = [];
  clock = 0;

  resetTo(initial: Record<string, Record<string, unknown>>): void {
    this.state.clear();
    this.active_animations.clear();
    for (const [target, props] of Object.entries(initial)) {
      this.state.set(target, { ...props });
    }
    this.log.push(`reset(${Object.keys(initial).length})`);
  }

  applyState(ev: ResolvedEvent): void {
    const cur = this.state.get(ev.target);
    if (!cur) {
      this.state.set(ev.target, { ...ev.payload });
    } else {
      Object.assign(cur, ev.payload);
    }
    this.log.push(`state(${ev.id}→${ev.target})`);
  }

  fireInstant(ev: ResolvedEvent, seekMode: boolean): void {
    this.log.push(`instant(${ev.id},seek=${seekMode})`);
  }

  startAnimation(ev: ResolvedEvent): void {
    if (ev.duration_s && ev.duration_s > 0) {
      this.active_animations.set(ev.id, {
        at_s: ev.at_s, dur: ev.duration_s, target: ev.target,
      });
    }
    this.log.push(`start(${ev.id}@${ev.at_s})`);
  }

  applyInterpolatedState(ev: ResolvedEvent, progress: number): void {
    const cur = this.state.get(ev.target);
    if (cur) cur._progress = progress;
    if (ev.duration_s && ev.duration_s > 0 && progress < 1) {
      this.active_animations.set(ev.id, {
        at_s: ev.at_s, dur: ev.duration_s, target: ev.target,
      });
    }
    this.log.push(`interp(${ev.id}@${progress.toFixed(3)})`);
  }

  applyFinalState(ev: ResolvedEvent): void {
    const cur = this.state.get(ev.target);
    if (cur) {
      Object.assign(cur, ev.payload);
      cur._progress = 1;
    }
    this.log.push(`final(${ev.id}→${ev.target})`);
  }

  setAudioClock(t: number): void {
    this.clock_calls.push(t);
    this.clock = t;
    for (const [id, anim] of Array.from(this.active_animations.entries())) {
      const progress = Math.min(1, Math.max(0, (t - anim.at_s) / anim.dur));
      const cur = this.state.get(anim.target);
      if (cur) cur._progress = progress;
      if (progress >= 1) this.active_animations.delete(id);
    }
  }

  snapshot(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const k of Array.from(this.state.keys()).sort()) {
      const props = { ...this.state.get(k)! };
      if (typeof props._progress === "number") {
        props._progress = Math.round(props._progress * 1000) / 1000;
      }
      out[k] = props;
    }
    return out;
  }
}
