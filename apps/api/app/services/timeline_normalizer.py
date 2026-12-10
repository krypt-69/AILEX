"""Timeline normalizer — NVL Normalizer Specification v0.1."""
from __future__ import annotations
import re
from typing import Literal

EPS = 1e-9


def tokenize(text: str) -> list:
    """§5.1 — lowercase, regex [a-z0-9]+."""
    return re.findall(r"[a-z0-9]+", text.lower())


def _find_from(tokens: list, target: str, from_idx: int):
    for i in range(from_idx, len(tokens)):
        if tokens[i] == target:
            return i
    return None


def _segment_containing(segments: list, t: float) -> int:
    for i, s in enumerate(segments):
        last = i == len(segments) - 1
        if (s["start"] <= t < s["end"]) or (last and t == s["end"]):
            return i
    return 0 if t < segments[0]["start"] else len(segments) - 1


def semantic_map(words: list, segments: list) -> list:
    """§6.2 — sequential token alignment, tok_pos advanced monotonically."""
    seg_tokens = [tokenize(s["text"]) for s in segments]
    word_tokens = [tokenize(w["word"]) for w in words]

    result = []
    seg_idx = 0
    tok_pos = 0

    for i, wt in enumerate(word_tokens):
        if not wt:
            result.append({
                "segment_index": _segment_containing(segments, words[i]["start"]),
                "mapping_method": "temporal_fallback",
            })
            continue

        found_at = _find_from(seg_tokens[seg_idx], wt[0], tok_pos)
        if found_at is not None:
            result.append({"segment_index": seg_idx, "mapping_method": "semantic"})
            tok_pos = found_at + 1
            continue

        matched = False
        while seg_idx < len(segments) - 1:
            seg_idx += 1
            tok_pos = 0
            f = _find_from(seg_tokens[seg_idx], wt[0], 0)
            if f is not None:
                result.append({"segment_index": seg_idx, "mapping_method": "semantic"})
                tok_pos = f + 1
                matched = True
                break

        if not matched:
            result.append({
                "segment_index": len(segments) - 1,
                "mapping_method": "last_segment_fallback",
            })

    return result


def normalize(words: list, segments: list, script: str) -> dict:
    """§7 — semantic mapping then rules D, A/B, C."""
    mappings = semantic_map(words, segments)
    n = len(words)

    is_last_in_seg = [True] * n
    next_start_in_seg: list = [None] * n

    for i in range(n):
        for j in range(i + 1, n):
            if mappings[j]["segment_index"] == mappings[i]["segment_index"]:
                is_last_in_seg[i] = False
                next_start_in_seg[i] = words[j]["start"]
                break

    out: list = []
    for i in range(n):
        seg_idx = mappings[i]["segment_index"]
        method = mappings[i]["mapping_method"]
        seg = segments[seg_idx] if 0 <= seg_idx < len(segments) else None
        raw_start = words[i]["start"]
        raw_end = words[i]["end"]
        norm_start = raw_start
        norm_end = raw_end
        rules: list = []

        if seg is not None and norm_start < seg["start"] - EPS:
            norm_start = seg["start"]
            rules.append("D")

        if seg is not None and is_last_in_seg[i] and len(segments) > 1:
            if norm_end > seg["end"] + EPS:
                norm_end = seg["end"]
                rules.append("B")
        elif next_start_in_seg[i] is not None:
            if norm_end > next_start_in_seg[i] + EPS:
                norm_end = next_start_in_seg[i]
                rules.append("A")

        out.append({
            "word": words[i]["word"],
            "raw": {"start": raw_start, "end": raw_end},
            "normalized": {"start": norm_start, "end": norm_end},
            "segment_index": seg_idx,
            "rules_applied": rules,
            "mapping_method": method,
        })

    return {"words": out, "segments": segments}
