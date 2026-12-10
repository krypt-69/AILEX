import type { NormalizedWord, Segment } from "@ailex/timeline-normalizer";
import { tokenize } from "@ailex/timeline-normalizer";
import type { Trigger } from "./types.js";

/**
 * Context needed for fallback resolution when a trigger word isn't found in
 * STT output. The script lets us compute a proportional position; the audio
 * duration converts that proportion to seconds.
 */
export interface TriggerContext {
  script: string;
  audio_duration_s: number;
}

/**
 * Search for the Nth occurrence of `word` inside `script` (case-insensitive).
 * Returns character offset of the match's start, or -1 if not found.
 */
function findInScript(script: string, word: string, occurrence: number): number {
  const lower_script = script.toLowerCase();
  const target = word.toLowerCase();
  let count = 0;
  let pos = 0;
  while (pos < lower_script.length) {
    const idx = lower_script.indexOf(target, pos);
    if (idx === -1) return -1;
    count += 1;
    if (count === occurrence) return idx;
    pos = idx + target.length;
  }
  return -1;
}

/**
 * Look for a sequence of single-letter words whose concatenation equals
 * `target`. Handles the case where STT transcribed an acronym like "AES"
 * as three separate words: "A E S".
 */
function findLetterSequence(
  words: NormalizedWord[],
  target: string,
  occurrence: number,
): { start: number; end: number } | null {
  if (target.length < 2 || target.length > 8) return null;
  const letters = target.split("");
  let found = 0;
  for (let i = 0; i <= words.length - letters.length; i++) {
    let match = true;
    for (let j = 0; j < letters.length; j++) {
      const wt = tokenize(words[i + j].word);
      if (wt.length !== 1 || wt[0] !== letters[j]) {
        match = false;
        break;
      }
    }
    if (match) {
      found += 1;
      if (found === occurrence) {
        return {
          start: words[i].normalized.start,
          end: words[i + letters.length - 1].normalized.end,
        };
      }
    }
  }
  return null;
}

/**
 * Resolve a trigger to a chunk-local timestamp (seconds from this section's
 * audio start). The packager adds the section offset afterwards.
 *
 * Strategies, tried in order:
 *  1. at_s:     absolute section-local time (no resolution needed)
 *  2. segment:  segment boundary lookup
 *  3. word:     exact token match in STT
 *  4. word:     letters-as-words sequence (e.g. "aes" → "A E S")
 *  5. word:     proportional fallback based on script character position
 *  6. word:     throw if word isn't even in the script text
 */
export function resolveTrigger(
  trigger: Trigger,
  words: NormalizedWord[],
  segments: Segment[],
  context?: TriggerContext,
): number {
  if ("at_s" in trigger) {
    if (trigger.at_s < 0) {
      throw new Error(`at_s trigger must be non-negative, got ${trigger.at_s}`);
    }
    return trigger.at_s;
  }

  if ("word" in trigger) {
    const target_tokens = tokenize(trigger.word);
    if (target_tokens.length === 0) {
      throw new Error(
        `word trigger has no tokens after stripping punctuation: ${JSON.stringify(trigger)}`,
      );
    }
    const target = target_tokens[0];
    if (trigger.occurrence < 1) {
      throw new Error(`word trigger occurrence must be >= 1, got ${trigger.occurrence}`);
    }

    // Strategy 3: exact match
    let count = 0;
    for (const w of words) {
      const wt = tokenize(w.word);
      if (wt.length === 0 || wt[0] !== target) continue;
      count += 1;
      if (count === trigger.occurrence) {
        return trigger.anchor === "start" ? w.normalized.start : w.normalized.end;
      }
    }

    // Strategy 4: letters-as-words (acronyms split by STT)
    const seq = findLetterSequence(words, target, trigger.occurrence);
    if (seq) {
      console.warn(
        `[packager] word "${trigger.word}" matched via letters-as-words ` +
        `(${seq.start.toFixed(2)}–${seq.end.toFixed(2)}s)`,
      );
      return trigger.anchor === "start" ? seq.start : seq.end;
    }

    // Strategy 5: proportional fallback from script position
    if (context) {
      const char_offset = findInScript(context.script, trigger.word, trigger.occurrence);
      if (char_offset >= 0) {
        const proportion = char_offset / Math.max(1, context.script.length);
        const t = proportion * context.audio_duration_s;
        console.warn(
          `[packager] word "${trigger.word}" occ=${trigger.occurrence} not in STT; ` +
          `proportional fallback at ${t.toFixed(2)}s (${(proportion * 100).toFixed(0)}% through narration)`,
        );
        return t;
      }
    }

    // Strategy 6: word is neither in STT nor in the script — genuine data error
    throw new Error(
      `word trigger not resolved: word="${trigger.word}" occurrence=${trigger.occurrence} ` +
      `(found ${count} match(es) in STT, not found in script either)`,
    );
  }

  if ("segment" in trigger) {
    if (trigger.segment < 0 || trigger.segment >= segments.length) {
      throw new Error(
        `segment trigger out of range: index=${trigger.segment}, ` +
        `available=${segments.length}`,
      );
    }
    const seg = segments[trigger.segment];
    return trigger.anchor === "start" ? seg.start : seg.end;
  }

  const exhaustive: never = trigger;
  throw new Error(`unknown trigger: ${JSON.stringify(exhaustive)}`);
}
