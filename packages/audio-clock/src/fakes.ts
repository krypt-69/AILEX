import type { AudioContextLike } from "./types.js";

/**
 * FakeAudioContext — advances its currentTime only when advance() is called.
 * Models the real AudioContext's behaviour that currentTime monotonically
 * increases regardless of playback state.
 */
export class FakeAudioContext implements AudioContextLike {
  private _currentTime = 0;

  get currentTime(): number { return this._currentTime; }

  advance(dt: number): void {
    if (dt < 0) throw new Error("FakeAudioContext.advance: dt must be non-negative");
    this._currentTime += dt;
  }
}
