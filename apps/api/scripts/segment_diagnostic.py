"""Segment diagnostic — re-STT saved WAVs, print segments + normalized words.

Reads WAVs from the most recent audio-spike-* dir, re-runs Whisper with
word+segment granularities, then for each sentence prints:
  - segments (text, start, end, duration)
  - words    (word, start, end, next_start, normalized_end, overlap?)
  - overlap summary before vs after normalization

No TTS calls. No new prose. Just alignment structure.
"""
import asyncio, json, re, sys, time, traceback
from pathlib import Path
import httpx

API_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_ROOT))
from app.core.config import settings  # noqa: E402

GROQ_BASE = "https://api.groq.com/openai/v1"
REPORTS = API_ROOT / "reports"


def _latest_spike() -> Path:
    dirs = sorted(REPORTS.glob("audio-spike-*"), key=lambda p: p.stat().st_mtime)
    if not dirs:
        raise SystemExit("no audio-spike-* directory found")
    return dirs[-1]


async def stt_with_segments(client: httpx.AsyncClient, wav: Path) -> dict:
    form = [
        ("file", (wav.name, wav.read_bytes(), "audio/wav")),
        ("model", (None, "whisper-large-v3")),
        ("response_format", (None, "verbose_json")),
        ("language", (None, "en")),
        ("temperature", (None, "0")),
        ("timestamp_granularities[]", (None, "word")),
        ("timestamp_granularities[]", (None, "segment")),
    ]
    t0 = time.monotonic()
    r = await client.post(
        f"{GROQ_BASE}/audio/transcriptions",
        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        files=form, timeout=120,
    )
    lat = time.monotonic() - t0
    if r.status_code != 200:
        raise RuntimeError(f"STT {r.status_code}: {r.text[:200]}")
    j = r.json()
    return {
        "stt_latency_s": round(lat, 2),
        "text": (j.get("text") or "").strip(),
        "words": [
            {"word": w.get("word") or "", "start": float(w.get("start") or 0), "end": float(w.get("end") or 0)}
            for w in (j.get("words") or [])
        ],
        "segments": [
            {"text": (s.get("text") or "").strip(),
             "start": float(s.get("start") or 0), "end": float(s.get("end") or 0)}
            for s in (j.get("segments") or [])
        ],
    }


def normalize(words: list[dict]) -> tuple[list[dict], int, int]:
    """Return (normalized_words, overlap_count, total_words).
    Rule: word.end = min(word.end, next_word.start). Never changes start.
    """
    out = []
    overlaps = 0
    for i, w in enumerate(words):
        next_start = words[i + 1]["start"] if i + 1 < len(words) else w["end"]
        raw_end = w["end"]
        norm_end = min(raw_end, next_start)
        overlap = raw_end > next_start + 0.01  # 10ms tolerance
        if overlap:
            overlaps += 1
        out.append({
            **w,
            "next_start": round(next_start, 3),
            "norm_end": round(norm_end, 3),
            "overlap": overlap,
        })
    return out, overlaps, len(words)


def median(xs: list[float]) -> float:
    if not xs:
        return 0.0
    s = sorted(xs)
    n = len(s)
    return (s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2)


async def main() -> None:
    if not settings.groq_api_key:
        raise SystemExit("GROQ_API_KEY not set")
    spike_dir = _latest_spike()
    print(f"spike dir: {spike_dir}\n")

    # Order the WAVs by the sentence id baked into the filename
    order = ["short", "technical", "numbers", "punctuation", "longer"]
    wavs = {sid: spike_dir / f"{sid}-chunk0.wav" for sid in order}
    missing = [sid for sid, p in wavs.items() if not p.exists()]
    if missing:
        raise SystemExit(f"missing WAVs: {missing}")

    results = []
    async with httpx.AsyncClient(timeout=180) as client:
        for sid in order:
            wav = wavs[sid]
            print(f"=== [{sid}] {wav.name} ===", flush=True)
            try:
                r = await stt_with_segments(client, wav)
            except Exception as e:  # noqa: BLE001
                print(f"  ERROR: {e}")
                traceback.print_exc()
                results.append({"id": sid, "error": str(e)})
                continue

            norm_words, overlaps, total = normalize(r["words"])

            # Recompute per-word durations for the median criterion
            durations = [(w["norm_end"] - w["start"]) for w in norm_words]
            med = median(durations)

            print(f"  stt latency: {r['stt_latency_s']}s  "
                  f"words: {total}  overlaps: {overlaps}  "
                  f"median word dur: {med:.2f}s  segments: {len(r['segments'])}")
            print(f"  text: {r['text']!r}")
            print()
            print("  --- segments ---")
            for s in r["segments"]:
                dur = s["end"] - s["start"]
                print(f"    {s['start']:6.2f}–{s['end']:6.2f}  {dur:5.2f}s  {s['text']!r}")
            print()
            print("  --- words (normalized) ---")
            print(f"    {'word':<16} {'start':>7} {'raw_end':>8} {'norm_end':>9} {'dur':>6} {'flag':>6}")
            for w in norm_words:
                dur = w["norm_end"] - w["start"]
                flag = ""
                if w["overlap"]:
                    flag = "OVER"
                elif dur > 2 * med and len(w["word"]) <= 3:
                    flag = "LONG"
                print(f"    {w['word']!r:<16} {w['start']:7.2f} {w['end']:8.2f} "
                      f"{w['norm_end']:9.2f} {dur:6.2f} {flag:>6}")
            print()

            results.append({
                "id": sid, "stt_latency_s": r["stt_latency_s"],
                "text": r["text"], "segments": r["segments"],
                "words": norm_words,
                "overlaps": overlaps, "total_words": total,
                "median_dur": round(med, 3),
            })
            await asyncio.sleep(2)

    out = spike_dir / "segment-diagnostic.json"
    out.write_text(json.dumps(results, indent=2))

    print("=== aggregate ===")
    tw = sum(r.get("total_words", 0) for r in results if "error" not in r)
    ov = sum(r.get("overlaps", 0) for r in results if "error" not in r)
    print(f"  total words: {tw}  raw overlaps (before norm): {ov}  "
          f"({100.0 * ov / tw if tw else 0:.1f}%)")
    print(f"  segments produced: "
          f"{sum(len(r.get('segments', [])) for r in results if 'error' not in r)}")
    print(f"\nreport: {out}")

    # clipboard summary
    try:
        import subprocess
        lines = [
            f"Segment diagnostic — {spike_dir.name}",
            f"  total words:  {tw}",
            f"  raw overlaps: {ov} ({100.0 * ov / tw if tw else 0:.1f}% of words had end > next.start)",
            f"  segments:     {sum(len(r.get('segments', [])) for r in results if 'error' not in r)}",
            f"  report:       {out}",
        ]
        subprocess.run(["xclip", "-selection", "clipboard"],
                       input="\n".join(lines).encode(), check=False)
    except Exception:  # noqa: BLE001
        pass


if __name__ == "__main__":
    asyncio.run(main())
