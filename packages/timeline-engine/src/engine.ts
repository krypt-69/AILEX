import type {
  LessonPackage, ResolvedEvent, RendererContract, ClockSource,
} from "./types.js";

export class TimelineEngine {
  private pkg: LessonPackage;
  private clock: ClockSource;
  private renderer: RendererContract;
  private event_cursor = 0;
  private section_cursor = -1;
  private paused = false;

  constructor(pkg: LessonPackage, clock: ClockSource, renderer: RendererContract) {
    // Defensive sort — packager is expected to sort, but do not trust.
    this.pkg = {
      ...pkg,
      events: [...pkg.events].sort(
        (a, b) => a.at_s - b.at_s || a.id.localeCompare(b.id),
      ),
    };
    this.clock = clock;
    this.renderer = renderer;
  }

  start(): void {
    this.seekTo(0);
  }

  tick(): void {
    if (this.paused) return;
    const now = this.clock.current_time();

    const new_section = this.findSection(now);
    if (new_section !== this.section_cursor) {
      this.section_cursor = new_section;
      this.renderer.resetTo(this.pkg.sections[new_section].initial_state);
    }

    while (
      this.event_cursor < this.pkg.events.length &&
      this.pkg.events[this.event_cursor].at_s <= now
    ) {
      const ev = this.pkg.events[this.event_cursor];
      if (this.targetExists(ev.target)) {
        this.fireEvent(ev);
      } else {
        console.error(`timeline.tick: unknown target '${ev.target}' for ${ev.id}`);
      }
      this.event_cursor++;
    }

    this.renderer.setAudioClock(now);
  }

  seekTo(t: number): void {
    t = Math.max(0, Math.min(t, this.pkg.total_duration_s));

    // Seek the clock BEFORE resetTo so any log/trace the renderer emits
    // during reset reflects the destination time, not the previous one.
    this.clock.seek(t);

    const section_idx = this.findSection(t);
    this.section_cursor = section_idx;
    const section = this.pkg.sections[section_idx];
    this.renderer.resetTo(section.initial_state);

    const section_events = this.pkg.events
      .filter((ev) => ev.at_s >= section.start_s && ev.at_s < section.end_s)
      .sort((a, b) => a.at_s - b.at_s || a.id.localeCompare(b.id));

    for (const ev of section_events) {
      if (ev.at_s > t) break;
      if (!this.targetExists(ev.target)) {
        console.error(`timeline.seekTo: unknown target '${ev.target}' for ${ev.id}`);
        continue;
      }

      if (ev.kind === "state") {
        this.renderer.applyState(ev);
      } else if (ev.kind === "instant") {
        this.renderer.fireInstant(ev, true);
      } else {
        const dur = ev.duration_s ?? 0;
        const end = ev.at_s + dur;
        if (t >= end) {
          this.renderer.applyFinalState(ev);
        } else if (dur > 0) {
          const progress = (t - ev.at_s) / dur;
          this.renderer.applyInterpolatedState(ev, progress);
        }
      }
    }

    this.event_cursor = this.firstEventAfter(t);
    this.renderer.setAudioClock(t);
  }

  pause(): void {
    if (this.paused) return;
    this.paused = true;
    this.clock.pause();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.clock.resume();
  }

  setPlaybackRate(rate: number): void {
    this.clock.set_rate(rate);
  }

  isPaused(): boolean { return this.paused; }

  private findSection(t: number): number {
    for (let i = 0; i < this.pkg.sections.length; i++) {
      const s = this.pkg.sections[i];
      const last = i === this.pkg.sections.length - 1;
      if (t < s.end_s || (last && t <= s.end_s)) return i;
    }
    return this.pkg.sections.length - 1;
  }

  private targetExists(target: string): boolean {
    if (this.section_cursor < 0) return false;
    return target in this.pkg.sections[this.section_cursor].initial_state;
  }

  private fireEvent(ev: ResolvedEvent): void {
    if (ev.kind === "state") {
      this.renderer.applyState(ev);
    } else if (ev.kind === "instant") {
      this.renderer.fireInstant(ev, false);
    } else {
      this.renderer.startAnimation(ev);
    }
  }

  private firstEventAfter(t: number): number {
    for (let i = 0; i < this.pkg.events.length; i++) {
      if (this.pkg.events[i].at_s > t) return i;
    }
    return this.pkg.events.length;
  }
}
