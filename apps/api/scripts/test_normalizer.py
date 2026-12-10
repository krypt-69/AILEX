"""Regression tests for timeline normalizer against saved fixtures."""
import glob, json, sys
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_ROOT))
from app.services.timeline_normalizer import normalize  # noqa: E402

TOL = 0.02

SPOT = {
    "reference": {
        "circle.": {"start": 1.24, "end": 2.84, "rules": ["B"]},
        "Then,":   {"start": 2.84, "end": 3.54, "rules": ["D"]},
        "radius.": {"start": 6.62, "end": 7.60, "rules": ["B"]},
    },
    "multi_sentence": {
        "circle.":   {"start": 1.56, "end": 1.88, "rules": ["B"]},
        "triangle.": {"start": 4.28, "end": 4.74, "rules": ["B"]},
    },
    "commas_only": {},
    "technical": {
        "r.":       {"start": 1.86, "end": 2.74, "rules": []},
        "squared.": {"start": 5.62, "end": 7.04, "rules": ["B"]},
    },
}


def latest_report() -> Path:
    dirs = sorted(glob.glob(str(API_ROOT / "reports" / "rule-b-validation-*")),
                  key=lambda p: Path(p).stat().st_mtime)
    if not dirs:
        raise SystemExit("no rule-b-validation-* dir found")
    return Path(dirs[-1]) / "report.json"


def main() -> int:
    report_path = latest_report()
    print(f"report: {report_path}\n")
    data = json.loads(report_path.read_text())
    total_failures = 0

    for case in data["cases"]:
        if "error" in case:
            continue
        cid = case["id"]
        words = [{"word": w["word"], "start": w["start"], "end": w["end"]}
                 for w in case["words"]]
        segments = [{"text": s["text"], "start": s["start"], "end": s["end"]}
                    for s in case["segments"]]
        result = normalize(words, segments, case["script"])
        norm_words = result["words"]

        print(f"=== [{cid}] ===")
        case_fails = 0

        for word_text, expected in SPOT.get(cid, {}).items():
            candidates = [w for w in norm_words if w["word"] == word_text]
            if not candidates:
                print(f"  FAIL spot: '{word_text}' not found")
                case_fails += 1
                continue
            hit = candidates[0]
            d_start = abs(hit["normalized"]["start"] - expected["start"])
            d_end = abs(hit["normalized"]["end"] - expected["end"])
            rules_ok = hit["rules_applied"] == expected["rules"]
            if d_start > TOL or d_end > TOL or not rules_ok:
                print(f"  FAIL spot '{word_text}': expected {expected}, got "
                      f"start={hit['normalized']['start']:.2f} "
                      f"end={hit['normalized']['end']:.2f} "
                      f"rules={hit['rules_applied']}")
                case_fails += 1
            else:
                print(f"  OK spot '{word_text}'  "
                      f"start={hit['normalized']['start']:.2f} "
                      f"end={hit['normalized']['end']:.2f} "
                      f"rules={hit['rules_applied']}")

        for i in range(len(norm_words) - 1):
            w = norm_words[i]
            nw = norm_words[i + 1]
            if w["normalized"]["end"] > nw["normalized"]["start"] + TOL:
                print(f"  FAIL overlap: '{w['word']}' end={w['normalized']['end']:.2f} > "
                      f"'{nw['word']}' start={nw['normalized']['start']:.2f}")
                case_fails += 1

        for w in norm_words:
            if (w["normalized"]["start"] < w["raw"]["start"] - TOL or
                    w["normalized"]["end"] > w["raw"]["end"] + TOL):
                print(f"  FAIL bounds: '{w['word']}'")
                case_fails += 1
            if w["normalized"]["start"] > w["normalized"]["end"] + TOL:
                print(f"  FAIL order: '{w['word']}' start > end")
                case_fails += 1

        if case_fails == 0:
            print(f"  PASS ({len(norm_words)} words)")
        else:
            print(f"  {case_fails} failure(s)")
            total_failures += case_fails
        print()

    if total_failures > 0:
        print(f"TOTAL: {total_failures} failure(s)")
        return 1
    print("ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
