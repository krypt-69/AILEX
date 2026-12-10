import type { AudioContextSurface } from "./types.js";

/** FakeAudioContext — headless testing. Fake buffers carry their own length;
 *  decodeAudioData returns a buffer whose length = byteLength / 2 (16-bit mono). */
export class FakeAudioContext implements AudioContextSurface {
  private _currentTime = 0;
  state: "suspended" | "running" | "closed" = "suspended";
  destination = {} as AudioNode;
  sources_created = 0;
  last_source: FakeBufferSource | null = null;

  get currentTime(): number { return this._currentTime; }
  advance(dt: number): void { this._currentTime += dt; }

  async resume(): Promise<void> { this.state = "running"; }

  async decodeAudioData(buffer: ArrayBuffer): Promise<AudioBuffer> {
    return this.makeBuffer(1, Math.max(1, buffer.byteLength / 2), 44100);
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    return this.makeBuffer(channels, length, sampleRate);
  }

  createBufferSource(): AudioBufferSourceNode {
    const src = new FakeBufferSource();
    this.sources_created += 1;
    this.last_source = src;
    return src as unknown as AudioBufferSourceNode;
  }

  private makeBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data: Float32Array[] = [];
    for (let c = 0; c < channels; c++) data.push(new Float32Array(length));
    return {
      length,
      sampleRate,
      numberOfChannels: channels,
      duration: length / sampleRate,
      getChannelData: (c: number) => data[c],
    } as unknown as AudioBuffer;
  }
}

export class FakeBufferSource {
  buffer: AudioBuffer | null = null;
  playbackRate = { value: 1.0 };
  connected_to: AudioNode | null = null;
  started_at: { when: number; offset: number } | null = null;
  stopped = false;
  onended: (() => void) | null = null;

  connect(node: AudioNode): void { this.connected_to = node; }
  start(when: number, offset: number): void { this.started_at = { when, offset }; }
  stop(): void { this.stopped = true; }
}
