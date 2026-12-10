import type { RawWord, Segment } from "@ailex/timeline-normalizer";
import { concatWavs } from "./wav.js";

function chunkText(text: string, limit = 190): string[] {
  if (text.length <= limit) return [text];
  const parts = text.split(/(?<=[.!?])\s+/);
  const out: string[] = [];
  let buf = "";
  for (const p of parts) {
    if ((buf + " " + p).trim().length <= limit) {
      buf = (buf + " " + p).trim();
    } else {
      if (buf) out.push(buf);
      buf = p;
    }
  }
  if (buf) out.push(buf);
  return out;
}

export async function ttsRaw(api_key: string, text: string, voice: string): Promise<Buffer> {
  const r = await fetch("https://api.groq.com/openai/v1/audio/speech", {
    method: "POST",
    headers: { "Authorization": `Bearer ${api_key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "canopylabs/orpheus-v1-english",
      input: text, voice, response_format: "wav",
    }),
  });
  if (!r.ok) throw new Error(`TTS ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return Buffer.from(await r.arrayBuffer());
}

export async function ttsWithChunking(
  api_key: string, text: string, voice: string,
): Promise<Buffer> {
  const chunks = chunkText(text);
  if (chunks.length === 1) return ttsRaw(api_key, chunks[0], voice);
  const bufs: Buffer[] = [];
  for (const c of chunks) bufs.push(await ttsRaw(api_key, c, voice));
  return concatWavs(bufs);
}

export async function stt(
  api_key: string, wavBuf: Buffer,
): Promise<{ words: RawWord[]; segments: Segment[] }> {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wavBuf)], { type: "audio/wav" }), "audio.wav");
  form.append("model", "whisper-large-v3");
  form.append("response_format", "verbose_json");
  form.append("language", "en");
  form.append("temperature", "0");
  form.append("timestamp_granularities[]", "word");
  form.append("timestamp_granularities[]", "segment");
  const r = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { "Authorization": `Bearer ${api_key}` },
    body: form,
  });
  if (!r.ok) throw new Error(`STT ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return {
    words: (j.words ?? []).map((w: any) => ({ word: w.word, start: w.start, end: w.end })),
    segments: (j.segments ?? []).map((s: any) => ({ text: s.text, start: s.start, end: s.end })),
  };
}
