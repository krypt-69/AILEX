/**
 * Minimal subset of the browser Web Audio API that the player needs.
 * Real AudioContext satisfies this structurally in the browser.
 */
export interface AudioContextSurface {
  readonly currentTime: number;
  readonly destination: AudioNode;
  readonly state: "suspended" | "running" | "closed";
  resume(): Promise<void>;
  decodeAudioData(buffer: ArrayBuffer): Promise<AudioBuffer>;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
}
