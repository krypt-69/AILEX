import type { RendererContract, ResolvedEvent } from "@ailex/timeline-engine";
import type {
  StateChange, InstantFired, AnimationStarted, RendererListener,
} from "./types.js";

interface ActiveAnimation {
  at_s: number;
  duration_s: number;
  target: string;
  source_props: Record<string, unknown>;
  target_props: Record<string, unknown>;
}

/**
 * ContractRenderer — a complete implementation of the RendererContract that
 * maintains declarative state and emits change notifications. Contains no
 * rendering logic. PixiJS adapter subscribes to changes and draws.
 *
 * This separation is what makes Phase B testable headless.
 */
export class ContractRenderer implements RendererContract {
  private state = new Map<string, Record<string, unknown>>();
  private active_animations = new Map<string, ActiveAnimation>();
  private listeners: RendererListener[] = [];

  subscribe(listener: RendererListener): () => void {
    this.listeners.push(listener);
    return () => {
      const idx = this.listeners.indexOf(listener);
      if (idx >= 0) this.listeners.splice(idx, 1);
    };
  }

  private emit_state(change: StateChange): void {
    for (const l of this.listeners) l.onStateChange?.(change);
  }
  private emit_instant(fired: InstantFired): void {
    for (const l of this.listeners) l.onInstant?.(fired);
  }
  private emit_animation_start(started: AnimationStarted): void {
    for (const l of this.listeners) l.onAnimationStart?.(started);
  }

  resetTo(initialState: Record<string, Record<string, unknown>>): void {
    const previous_keys = Array.from(this.state.keys());
    this.state.clear();
    this.active_animations.clear();
    for (const [target, props] of Object.entries(initialState)) {
      const copy = { ...props };
      this.state.set(target, copy);
      this.emit_state({ target, props: { ...copy }, reason: "reset" });
    }
    // Hide any nodes that existed in the previous section but are not in
    // the new one. Without this, the PixiJS display objects linger visible.
    for (const k of previous_keys) {
      if (!(k in initialState)) {
        this.emit_state({ target: k, props: { visible: false }, reason: "reset" });
      }
    }
  }

  applyState(event: ResolvedEvent): void {
    const existing = this.state.get(event.target) ?? {};
    const merged = { ...existing, ...event.payload };
    this.state.set(event.target, merged);
    this.emit_state({ target: event.target, props: { ...merged }, reason: "state" });
  }

  fireInstant(event: ResolvedEvent, seekMode: boolean): void {
    this.emit_instant({
      event_id: event.id,
      target: event.target,
      action: event.action,
      seekMode,
    });
  }

  startAnimation(event: ResolvedEvent): void {
    const source = { ...(this.state.get(event.target) ?? {}) };
    this.active_animations.set(event.id, {
      at_s: event.at_s,
      duration_s: event.duration_s ?? 0,
      target: event.target,
      source_props: source,
      target_props: { ...event.payload },
      action: event.action,
    } as any);
    this.emit_animation_start({
      event_id: event.id,
      target: event.target,
      action: event.action,
      duration_s: event.duration_s ?? 0,
    });
  }

  applyInterpolatedState(event: ResolvedEvent, progress: number): void {
    const existing = this.active_animations.get(event.id);
    const anim: ActiveAnimation = existing ?? ({
      at_s: event.at_s,
      duration_s: event.duration_s ?? 0,
      target: event.target,
      source_props: { ...(this.state.get(event.target) ?? {}) },
      target_props: { ...event.payload },
      action: event.action,
    } as any);
    if (!existing) this.active_animations.set(event.id, anim);
    this.update_interpolated(event.id, anim, progress);
  }

  applyFinalState(event: ResolvedEvent): void {
    const existing = this.state.get(event.target) ?? {};
    const merged = { ...existing, ...event.payload, _progress: 1 };
    this.state.set(event.target, merged);
    this.active_animations.delete(event.id);
    this.emit_state({ target: event.target, props: { ...merged }, reason: "final", action: event.action });
  }

  setAudioClock(t: number): void {
    for (const [id, anim] of Array.from(this.active_animations.entries())) {
      if (anim.duration_s <= 0) {
        this.active_animations.delete(id);
        continue;
      }
      const progress = Math.min(1, Math.max(0, (t - anim.at_s) / anim.duration_s));
      this.update_interpolated(id, anim, progress);
      if (progress >= 1) this.active_animations.delete(id);
    }
  }

  private update_interpolated(
    event_id: string,
    anim: ActiveAnimation,
    progress: number,
  ): void {
    const existing = this.state.get(anim.target) ?? {};
    const interpolated: Record<string, unknown> = { ...existing, _progress: progress };
    for (const [k, v] of Object.entries(anim.target_props)) {
      if (typeof v === "number" && typeof anim.source_props[k] === "number") {
        const src = anim.source_props[k] as number;
        interpolated[k] = src + (v - src) * progress;
      } else {
        interpolated[k] = v;
      }
    }
    this.state.set(anim.target, interpolated);
    this.emit_state({
      target: anim.target,
      props: { ...interpolated },
      reason: "animation_progress",
      action: (anim as any).action,
    });
    void event_id;
  }

  // ---- Test accessors ----
  snapshot(): Record<string, Record<string, unknown>> {
    const out: Record<string, Record<string, unknown>> = {};
    for (const k of Array.from(this.state.keys()).sort()) {
      out[k] = { ...this.state.get(k)! };
    }
    return out;
  }

  getState(target: string): Record<string, unknown> | undefined {
    const s = this.state.get(target);
    return s ? { ...s } : undefined;
  }

  getActiveAnimations(): string[] {
    return Array.from(this.active_animations.keys()).sort();
  }
}
