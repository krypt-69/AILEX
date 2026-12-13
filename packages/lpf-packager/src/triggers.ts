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

// ─────────────────────────────────────────────────────────────
// Token normalization
//   - Unicode hyphens/dashes → space
//   - Standardize apostrophes → ASCII '
//   - Strip trailing possessive 's from tokens (length > 3)
//   - Strip any remaining apostrophes
// ─────────────────────────────────────────────────────────────
export function normalizeTokens(text: string): string[] {
  let s = text.toLowerCase();
  // U+2010 hyphen, U+2011 non-breaking hyphen, U+2012 figure dash,
  // U+2013 en dash, U+2014 em dash, U+2212 minus, U+00AD soft hyphen
  s = s.replace(/[\u2010\u2011\u2012\u2013\u2014\u2212\u00AD]/g, " ");
  // U+2018, U+2019 → ASCII apostrophe
  s = s.replace(/[\u2018\u2019]/g, "'");
  const raw = s.match(/[a-z0-9']+/g) ?? [];
  return raw.map(tok => {
    // Strip trailing possessive 's
    if (tok.endsWith("'s") && tok.length > 3) return tok.slice(0, -2);
    return tok.replace(/'/g, "");
  }).filter(tok => tok.length > 0);
}

// ─────────────────────────────────────────────────────────────
// Fuzzy token match quality
//   1.00 = exact
//   0.90 = singular/plural (one extra 's')
//   0.85 = singular/plural with 'es'
//   0.75 = edit distance 1 for tokens >= 5 chars
//   0.00 = no match
// ─────────────────────────────────────────────────────────────
function editDist1(a: string, b: string): boolean {
  if (a === b) return false;  // exact case handled upstream
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length < 5 || b.length < 5) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (edits > 0) return false;
    edits++;
    if (a.length > b.length) i++;
    else if (a.length < b.length) j++;
    else { i++; j++; }
  }
  if (i < a.length || j < b.length) edits++;
  return edits === 1;
}

function matchQuality(a: string, b: string): number {
  if (a === b) return 1.0;
  if (a + "s" === b) return 0.9;
  if (b + "s" === a) return 0.9;
  if (a + "es" === b) return 0.85;
  if (b + "es" === a) return 0.85;
  if (editDist1(a, b)) return 0.75;
  return 0;
}

// ─────────────────────────────────────────────────────────────
// DP alignment with fuzzy matching
//   Returns list of [nar_idx, whi_idx, quality] for aligned pairs
//   Substitutions with q>0 are counted as matches (weighted cost 1-q)
//   Deletions/insertions have cost 1
// ─────────────────────────────────────────────────────────────
function alignDPFuzzy(a: string[], b: string[]): Array<[number, number, number]> {
  const m = a.length, n = b.length;
  const dp: number[][] = Array(m + 1).fill(0).map(() => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const q = matchQuality(a[i - 1], b[j - 1]);
      const delete_cost = dp[i - 1][j] + 1;
      const insert_cost = dp[i][j - 1] + 1;
      if (q > 0) {
        const sub_cost = dp[i - 1][j - 1] + (1 - q);
        dp[i][j] = Math.min(sub_cost, delete_cost, insert_cost);
      } else {
        dp[i][j] = Math.min(delete_cost, insert_cost);
      }
    }
  }
  // Backtrace (prefer match > delete > insert)
  const pairs: Array<[number, number, number]> = [];
  let i = m, j = n;
  while (i > 0 && j > 0) {
    const q = matchQuality(a[i - 1], b[j - 1]);
    if (q > 0) {
      const sub_cost = dp[i - 1][j - 1] + (1 - q);
      if (Math.abs(dp[i][j] - sub_cost) < 1e-9) {
        pairs.push([i - 1, j - 1, q]);
        i--; j--;
        continue;
      }
    }
    const del = dp[i - 1][j] + 1;
    const ins = dp[i][j - 1] + 1;
    if (Math.abs(dp[i][j] - del) < 1e-9) i--;
    else j--;
  }
  return pairs.reverse();
}

export function resolveTrigger(
  trigger: Trigger,
  words: NormalizedWord[],
  segments: Segment[],
  context?: TriggerContext,
  fallback_s?: number,
): number {
  if ("phrase" in trigger) {
    if (!context) {
      throw new Error(`phrase trigger requires context.script; none provided`);
    }
    const span = resolvePhraseAnchor(trigger, context.script);
    if (!span.ok) {
      if (typeof fallback_s === "number" && fallback_s >= 0) {
        console.warn(`[packager] phrase "${trigger.phrase}" failed (${span.reason}); using fallback ${fallback_s.toFixed(2)}s`);
        return fallback_s;
      }
      throw new Error(`phrase trigger failed: ${span.reason}`);
    }
    const audio = resolveAudioInterval(span.start_token, span.end_token, context.script, words);
    if (!audio.ok) {
      if (typeof fallback_s === "number" && fallback_s >= 0) {
        console.warn(`[packager] audio alignment failed (${audio.reason}); using fallback ${fallback_s.toFixed(2)}s`);
        return fallback_s;
      }
      throw new Error(`audio alignment failed: ${audio.reason}`);
    }
    return audio.at_s;
  }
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

    // Strategy 6: word is neither in STT nor in the script.
    // If the packager provided a fallback timestamp, use it (with a warning)
    // so a single bad trigger doesn't kill the whole lesson.
    if (typeof fallback_s === "number" && fallback_s >= 0) {
      console.warn(
        `[packager] word "${trigger.word}" occ=${trigger.occurrence} ` +
        `not in STT and not in script; using fallback at ${fallback_s.toFixed(2)}s`,
      );
      return fallback_s;
    }
    throw new Error(
      `word trigger not resolved: word="${trigger.word}" occurrence=${trigger.occurrence} ` +
      `(found ${count} match(es) in STT, not found in script either)`,
    );
  }

  if ("segment" in trigger) {
    if (trigger.segment < 0 || trigger.segment >= segments.length) {
      if (typeof fallback_s === "number" && fallback_s >= 0) {
        console.warn(
          `[packager] segment ${trigger.segment} out of range (have ${segments.length}); ` +
          `using fallback at ${fallback_s.toFixed(2)}s`,
        );
        return fallback_s;
      }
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

// ─────────────────────────────────────────────────────────────
// Phrase trigger resolution — 2 stages
//   Stage 1 (text):   phrase in narration → token span
//   Stage 2 (audio):  token span + whisper words → [at_s, end_s]
// ─────────────────────────────────────────────────────────────

export interface PhraseSpanResult {
  ok: true;
  start_token: number;
  end_token: number;
}
export interface PhraseSpanFail {
  ok: false;
  reason: string;
}

export function resolvePhraseAnchor(
  trigger: { phrase: string; preceding_phrase?: string; occurrence?: number },
  narration: string,
): PhraseSpanResult | PhraseSpanFail {
  const tokens = normalizeTokens(narration);
  const phrase_tokens = normalizeTokens(trigger.phrase);
  if (phrase_tokens.length === 0) return { ok: false, reason: "empty phrase" };

  const matches: number[] = [];
  for (let i = 0; i <= tokens.length - phrase_tokens.length; i++) {
    let ok = true;
    for (let j = 0; j < phrase_tokens.length; j++) {
      if (tokens[i + j] !== phrase_tokens[j]) { ok = false; break; }
    }
    if (ok) matches.push(i);
  }
  if (matches.length === 0) return { ok: false, reason: "phrase not in narration" };

  let filtered = matches;
  if (trigger.preceding_phrase) {
    const pre_tokens = normalizeTokens(trigger.preceding_phrase);
    filtered = matches.filter(start => {
      if (start < pre_tokens.length) return false;
      for (let j = 0; j < pre_tokens.length; j++) {
        if (tokens[start - pre_tokens.length + j] !== pre_tokens[j]) return false;
      }
      return true;
    });
    if (filtered.length === 0) return { ok: false, reason: "no match with preceding_phrase" };
  }

  if (filtered.length > 1) {
    // Ambiguous: reject unless caller explicitly disambiguates with `occurrence`.
    if (trigger.occurrence === undefined) {
      return {
        ok: false,
        reason: `${filtered.length} matches and no occurrence specified — cannot disambiguate`,
      };
    }
    const occ = trigger.occurrence;
    if (occ < 1 || occ > filtered.length) {
      return { ok: false, reason: `${filtered.length} matches, occurrence ${occ} out of range` };
    }
    const start = filtered[occ - 1];
    return { ok: true, start_token: start, end_token: start + phrase_tokens.length - 1 };
  }

  const start = filtered[0];
  return { ok: true, start_token: start, end_token: start + phrase_tokens.length - 1 };
}

export interface AudioIntervalResult {
  ok: true;
  at_s: number;
  end_s: number;
}
export interface AudioIntervalFail {
  ok: false;
  reason: string;
}

export function resolveAudioInterval(
  start_token: number,
  end_token: number,
  narration: string,
  words: NormalizedWord[],
): AudioIntervalResult | AudioIntervalFail {
  const nar_tokens = normalizeTokens(narration);

  if (start_token < 0 || end_token >= nar_tokens.length || start_token > end_token) {
    return {
      ok: false,
      reason: `token span [${start_token}..${end_token}] out of range for ${nar_tokens.length} narration tokens`,
    };
  }

  // Build flattened whisper token list with timestamps
  interface WT { token: string; start: number; end: number; }
  const wt: WT[] = [];
  for (const w of words) {
    const toks = normalizeTokens(w.word);
    for (const tok of toks) {
      wt.push({ token: tok, start: w.normalized.start, end: w.normalized.end });
    }
  }
  if (wt.length === 0) return { ok: false, reason: "no whisper tokens" };
  const whi_tokens = wt.map(x => x.token);

  // DP alignment
  const pairs = alignDPFuzzy(nar_tokens, whi_tokens);

  // Map narration index → whisper index + quality
  const nar_to_whi = new Map<number, number>();
  const nar_to_q = new Map<number, number>();
  for (const [n, w, q] of pairs) {
    nar_to_whi.set(n, w);
    nar_to_q.set(n, q);
  }

  // Collect matched whisper indices for the phrase span [start..end]
  const matched_whi: number[] = [];
  let quality_sum = 0;
  for (let i = start_token; i <= end_token; i++) {
    if (nar_to_whi.has(i)) {
      matched_whi.push(nar_to_whi.get(i)!);
      quality_sum += nar_to_q.get(i)!;
    }
  }

  const phrase_len = end_token - start_token + 1;
  const coverage = matched_whi.length / phrase_len;
  const avg_quality = matched_whi.length > 0 ? quality_sum / matched_whi.length : 0;

  if (matched_whi.length === 0) {
    return { ok: false, reason: `0/${phrase_len} tokens matched` };
  }
  if (phrase_len >= 2 && matched_whi.length < 2) {
    return { ok: false, reason: `only ${matched_whi.length}/${phrase_len} tokens matched (need ≥2 for phrase length ≥2)` };
  }
  if (coverage < 0.66) {
    return {
      ok: false,
      reason: `low coverage ${(coverage * 100).toFixed(0)}% (${matched_whi.length}/${phrase_len} tokens matched)`,
    };
  }
  if (avg_quality < 0.7) {
    return { ok: false, reason: `low avg match quality ${avg_quality.toFixed(2)} (need ≥0.70)` };
  }

  // Monotonicity
  for (let k = 1; k < matched_whi.length; k++) {
    if (matched_whi[k] <= matched_whi[k - 1]) {
      return { ok: false, reason: `non-monotonic alignment at token ${start_token + k}` };
    }
  }

  const first = wt[matched_whi[0]];
  const last = wt[matched_whi[matched_whi.length - 1]];
  return { ok: true, at_s: first.start, end_s: last.end };
}
