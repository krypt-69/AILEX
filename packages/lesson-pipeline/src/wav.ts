import { readFileSync } from "node:fs";

export function wavDuration(path: string): number {
  const buf = readFileSync(path);
  if (buf.slice(0, 4).toString() !== "RIFF") throw new Error(`not WAV: ${path}`);
  const ch = buf.readUInt16LE(22);
  const rate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.slice(pos, pos + 4).toString();
    const size = buf.readUInt32LE(pos + 4);
    if (id === "data") {
      const actual = (size <= 0 || pos + 8 + size > buf.length) ? buf.length - pos - 8 : size;
      return actual / (ch * (bits / 8) * rate);
    }
    pos += 8 + size + (size & 1);
  }
  throw new Error(`no data chunk: ${path}`);
}

export function concatWavs(buffers: Buffer[]): Buffer {
  if (buffers.length === 1) return buffers[0];
  function parse(buf: Buffer) {
    if (buf.slice(0, 4).toString() !== "RIFF") throw new Error("not WAV");
    const ch = buf.readUInt16LE(22);
    const rate = buf.readUInt32LE(24);
    const bits = buf.readUInt16LE(34);
    let pos = 12;
    while (pos + 8 <= buf.length) {
      const id = buf.slice(pos, pos + 4).toString();
      const size = buf.readUInt32LE(pos + 4);
      if (id === "data") {
        const start = pos + 8;
        const end = Math.min(start + size, buf.length);
        return { ch, rate, bits, data: buf.slice(start, end) };
      }
      pos += 8 + size + (size & 1);
    }
    throw new Error("no data chunk");
  }
  const parts = buffers.map(parse);
  const { ch, rate, bits } = parts[0];
  const totalData = parts.reduce((s, p) => s + p.data.length, 0);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + totalData, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(ch, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * ch * (bits / 8), 28);
  header.writeUInt16LE(ch * (bits / 8), 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36);
  header.writeUInt32LE(totalData, 40);
  return Buffer.concat([header, ...parts.map(p => p.data)]);
}
