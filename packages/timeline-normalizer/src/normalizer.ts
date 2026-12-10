import { RawWord, Segment, NormalizedWord, Rule, NormalizerResult } from "./types.js";
import { semanticMap } from "./semanticMap.js";

const EPS = 1e-9;

export function normalize(
  words: RawWord[],
  segments: Segment[],
  _script: string
): NormalizerResult {
  const mappings = semanticMap(words, segments);
  const n = words.length;

  const isLastInSeg: boolean[] = new Array(n).fill(true);
  const nextStartInSeg: (number | null)[] = new Array(n).fill(null);

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (mappings[j].segment_index === mappings[i].segment_index) {
        isLastInSeg[i] = false;
        nextStartInSeg[i] = words[j].start;
        break;
      }
    }
  }

  const out: NormalizedWord[] = [];
  for (let i = 0; i < n; i++) {
    const { segment_index, mapping_method } = mappings[i];
    const seg = segment_index >= 0 && segment_index < segments.length ? segments[segment_index] : null;
    const rawStart = words[i].start;
    const rawEnd = words[i].end;
    let normStart = rawStart;
    let normEnd = rawEnd;
    const rules: Rule[] = [];

    // Rule D — start snap
    if (seg && normStart < seg.start - EPS) {
      normStart = seg.start;
      rules.push("D");
    }

    // Rule A or B
    if (seg && isLastInSeg[i] && segments.length > 1) {
      if (normEnd > seg.end + EPS) {
        normEnd = seg.end;
        rules.push("B");
      }
    } else if (nextStartInSeg[i] !== null) {
      if (normEnd > nextStartInSeg[i]! + EPS) {
        normEnd = nextStartInSeg[i]!;
        rules.push("A");
      }
    }
    // Rule C implicit — single segment, last word: no B, no A

    out.push({
      word: words[i].word,
      raw: { start: rawStart, end: rawEnd },
      normalized: { start: normStart, end: normEnd },
      segment_index,
      rules_applied: rules,
      mapping_method,
    });
  }

  return { words: out, segments };
}
