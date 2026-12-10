/**
 * Minimal subset of the Web Audio API AudioContext that the clock needs.
 * Real AudioContext satisfies this structurally; FakeAudioContext in tests
 * implements it with a manually advanced currentTime.
 */
export interface AudioContextLike {
  readonly currentTime: number;
}
