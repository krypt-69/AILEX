# NVL Normalizer Specification

**Version:** 0.1 — First grounded draft
**Status:** Specification
**Scope:** Post-STT timestamp normalization for NVL lesson packages
**Validated against:** 5 measured cases from `audio-spike-20261205T172659Z` and `rule-b-validation-20261205T181408Z`

---

## 1. Purpose and scope

This specification defines how raw Whisper word and segment timestamps are transformed into reliable timing events that a lesson package can use to drive narration, text, and visual synchronization.

It exists because raw Whisper word timestamps, while generally accurate, contain three classes of defect:

1. **Segment-boundary overlap** — a word's `end` may exceed the next word's `start` when a pause occurs between them.
2. **Early-start leakage** — a word's `start` may fall inside the preceding silence, up to several hundred milliseconds before the word is actually spoken.
3. **Pause-absorbing ends** — the last word of a sentence may absorb the trailing pause into its own duration.

The normalizer's job is to correct (1) and (2) using Whisper's own segment boundaries, to document rather than hide (3), and to produce a deterministic, auditable output that is safe for the timeline engine to consume.

The normalizer does **not** attempt to recover the exact acoustic boundaries of every word. It produces intervals that are correct enough to schedule events reliably and that are traceable to their sources.

---

## 2. What is not in scope

- **TTS generation** — this specification assumes audio has already been generated and Whisper has already produced word and segment output.
- **Pause detection** — audio-level silence detection was used during experimental validation to prove that segment boundaries correspond to real silences. It is not part of the runtime normalizer and shall not be invoked during lesson packaging.
- **Cross-chunk alignment** — chunk-level concatenation (offsets between TTS chunks) is handled by the packaging layer, not the normalizer. See §6.4.
- **Language other than English** — tokenizer rules are English-centric. Other languages require tokenizer extension, deferred to §12.
- **Numeric word handling** — Whisper's normalization of "seventy eight point five" to "78.5" is documented in §11 as a known limitation. The preferred mitigation is at the script-generation stage, not the normalizer.

---

## 3. Inputs

The normalizer accepts three inputs from the packaging layer.

### 3.1 Raw words

An ordered list of word objects, as returned by Whisper's `words` array in `verbose_json` mode:

```json
[
  { "word": "First,",   "start": 0.38, "end": 0.78 },
  { "word": "we",       "start": 0.78, "end": 1.00 },
  { "word": "draw",     "start": 1.00, "end": 1.10 },
  { "word": "the",      "start": 1.10, "end": 1.24 },
  { "word": "circle.",  "start": 1.24, "end": 3.32 },
  { "word": "Then,",    "start": 2.34, "end": 3.54 },
  ...
]
```

The words list is **ordered by start time** and does not overlap except for the defects this specification corrects. The `word` field preserves Whisper's punctuation.

### 3.2 Raw segments

An ordered list of segment objects, from Whisper's `segments` array:

```json
[
  { "text": "First, we draw the circle.", "start": 0.00, "end": 2.84 },
  { "text": "Then, and this is important, we mark the radius.", "start": 2.84, "end": 7.60 }
]
```

Segments are non-overlapping and ordered. There may be as few as one segment for an entire utterance (common for single-sentence narration and for comma-separated clauses — see §11).

### 3.3 Original script

The exact text sent to TTS. Used by the semantic mapping algorithm (§6) when the raw segment text is ambiguous, and preserved in the output for audit.

---

## 4. Outputs

The normalizer produces an ordered list of normalized word objects. Each word retains its original timestamps alongside the normalized ones, so failures can be traced to their source.

### 4.1 Word object schema

```json
{
  "word": "Then,",
  "raw":       { "start": 2.34, "end": 3.54 },
  "normalized": { "start": 2.84, "end": 3.54 },
  "segment_index": 1,
  "rules_applied": ["D"],
  "mapping_method": "semantic"
}
```

Field definitions:

| Field | Type | Meaning |
|---|---|---|
| `word` | string | Whisper's original token, punctuation preserved |
| `raw.start`, `raw.end` | float (s) | Unmodified Whisper timestamps |
| `normalized.start`, `normalized.end` | float (s) | Post-normalization timestamps, used by the timeline engine |
| `segment_index` | int | Zero-based index of the assigned segment |
| `rules_applied` | list of string | One or more of `"A"`, `"B"`, `"C"`, `"D"`. Empty list means no rule changed the timestamps. |
| `mapping_method` | enum | `"semantic"` (confident assignment), `"temporal_fallback"` (matched by time containment — see §8.2), or `"last_segment_fallback"` (matched nothing — see §8.3) |

### 4.2 Segment output

The normalizer also emits the segments it used, unchanged, so downstream consumers do not re-fetch them:

```json
{ "segments": [ { "text": "...", "start": 0.00, "end": 2.84 }, ... ] }
```

### 4.3 Determinism guarantee

Given the same inputs, the normalizer is a pure function. Repeated invocations produce byte-identical outputs.

---

## 5. Tokenizer

The semantic mapping algorithm (§6) operates on tokens, not on raw strings. This section defines the tokenizer exactly, because any divergence between implementations produces non-identical outputs.

### 5.1 Tokenization rules

Given a string `s`:

1. Lowercase `s`.
2. Apply the regex `[a-z0-9]+` and return all matches as the token list.

This is the same tokenizer used throughout the experimental validation and matches the tokenizer used for the semantic-match ratio in the audio-spike reports.

### 5.2 Examples

| Input | Tokens |
|---|---|
| `"Then,"` | `["then"]` |
| `"circle."` | `["circle"]` |
| `"78.5"` | `["78", "5"]` |
| `"don't"` | `["don", "t"]` |
| `"O-S-P-F"` | `["o", "s", "p", "f"]` |
| `"OSPF"` | `["ospf"]` |
| `"π"` | `[]` |
| `"r"` | `["r"]` |

### 5.3 Empty token lists

A word whose token list is empty (e.g. `"π"`, `"—"`) participates in temporal assignment only. See §8.2.

---

## 6. Semantic mapping

The core of the normalizer. Its purpose is to assign each raw word to the correct segment, because Whisper's segment boundaries and its word timings are not always consistent (word starts can fall outside the segment they belong to).

### 6.1 Why not temporal mapping

The naive approach — assign each word to the segment whose `[start, end)` range contains the word's `start` — fails in a specific, measured case:

```
Segment 0: "First, we draw the circle."                (0.00 – 2.84)
Segment 1: "Then, and this is important, ..."          (2.84 – 7.60)

Word "Then,"   raw start = 2.34   ← falls inside segment 0, semantically belongs to 1
Word "Its"     raw start = 2.50   ← falls inside segment 0, semantically belongs to 1
```

This defect is not rare. It appeared in 2 of 4 measured cases (§10). Temporal mapping produces rule misapplication and measurably wrong timings; the magnitude is on the order of 0.5 s per affected word.

### 6.2 Semantic mapping algorithm

Given a word list `W` (ordered) and a segment list `S` (ordered):

```
seg_idx  ← 0
tok_pos  ← 0                         # next unconsumed token position within current segment

for i in 0 .. len(W) - 1:
    w_tokens ← tokenize(W[i].word)

    if w_tokens is empty:
        # §5.3 — no tokens to match; assign by time
        W[i].mapping_method ← "temporal_fallback"
        W[i].segment_index  ← segment_containing(W[i].start)
        continue

    # Try to match w_tokens[0] in remaining tokens of current segment
    found_at ← find_first(seg_tokens[seg_idx], w_tokens[0], from=tok_pos)

    if found_at is not None:
        W[i].segment_index  ← seg_idx
        W[i].mapping_method ← "semantic"
        tok_pos ← found_at + 1
        continue

    # Advance to the next segment and try again
    matched ← false
    while seg_idx < len(S) - 1:
        seg_idx ← seg_idx + 1
        tok_pos ← 0
        found_at ← find_first(seg_tokens[seg_idx], w_tokens[0], from=0)
        if found_at is not None:
            W[i].segment_index  ← seg_idx
            W[i].mapping_method ← "semantic"
            tok_pos ← found_at + 1
            matched ← true
            break

    if not matched:
        W[i].mapping_method ← "last_segment_fallback"
        W[i].segment_index  ← len(S) - 1

return W
```

### 6.3 Reference implementations must match exactly

The Python and TypeScript implementations must be token-for-token equivalent. Any divergence — including tokenizer difference, off-by-one in `tok_pos`, or a different `find_first` tie-break — is a bug, not an acceptable variation. Regression tests (§10) run against the same expected output on both.

### 6.4 Repeated words

The `tok_pos` advance is what makes repeated words work correctly. For `"the circle has radius r. Its area is pi times r squared."`:

- The first `r` consumes the token position where `r` appears in segment 0.
- The second `r` consumes the position where `r` appears in segment 1.
- Neither word ambiguously matches the other's position.

If `tok_pos` were reset to 0 on every iteration, both `r`s would match the first segment. The spec forbids that. Every implementation must advance `tok_pos` monotonically within a segment.

### 6.5 Cross-chunk concatenation

When TTS narration is chunked at ~200 characters (§12 — deferred but pre-designed here), the alignment happens per-chunk, and each chunk's normalized words are concatenated with a time offset applied. Semantic mapping is per-chunk, not global. The offset is applied **after** normalization:

```
for chunk_i in chunks:
    normalize(whisper_result[chunk_i])
    apply_offset(normalized_words, cumulative_duration[0..chunk_i - 1])
```

This guarantees that a segmentation defect in chunk 3 cannot corrupt normalization in chunks 0–2.

---

## 7. Normalization rules

After segment assignment (§6), each word's timestamps are corrected by applying rules in fixed order. Rule order matters; each rule is applied to its word independently.

### 7.1 Rule D — Start snap

**Condition:** `word.normalized.start < assigned_segment.start`

**Action:** `word.normalized.start ← assigned_segment.start`

**Purpose:** Correct early-start leakage where Whisper pulled a word's start into the preceding pause.

**Evidence:** Measured in `reference` (`Then,` raw start 2.34, segment 1 start 2.84, corrected to 2.84) and in `technical` (two `Its` words, each leaked ~0.5 s into the preceding silence and corrected to segment boundaries 3.00 and 7.04).

**Rationale for using `segment.start` rather than detected-pause boundaries:** pause boundaries are noisy at the millisecond level. Segment starts are more reliable because Whisper splits segments *at* pauses by design. Rule D does not ask *where the silence ends*; it asks *where the segment containing this word begins*, which is a lower-variance signal.

### 7.2 Rule A — End cap within segment

**Condition:** Word is **not** the last word of its assigned segment.

**Action:** `word.normalized.end ← min(word.normalized.end, next_word.start)`

Where `next_word` is the next word **in the same segment**. If the next word in the segment does not exist (i.e. the word is the last), Rule B applies instead.

**Purpose:** Eliminate overlaps between adjacent words.

**Evidence:** Measured in `reference` and `technical`, where the second word of each cross-segment pair leaked into the first's end. After Rule A, overlap count went from 1 → 0 and 2 → 0 respectively.

### 7.3 Rule B — End cap at segment boundary

**Condition:** Word **is** the last word of its assigned segment.

**Action:** `word.normalized.end ← min(word.normalized.end, assigned_segment.end)`

**Purpose:** Prevent the last word of a sentence from extending into the following silence, which would otherwise delay the segment boundary's availability to the timeline engine.

**Evidence:** Measured in `multi_sentence` (`circle.` and `triangle.` both had raw ends extending ~0.48 s past their segment ends, corrected). Measured in `reference` (`circle.`, `radius.`). Measured in `technical` (`r.`, `squared.`).

### 7.4 Rule C — Fallback for single-segment utterances

**Condition:** The utterance was assigned a single segment (or the segment contains the entire word range), so Rule B has no meaningful boundary to enforce.

**Action:** Apply Rule A only. Rule D still applies if the single segment's start is later than a word's start (rare but possible).

**Purpose:** Degrade gracefully when Whisper did not split segments. In this case, the normalizer cannot resolve pause-absorbing ends and must document rather than invent precision.

**Evidence:** Measured in `commas_only` — 6 detected real silences, 1 segment, 13 words. Rule A applied; all 13 words unchanged; overlap count 0 → 0. The absence of segments did not degrade the result, because there was no overlap for Rule A to fix.

### 7.5 Rule ordering and interaction

Rules must be applied in this fixed order:

1. Semantic mapping (§6)
2. Rule D (start snap)
3. Rule A or Rule B (end cap, mutually exclusive based on segment position)
4. Rule C (fallback, only if Rule A/B is inapplicable)

A word may have zero, one, or two rules applied. Examples:

| Word | Segment context | Rules applied |
|---|---|---|
| Interior word, no defects | Segment has ≥ 2 words, no overlap | `[]` |
| Last word of segment, end leaked | Segment has ≥ 1 word | `["B"]` |
| First word of segment, start leaked | Segment has ≥ 2 words | `["D"]` |
| First word of single-word segment, start leaked, end leaked | Segment has 1 word | `["D", "B"]` |
| Interior word, end overlaps next | Segment has ≥ 2 words | `["A"]` |

---

## 8. Fallback handling

### 8.1 Time-fallback for empty tokens

Words whose token list is empty (§5.3) are assigned to the segment whose `[start, end)` range contains `word.start`, and marked `mapping_method: "temporal_fallback"`. This is the only case where temporal assignment is permitted.

### 8.2 Semantic-mismatch fallback

If a word's first token does not appear anywhere in the remaining tokens of its assigned segment or any later segment, the word is assigned to the last segment and marked `mapping_method: "last_segment_fallback"`.

**Example:** Script says "seventy eight point five" but Whisper returns `"78.5"`. The token `"78"` does not appear in any segment's token list (segments contain `"seventy"`, `"eight"`, etc. — no, wait, actually segments are Whisper output too, so they contain `"78.5"` as well. See §11 for the real numeric issue).

The real case of semantic mismatch is: script says "the derivative of x" but Whisper transcribes "the derivative of X" and treats it as a separate token. Rare, but the fallback must exist.

### 8.3 Fallback audit trail

Every fallback is recorded in the output's `mapping_method` field. A package with many `temporal_fallback` or `last_segment_fallback` entries should be flagged during packaging validation as lower-confidence, and the timeline engine may exclude it from strict scheduling modes (see §12 — future work).

---

## 9. Worked example — `reference` case

Input from `rule-b-validation-20261205T181408Z`:

```
Script:    "First, we draw the circle. Then, and this is important, we mark the radius."
Segments:  [
             { "text": "First, we draw the circle.", "start": 0.00, "end": 2.84 },
             { "text": "Then, and this is important, we mark the radius.", "start": 2.84, "end": 7.60 }
           ]
Words:     [ {"First," 0.38 0.78}, {"we" 0.78 1.00}, {"draw" 1.00 1.10},
             {"the" 1.10 1.24}, {"circle." 1.24 3.32}, {"Then," 2.34 3.54},
             {"and" 3.54 4.22}, {"this" 4.22 4.42}, {"is" 4.42 4.54},
             {"important," 4.54 5.62}, {"we" 5.62 6.10}, {"mark" 6.10 6.46},
             {"the" 6.46 6.62}, {"radius." 6.62 7.68} ]
```

Semantic mapping:

| Word | Segment | Method |
|---|---|---|
| First, | 0 | semantic |
| we | 0 | semantic |
| draw | 0 | semantic |
| the | 0 | semantic |
| circle. | 0 | semantic |
| Then, | 1 | semantic |
| and | 1 | semantic |
| this | 1 | semantic |
| is | 1 | semantic |
| important, | 1 | semantic |
| we | 1 | semantic |
| mark | 1 | semantic |
| the | 1 | semantic |
| radius. | 1 | semantic |

Rule application (only changed words shown):

| Word | Rule | Raw | Normalized |
|---|---|---|---|
| circle. | B | 1.24 – 3.32 | 1.24 – 2.84 |
| Then, | D | 2.34 – 3.54 | 2.84 – 3.54 |
| radius. | B | 6.62 – 7.68 | 6.62 – 7.60 |

Overlap count before: 1 (`circle.` end 3.32 > `Then,` start 2.34). After: 0.

Observed-vs-normalized divergence for `Then,`: raw `2.34–3.54` is 1.20 s in duration; normalized `2.84–3.54` is 0.70 s. The 0.50 s difference is the leaked silence, correctly removed.

---

## 10. Validation status

The specification is validated against five measured cases. Every segment boundary in every case with ≥ 2 segments fell inside a detected real silence (5/5 boundaries confirmed). Every overlap was eliminated by the rules (3 raw overlaps → 0 normalized across the rule-b validation set).

| Case | Segments | Overlaps raw → norm | Words changed | Notes |
|---|---|---|---|---|
| `multi_sentence` | 3 | 0 → 0 | 2 (Rule B) | Confirms Rule B on multiple clean segments |
| `commas_only` | 1 | 0 → 0 | 0 | Confirms Rule C when no segments exist |
| `reference` | 2 | 1 → 0 | 3 (Rule B ×2, D ×1) | Confirms Rule D correction of `Then,` |
| `technical` | 3 | 2 → 0 | 4 (Rule A ×2, B ×2, D ×2) | Confirms Rule A and Rule D interaction |
| `[numbers]` (from spike) | — | — | — | Not validated for semantic mapping; numeric-word issue documented §11 |

Regression tests shall assert the exact normalized output for each of these four cases, as recorded in `rule-b-validation-20261205T181408Z/report.json`.

### 10.1 What validation does not cover

- **Numeric and technical-content divergence** — the `[numbers]` case from the earlier spike shows that Whisper's "78.5" token does not match the script's "seventy eight point five". The semantic mapping algorithm correctly attaches the numeric word (tokens present in segment text as `"78"`, `"5"`), but the script-side matching is bypassed. The mitigation is at the script-generation stage (§11).
- **Non-English speech** — tokenizer is English-centric.
- **Speaker changes within one segment** — no handling.
- **Very long segments (>60 s)** — untested; token-alignment cost grows linearly.
- **Repeated identical clauses** — untested; the `tok_pos` advance is designed to handle it, but not measured.

---

## 11. Known limitations

### 11.1 Numeric words must be handled at the script stage

Whisper normalizes spoken numerals to digits: "seventy eight point five" is transcribed as `78.5`. The semantic-mapping algorithm cannot find `"seventy"` in the segment text — because the segment text contains `"78.5"`. The mapping still succeeds (the word is attached by temporal fallback or by matching `"78"` in the segment), but the AI-generated script that produced the narration must **write numbers as digits** to avoid the ambiguity entirely.

**Required pipeline change:** the lesson-generation prompt must instruct the model: *"Write all numbers as digits (5, 60, 78.5), never as words."*

This is a script-generation obligation, not a normalizer obligation. The normalizer documents the issue but cannot resolve it.

### 11.2 Pause-absorbing ends are documented, not corrected

The last word of a sentence often absorbs the trailing pause. Example: `circle.` has normalized end 2.84, but the actual speech ends closer to 1.7. A "Rule E" was considered — capping `end` at the start of the detected real pause — but rejected because pause-start boundaries are noisy at the tens-of-milliseconds level and would clip real syllables.

**Consequence:** the timeline engine may see an event fired at `word.end = 2.84` when the actual word finished 1 s earlier. For most events (content reveals, highlights) this is cosmetically insignificant. For pause-sensitive events (fade out during silence), the timeline engine must consult segment boundaries — which *do* correspond to real silences — rather than word ends.

### 11.3 Single-segment utterances cannot have structural anchors

When Whisper returns one segment for an entire utterance (as observed in `commas_only`, and in most single-sentence TTS chunks), there is no segment boundary for the timeline engine to hang a clause transition on. Clause anchors must be derived from script punctuation in this case, at the packaging layer. The normalizer does not attempt to synthesize segment boundaries.

### 11.4 Cold start on STT is real and costs ~10 s

Not a normalizer issue, but relevant to pipeline timing. Measured: a fresh STT call after model eviction took 11.05 s, versus ~1 s when warm. Mitigation: warm-up call at FastAPI startup.

---

## 12. Deferred

The following items are recognized as future work and are explicitly excluded from v0.1.

| Item | Status | Reason |
|---|---|---|
| Rule E (pause-based end cap) | Deferred | Pause boundaries too noisy at word-level precision |
| Non-English tokenizer | Deferred | English-centric v0.1 |
| Phoneme-level alignment (whisperX / MFA) | Deferred | Groq Whisper quality sufficient for v0.1 |
| Multi-speaker segments | Deferred | No current use case |
| Numeric-aware matching in semantic mapping | Deferred | Script-generation obligation, see §11.1 |
| Segment synthesis from script punctuation | Deferred | Packaging-layer responsibility, not normalizer |
| Confidence scoring per word | Deferred | Would require Whisper to expose per-word logprobs (not available via Groq API) |

---

## 13. Version history

| Version | Date | Notes |
|---|---|---|
| 0.1 | 2026-12-05 | First grounded draft. Validated against 4 measured cases. Rules A/B/C/D defined. Semantic mapping algorithm specified. |

---

## 14. Reference data

The following artifacts are the source of truth for this specification's claims. They must be preserved and used as regression-test fixtures.

- `apps/api/reports/audio-spike-20261205T172659Z/` — the initial audio spike (5 sentences, raw word timestamps).
- `apps/api/reports/audio-spike-20261205T172659Z/segment-diagnostic.json` — the segment diagnostic (segment boundaries vs word boundaries).
- `apps/api/reports/rule-b-validation-20261205T181408Z/` — the Rule B validation (4 cases, segment boundaries checked against detected pauses).
- `apps/api/reports/rule-b-validation-20261205T181408Z/report.json` — the raw data including raw words, raw segments, and normalized words for each case.
- `apps/api/scripts/rule_b_validation.py` — the validation harness (source of `detect_pauses` reference implementation).
- `apps/api/scripts/mapping_diagnostic.py` — the offline mapping comparison (source of the semantic-mapping reference implementation).