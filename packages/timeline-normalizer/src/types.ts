export interface RawWord { word: string; start: number; end: number; }
export interface Segment { text: string; start: number; end: number; }
export type MappingMethod = "semantic" | "temporal_fallback" | "last_segment_fallback";
export type Rule = "A" | "B" | "C" | "D";

export interface NormalizedWord {
  word: string;
  raw: { start: number; end: number };
  normalized: { start: number; end: number };
  segment_index: number;
  rules_applied: Rule[];
  mapping_method: MappingMethod;
}

export interface NormalizerResult {
  words: NormalizedWord[];
  segments: Segment[];
}
