"""Offline word-to-segment mapping comparison.

Loads the latest rule-b-validation report and compares:
  - temporal mapping (segment.start <= word.start < segment.end)  — current
  - semantic mapping (sequential token alignment against segment text)  — proposed

Shows per-word: which segment each mapping assigns, what rule fires,
what norm_end results. No API calls, no TTS, no STT.
"""
import glob, json, re
from pathlib import Path

REPORTS = Path("/opt/ailex/apps/api/reports")


def tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def map_temporal(words: list[dict], segments: list[dict]) -> None:
    for w in words:
        w["seg_temporal"] = None
        for i, s in enumerate(segments):
            last = i == len(segments) - 1
            inside = s["start"] <= w["start"] < s["end"] or (last and w["start"] == s["end"])
            if inside:
                w["seg_temporal"] = i
                break
        if w["seg_temporal"] is None:
            w["seg_temporal"] = 0 if w["start"] < segments[0]["start"] else len(segments) - 1


def map_semantic(words: list[dict], segments: list[dict]) -> None:
    """Sequential token alignment: consume each segment's tokens in order.
    A word is assigned to the current segment if its first token matches one
    of the remaining tokens in that segment; otherwise advance to the next
    segment. Falls back to the last segment if a word matches none."""
    seg_toks = [tokens(s["text"]) for s in segments]
    word_toks = [tokens(w["word"]) for w in words]

    seg_idx = 0
    tok_in_seg = 0

    for w_i, wt in enumerate(word_toks):
        if not wt:
            words[w_i]["seg_semantic"] = seg_idx
            continue

        # Find first token of word in remaining tokens of current segment
        matched_at = None
        for off in range(tok_in_seg, len(seg_toks[seg_idx])):
            if seg_toks[seg_idx][off] == wt[0]:
                matched_at = off
                break

        if matched_at is not None:
            words[w_i]["seg_semantic"] = seg_idx
            tok_in_seg = matched_at + 1
            continue

        # Advance to next segment and try again
        found = False
        while seg_idx < len(segments) - 1:
            seg_idx += 1
            tok_in_seg = 0
            for off in range(len(seg_toks[seg_idx])):
                if seg_toks[seg_idx][off] == wt[0]:
                    matched_at = off
                    break
            if matched_at is not None:
                words[w_i]["seg_semantic"] = seg_idx
                tok_in_seg = matched_at + 1
                found = True
                break
        if not found:
            words[w_i]["seg_semantic"] = seg_idx  # last segment


def apply_rules(words: list[dict], segments: list[dict], seg_key: str) -> None:
    """Fill w[out_key] using the given mapping. Rules A/B/C as before."""
    for i, w in enumerate(words):
        seg_id = w[seg_key]
        seg = segments[seg_id] if 0 <= seg_id < len(segments) else None
        next_start = None
        is_last_in_seg = True
        for j in range(i + 1, len(words)):
            if words[j][seg_key] == seg_id:
                is_last_in_seg = False
                next_start = words[j]["start"]
                break
        raw = w["end"]
        if is_last_in_seg and seg is not None:
            norm = min(raw, seg["end"]); rule = "B"
        elif next_start is not None:
            norm = min(raw, next_start); rule = "A"
        else:
            norm = raw; rule = "C"
        w[f"norm_end_{seg_key.split('_')[-1]}"] = round(norm, 3)
        w[f"rule_{seg_key.split('_')[-1]}"] = rule


def main() -> None:
    dirs = sorted(glob.glob(str(REPORTS / "rule-b-validation-*")), key=lambda p: Path(p).stat().st_mtime)
    if not dirs:
        raise SystemExit("no rule-b-validation-* dir found")
    src = Path(dirs[-1]) / "report.json"
    print(f"report: {src}\n")

    data = json.loads(src.read_text())
    for case in data["cases"]:
        if "error" in case:
            continue
        words = [dict(w) for w in case["words"]]
        segments = case["segments"]
        if not words or not segments:
            continue

        map_temporal(words, segments)
        map_semantic(words, segments)
        apply_rules(words, segments, "seg_temporal")
        apply_rules(words, segments, "seg_semantic")

        print(f"=== [{case['id']}] {case['script']}")
        print(f"  segments: {len(segments)}")

        # Show only words where the two mappings diverge OR any rule fired
        showed_header = False
        for w in words:
            temporal_differs = w["seg_temporal"] != w["seg_semantic"]
            rule_temporal = w.get("rule_temporal")
            rule_semantic = w.get("rule_semantic")
            norm_temporal = w.get("norm_end_temporal")
            norm_semantic = w.get("norm_end_semantic")
            norm_differs = abs(norm_temporal - norm_semantic) > 0.01

            if not (temporal_differs or norm_differs):
                continue
            if not showed_header:
                print(f"  {'word':<16} {'start':>6} {'raw_end':>8} "
                      f"{'seg_t':>6} {'seg_s':>6} {'rule_t':>7} {'rule_s':>7} "
                      f"{'norm_t':>8} {'norm_s':>8} {'Δnorm':>7}")
                showed_header = True
            mark = ""
            if temporal_differs:
                mark = " ◄ SEG"
            if norm_differs:
                mark += " Δ"
            print(f"  {w['word']!r:<16} {w['start']:6.2f} {w['end']:8.2f} "
                  f"{w['seg_temporal']:>6} {w['seg_semantic']:>6} "
                  f"{rule_temporal:>7} {rule_semantic:>7} "
                  f"{norm_temporal:>8.2f} {norm_semantic:>8.2f} "
                  f"{norm_temporal - norm_semantic:+7.2f}{mark}")

        if not showed_header:
            print("  (identical under both mappings)")

        # Count changed rules across the whole case
        changes = sum(1 for w in words if w.get("rule_temporal") != w.get("rule_semantic"))
        diffs = sum(1 for w in words if abs(w.get("norm_end_temporal", 0) - w.get("norm_end_semantic", 0)) > 0.01)
        print(f"  → {changes} word(s) had different rule, {diffs} word(s) had different norm_end\n")


if __name__ == "__main__":
    main()
