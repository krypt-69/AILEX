"""Rule B validation — does segment-aware normalization work when segments split?

Ground truth is silence detection on the audio, not segment timestamps.
Each output sentence shows:
  - detected pauses (energy gaps > 100ms)
  - segment boundaries from Whisper
  - whether each segment boundary falls inside a real pause
  - word -> segment mapping
  - per-word Rule A/B/C applied
  - normalized end and delta from raw
"""
import array, asyncio, json, re, sys, time, traceback, wave
from datetime import datetime, timezone
from pathlib import Path
import httpx

API_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_ROOT))
from app.core.config import settings  # noqa: E402

GROQ_BASE = "https://api.groq.com/openai/v1"
REPORTS = API_ROOT / "reports"
VOICE = "autumn"

CASES = [
    {
        "id": "multi_sentence",
        "script": "First, draw a circle. Then, draw a triangle. Finally, connect the two shapes.",
        "purpose": "Three periods. Expect 3 segments and 2 pauses between them.",
    },
    {
        "id": "commas_only",
        "script": "First draw a circle, then draw a triangle, finally connect the two shapes.",
        "purpose": "One period. Expect 1 segment. Tests Rule C fallback.",
    },
    {
        "id": "reference",
        "script": "First, we draw the circle. Then, and this is important, we mark the radius.",
        "purpose": "Reproducibility of the previous punctuation case.",
    },
    {
        "id": "technical",
        "script": "The circle has radius r. Its area is pi times r squared. Its circumference is two pi r.",
        "purpose": "Three sentences with a technical term. Check OSPF-like survival.",
    },
]


def wav_duration(path: Path) -> float:
    raw = path.read_bytes()
    data_size = None
    if raw[:4] == b"RIFF" and raw[8:12] == b"WAVE":
        pos = 12
        while pos + 8 <= len(raw):
            cid, csz = raw[pos:pos+4], int.from_bytes(raw[pos+4:pos+8], "little")
            if cid == b"data":
                data_size = csz if 0 < csz <= len(raw) - pos - 8 else len(raw) - pos - 8
                break
            pos += 8 + csz + (csz & 1)
    with wave.open(str(path), "rb") as w:
        rate, channels, sw = w.getframerate(), w.getnchannels(), w.getsampwidth()
    return (data_size or len(raw) - 44) / (channels * sw * rate)


def detect_pauses(path: Path, threshold_ratio: float = 0.08, min_pause_s: float = 0.10) -> list[dict]:
    """Simple energy-based silence detection — 20ms windows, RMS below
    threshold_ratio * peak. Groups contiguous silent windows into pauses.
    Ground truth for whether segment boundaries are physically real.
    """
    with wave.open(str(path), "rb") as w:
        rate = w.getframerate()
        sw = w.getsampwidth()
        ch = w.getnchannels()
        frames = w.readframes(w.getnframes())
    if sw != 2:
        return [{"error": f"unsupported sample width {sw}"}]
    samples = array.array("h", frames)
    if ch > 1:
        samples = samples[::ch]

    win = int(0.02 * rate)  # 20 ms
    rms: list[float] = []
    for i in range(0, len(samples) - win, win):
        seg = samples[i:i+win]
        s = 0.0
        for v in seg:
            s += float(v) * float(v)
        rms.append((s / win) ** 0.5)
    if not rms:
        return []
    peak = max(rms) or 1.0
    thr = peak * threshold_ratio

    pauses: list[dict] = []
    in_pause = False
    start_idx = 0
    for i, r in enumerate(rms):
        below = r < thr
        if below and not in_pause:
            in_pause, start_idx = True, i
        elif not below and in_pause:
            dur = (i - start_idx) * win / rate
            if dur >= min_pause_s:
                pauses.append({
                    "start": round(start_idx * win / rate, 2),
                    "end": round(i * win / rate, 2),
                    "duration_s": round(dur, 2),
                })
            in_pause = False
    if in_pause:
        dur = (len(rms) - start_idx) * win / rate
        if dur >= min_pause_s:
            pauses.append({
                "start": round(start_idx * win / rate, 2),
                "end": round(len(rms) * win / rate, 2),
                "duration_s": round(dur, 2),
            })
    return pauses


def map_words_to_segments(words: list[dict], segments: list[dict]) -> None:
    """Assign each word to the segment containing its start time.
    Word.start is authoritative for membership. Words starting exactly at
    the last segment's end map to that last segment (inclusive right edge
    only for the final segment)."""
    for w in words:
        w["segment_id"] = None
        for i, s in enumerate(segments):
            last = i == len(segments) - 1
            inside = s["start"] <= w["start"] < s["end"] or (last and w["start"] == s["end"])
            if inside:
                w["segment_id"] = i
                break
        if w["segment_id"] is None and segments:
            # word started before first segment or after last: attach to nearest
            w["segment_id"] = 0 if w["start"] < segments[0]["start"] else len(segments) - 1


def apply_rules(words: list[dict], segments: list[dict]) -> None:
    """Rules A (word followed by word in same segment): end = min(end, next.start)
       Rule  B (last word in a segment): end = min(end, segment.end)
       Rule  C (no useful segment boundary): same as A — implicit, since B needs a segment.
    Fills w['norm_end'], w['rule_applied'], w['delta_s']."""
    for i, w in enumerate(words):
        seg_id = w["segment_id"]
        seg = segments[seg_id] if seg_id is not None and seg_id < len(segments) else None
        is_last_in_seg = True
        for j in range(i + 1, len(words)):
            if words[j]["segment_id"] == seg_id:
                is_last_in_seg = False
                next_start = words[j]["start"]
                break
        else:
            next_start = None

        raw = w["end"]
        if is_last_in_seg and seg is not None:
            norm = min(raw, seg["end"])
            rule = "B" if norm < raw else "B(no-op)"
        elif next_start is not None:
            norm = min(raw, next_start)
            rule = "A" if norm < raw else "A(no-op)"
        else:
            norm = raw
            rule = "C"

        w["norm_end"] = round(norm, 3)
        w["rule_applied"] = rule
        w["delta_s"] = round(raw - norm, 3)


async def tts(client: httpx.AsyncClient, text: str, out: Path) -> dict:
    t0 = time.monotonic()
    r = await client.post(
        f"{GROQ_BASE}/audio/speech",
        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        json={"model": "canopylabs/orpheus-v1-english",
              "input": text, "voice": VOICE, "response_format": "wav"},
        timeout=120,
    )
    lat = time.monotonic() - t0
    if r.status_code != 200:
        raise RuntimeError(f"TTS {r.status_code}: {r.text[:200]}")
    out.write_bytes(r.content)
    return {"tts_latency_s": round(lat, 2), "duration_s": round(wav_duration(out), 3)}


async def stt(client: httpx.AsyncClient, wav: Path) -> dict:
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
    r = await client.post(f"{GROQ_BASE}/audio/transcriptions",
        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        files=form, timeout=120)
    lat = time.monotonic() - t0
    if r.status_code != 200:
        raise RuntimeError(f"STT {r.status_code}: {r.text[:200]}")
    j = r.json()
    return {
        "stt_latency_s": round(lat, 2),
        "text": (j.get("text") or "").strip(),
        "words": [
            {"word": w.get("word") or "",
             "start": float(w.get("start") or 0),
             "end": float(w.get("end") or 0)}
            for w in (j.get("words") or [])
        ],
        "segments": [
            {"text": (s.get("text") or "").strip(),
             "start": float(s.get("start") or 0),
             "end": float(s.get("end") or 0)}
            for s in (j.get("segments") or [])
        ],
    }


async def run_case(client, case, out_dir) -> dict:
    wav = out_dir / f"{case['id']}.wav"
    result = {"id": case["id"], "script": case["script"], "purpose": case["purpose"]}

    tts_info = await tts(client, case["script"], wav)
    result.update(tts_info)
    await asyncio.sleep(1)

    pauses = detect_pauses(wav)
    result["detected_pauses"] = pauses

    stt_info = await stt(client, wav)
    result.update(stt_info)

    map_words_to_segments(stt_info["words"], stt_info["segments"])
    apply_rules(stt_info["words"], stt_info["segments"])
    result["words"] = stt_info["words"]
    result["segments"] = stt_info["segments"]

    # For each segment boundary, is it inside a detected pause?
    seg_boundary_check = []
    for i in range(1, len(stt_info["segments"])):
        b = stt_info["segments"][i]["start"]
        inside = any(p["start"] <= b <= p["end"] for p in pauses if "start" in p)
        seg_boundary_check.append({"boundary_s": round(b, 2), "inside_real_pause": inside})
    result["segment_boundary_check"] = seg_boundary_check

    # Aggregate: overlaps before vs after
    raw_overlaps = sum(1 for i, w in enumerate(stt_info["words"])
                       if i + 1 < len(stt_info["words"]) and w["end"] > stt_info["words"][i+1]["start"] + 0.01)
    norm_overlaps = sum(1 for i, w in enumerate(stt_info["words"])
                        if i + 1 < len(stt_info["words"]) and w["norm_end"] > stt_info["words"][i+1]["start"] + 0.01)
    result["raw_overlaps"] = raw_overlaps
    result["norm_overlaps"] = norm_overlaps
    return result


async def main():
    if not settings.groq_api_key:
        raise SystemExit("GROQ_API_KEY not set")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out = REPORTS / f"rule-b-validation-{stamp}"
    out.mkdir(parents=True, exist_ok=True)

    results = []
    async with httpx.AsyncClient(timeout=180) as client:
        for case in CASES:
            print(f"\n=== [{case['id']}] {case['purpose']} ===", flush=True)
            try:
                r = await run_case(client, case, out)
                results.append(r)

                print(f"  script:  {case['script']}")
                print(f"  audio:   {r['duration_s']}s  (tts {r['tts_latency_s']}s, stt {r['stt_latency_s']}s)")
                print(f"  segments: {len(r['segments'])}   words: {len(r['words'])}")
                print(f"  detected pauses: "
                      f"{[(p['start'], p['end']) for p in r['detected_pauses'] if 'start' in p] or 'none'}")
                print(f"  segment boundaries:")
                for s in r["segments"]:
                    print(f"    {s['start']:6.2f}–{s['end']:6.2f}  {s['text']!r}")
                print(f"  boundary-in-pause check:")
                if not r["segment_boundary_check"]:
                    print(f"    (single segment — no internal boundary to check)")
                for b in r["segment_boundary_check"]:
                    mark = "✓" if b["inside_real_pause"] else "✗ outside real silence"
                    print(f"    at {b['boundary_s']:6.2f}s  {mark}")
                print(f"  overlaps:  raw={r['raw_overlaps']}  normalized={r['norm_overlaps']}")
                print(f"  word audit (only words whose end changed):")
                for w in r["words"]:
                    if w["delta_s"] > 0.01:
                        print(f"    {w['word']!r:<16} seg={w['segment_id']} "
                              f"raw_end={w['end']:.2f} norm_end={w['norm_end']:.2f} "
                              f"Δ={w['delta_s']:+.2f}s  rule={w['rule_applied']}")
                unchanged = sum(1 for w in r["words"] if w["delta_s"] <= 0.01)
                print(f"  unchanged: {unchanged}/{len(r['words'])} words")
            except Exception as e:  # noqa: BLE001
                print(f"  ERROR: {e}")
                traceback.print_exc()
                results.append({"id": case["id"], "error": str(e)})
            await asyncio.sleep(2)

    report = out / "report.json"
    report.write_text(json.dumps({"stamp": stamp, "cases": results}, indent=2))

    # --- Summary ---
    print("\n=== summary across all cases ===")
    print(f"{'case':<16} {'script':<16} {'segments':>9} {'pause#':>7} {'bnd-in-pause':>14} "
          f"{'raw_overlaps':>13} {'norm_overlaps':>14}")
    for r in results:
        if "error" in r:
            print(f"{r['id']:<16} ERROR")
            continue
        boundaries = sum(1 for b in r["segment_boundary_check"] if b["inside_real_pause"])
        total_b = len(r["segment_boundary_check"])
        pause_count = len([p for p in r["detected_pauses"] if "start" in p])
        bnd_str = f"{boundaries}/{total_b}" if total_b else "0/0"
        print(f"{r['id']:<16} {r['script'][:16]:<16} {len(r['segments']):>9} "
              f"{pause_count:>7} {bnd_str:>14} {r['raw_overlaps']:>13} {r['norm_overlaps']:>14}")

    print(f"\nreport: {report}")
    print(f"WAV dir: {out}")

    try:
        import subprocess
        lines = [f"Rule B validation — {out.name}"]
        for r in results:
            if "error" in r:
                lines.append(f"  {r['id']}: ERROR")
                continue
            boundaries = sum(1 for b in r["segment_boundary_check"] if b["inside_real_pause"])
            total_b = len(r["segment_boundary_check"])
            pause_count = len([p for p in r["detected_pauses"] if "start" in p])
            lines.append(
                f"  {r['id']:<16} segs={len(r['segments'])} pauses={pause_count} "
                f"boundaries_in_pause={boundaries}/{total_b} "
                f"overlaps raw={r['raw_overlaps']} norm={r['norm_overlaps']}"
            )
        subprocess.run(["xclip", "-selection", "clipboard"],
                       input="\n".join(lines).encode(), check=False)
    except Exception:  # noqa: BLE001
        pass


if __name__ == "__main__":
    asyncio.run(main())
