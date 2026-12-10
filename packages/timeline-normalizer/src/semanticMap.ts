import { RawWord, Segment, MappingMethod } from "./types.js";
import { tokenize } from "./tokenizer.js";

function findFrom(tokens: string[], target: string, fromIdx: number): number | null {
  for (let i = fromIdx; i < tokens.length; i++) if (tokens[i] === target) return i;
  return null;
}

function segmentContaining(segments: Segment[], t: number): number {
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const last = i === segments.length - 1;
    if ((t >= s.start && t < s.end) || (last && t === s.end)) return i;
  }
  return t < segments[0].start ? 0 : segments.length - 1;
}

export interface Mapping { segment_index: number; mapping_method: MappingMethod; }

export function semanticMap(words: RawWord[], segments: Segment[]): Mapping[] {
  const segTokens = segments.map(s => tokenize(s.text));
  const wordTokens = words.map(w => tokenize(w.word));

  const result: Mapping[] = [];
  let segIdx = 0;
  let tokPos = 0;

  for (let i = 0; i < words.length; i++) {
    const wt = wordTokens[i];
    if (wt.length === 0) {
      result.push({ segment_index: segmentContaining(segments, words[i].start), mapping_method: "temporal_fallback" });
      continue;
    }
    const foundAt = findFrom(segTokens[segIdx], wt[0], tokPos);
    if (foundAt !== null) {
      result.push({ segment_index: segIdx, mapping_method: "semantic" });
      tokPos = foundAt + 1;
      continue;
    }
    let matched = false;
    while (segIdx < segments.length - 1) {
      segIdx += 1;
      tokPos = 0;
      const f = findFrom(segTokens[segIdx], wt[0], 0);
      if (f !== null) {
        result.push({ segment_index: segIdx, mapping_method: "semantic" });
        tokPos = f + 1;
        matched = true;
        break;
      }
    }
    if (!matched) {
      result.push({ segment_index: segments.length - 1, mapping_method: "last_segment_fallback" });
    }
  }
  return result;
}
