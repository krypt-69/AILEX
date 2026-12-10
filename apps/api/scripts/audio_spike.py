"""Audio pipeline spike — Groq Orpheus TTS + Whisper STT word timestamps.

Fixes over v1:
  - WAV duration: read data chunk from raw bytes, tolerate streaming headers
  - STT multipart: single httpx idiom (files= list-of-tuples, (None, val))
  - Main loop: .get() on r['script']; full traceback on exception
  - Pre-flight diagnostic: dumps WAV header details for the probe file
"""
import asyncio
import json
import re
import sys
import time
import traceback
import wave
from datetime import datetime, timezone
from difflib import SequenceMatcher
from pathlib import Path

import httpx

API_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_ROOT))
from app.core.config import settings  # noqa: E402

GROQ_BASE = "https://api.groq.com/openai/v1"
REPORTS = API_ROOT / "reports"

VOICES = ["autumn", "diana", "hannah", "austin", "daniel", "troy"]
DEFAULT_VOICE = "autumn"
MAX_INPUT_CHARS = 200

SENTENCES = [
    {"id": "short",       "script": "A triangle has three sides.",
     "visual_intent": "Draw triangle at 'triangle'; reveal side labels at 'three sides'."},
    {"id": "technical",   "script": "The router forwards network packets using the OSPF protocol.",
     "visual_intent": "Packet moves at 'forwards'; reaches router at 'router'; label 'OSPF' at 'OSPF'."},
    {"id": "numbers",     "script": "The area equals pi times five squared, approximately seventy eight point five.",
     "visual_intent": "Formula appears at 'area'; result '78.5' at 'seventy'."},
    {"id": "punctuation", "script": "First, we draw the circle. Then, and this is important, we mark the radius.",
     "visual_intent": "Circle draws during clause 1; radius appears at 'radius'."},
    {"id": "longer",      "script": "In an equilateral triangle, all three sides are equal in length, and each of the three angles measures exactly sixty degrees.",
     "visual_intent": "Side highlights at 'equal'; angle labels at 'three angles'; '60' at 'sixty'."},
]


def _chunks(text: str, limit: int = MAX_INPUT_CHARS) -> list[str]:
    if len(text) <= limit:
        return [text]
    parts = re.split(r"(?<=[.!?])\s+", text)
    out: list[str] = []
    buf = ""
    for part in parts:
        if len(part) > limit:
            for sub in re.split(r"(?<=,)\s+", part):
                if len(buf) + len(sub) + 1 <= limit:
                    buf = (buf + " " + sub).strip()
                else:
                    if buf:
                        out.append(buf)
                    buf = sub
        elif len(buf) + len(part) + 1 <= limit:
            buf = (buf + " " + part).strip()
        else:
            if buf:
                out.append(buf)
            buf = part
    if buf:
        out.append(buf)
    return out


def _norm_tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def _wav_duration(path: Path) -> float:
    """Robust duration. TTS backends sometimes write a placeholder nframes
    (0 or 0xFFFFFFFF) into the RIFF header; we compute from the actual data
    chunk size instead of trusting the header field.
    """
    raw = path.read_bytes()
    data_size: int | None = None
    if len(raw) >= 12 and raw[:4] == b"RIFF" and raw[8:12] == b"WAVE":
        pos = 12
        while pos + 8 <= len(raw):
            chunk_id = raw[pos:pos + 4]
            chunk_size = int.from_bytes(raw[pos + 4:pos + 8], "little")
            if chunk_id == b"data":
                # Clamp nonsense values (0 or 0xFFFFFFFF placeholders)
                if chunk_size <= 0 or pos + 8 + chunk_size > len(raw):
                    data_size = len(raw) - (pos + 8)
                else:
                    data_size = chunk_size
                break
            pos += 8 + chunk_size + (chunk_size & 1)
    with wave.open(str(path), "rb") as w:
        channels = w.getnchannels() or 1
        sampwidth = w.getsampwidth() or 2
        rate = w.getframerate() or 1
    if data_size is None:
        data_size = max(0, len(raw) - 44)
    return data_size / (channels * sampwidth * rate)


def _wav_header_diag(path: Path) -> dict:
    """Diagnostic — reveal what the header says vs what the data actually is."""
    raw = path.read_bytes()
    diag: dict = {"file_bytes": len(raw), "starts_riff": raw[:4] == b"RIFF"}
    try:
        with wave.open(str(path), "rb") as w:
            diag["header_nframes"] = w.getnframes()
            diag["header_framerate"] = w.getframerate()
            diag["header_sampwidth"] = w.getsampwidth()
            diag["header_channels"] = w.getnchannels()
            diag["header_duration_s"] = round(
                w.getnframes() / float(w.getframerate() or 1), 3
            )
    except Exception as e:  # noqa: BLE001
        diag["wave_open_error"] = repr(e)
    try:
        diag["computed_duration_s"] = round(_wav_duration(path), 3)
    except Exception as e:  # noqa: BLE001
        diag["computed_error"] = repr(e)
    return diag


async def _synthesise(client: httpx.AsyncClient, text: str, voice: str, out_path: Path) -> dict:
    t0 = time.monotonic()
    r = await client.post(
        f"{GROQ_BASE}/audio/speech",
        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        json={
            "model": "canopylabs/orpheus-v1-english",
            "input": text,
            "voice": voice,
            "response_format": "wav",
        },
        timeout=120,
    )
    latency = time.monotonic() - t0
    if r.status_code != 200:
        raise RuntimeError(f"TTS HTTP {r.status_code}: {r.text[:200]}")
    out_path.write_bytes(r.content)
    return {
        "tts_latency_s": round(latency, 2),
        "audio_duration_s": round(_wav_duration(out_path), 3),
        "audio_bytes": len(r.content),
    }


async def _align(client: httpx.AsyncClient, wav_path: Path) -> dict:
    """Groq Whisper STT with word + segment granularities.

    Multipart construction uses ONE httpx pattern — files as list of
    (name, value) tuples; (None, value) for form fields; duplicate keys
    allowed as separate list entries. Mixing `files=` dict with
    `data=` list-of-tuples was triggering a sync-path error in httpx.
    """
    t0 = time.monotonic()
    form: list[tuple[str, tuple]] = [
        ("file", (wav_path.name, wav_path.read_bytes(), "audio/wav")),
        ("model", (None, "whisper-large-v3")),
        ("response_format", (None, "verbose_json")),
        ("language", (None, "en")),
        ("temperature", (None, "0")),
        ("timestamp_granularities[]", (None, "word")),
        ("timestamp_granularities[]", (None, "segment")),
    ]
    r = await client.post(
        f"{GROQ_BASE}/audio/transcriptions",
        headers={"Authorization": f"Bearer {settings.groq_api_key}"},
        files=form,
        timeout=120,
    )
    latency = time.monotonic() - t0
    if r.status_code != 200:
        raise RuntimeError(f"STT HTTP {r.status_code}: {r.text[:300]}")
    j = r.json()
    return {
        "stt_latency_s": round(latency, 2),
        "transcribed": (j.get("text") or "").strip(),
        "words": [
            {"word": w.get("word"), "start": w.get("start"), "end": w.get("end")}
            for w in (j.get("words") or [])
        ],
        "segments": [
            {"text": s.get("text"), "start": s.get("start"), "end": s.get("end")}
            for s in (j.get("segments") or [])
        ],
    }


async def run_sentence(client: httpx.AsyncClient, entry: dict, voice: str, out_dir: Path) -> dict:
    text = entry["script"]
    result: dict = {
        "id": entry["id"],
        "script": text,
        "visual_intent": entry["visual_intent"],
        "voice": voice,
        "chunks": [],
    }
    chunks = _chunks(text)
    result["chunk_count"] = len(chunks)

    full_words: list[dict] = []
    transcribed_parts: list[str] = []
    total_audio = 0.0
    total_tts_latency = 0.0
    total_stt_latency = 0.0
    offset = 0.0

    for i, chunk in enumerate(chunks):
        wav_path = out_dir / f"{entry['id']}-chunk{i}.wav"
        tts = await _synthesise(client, chunk, voice, wav_path)
        align = await _align(client, wav_path)
        total_audio += tts["audio_duration_s"]
        total_tts_latency += tts["tts_latency_s"]
        total_stt_latency += align["stt_latency_s"]
        transcribed_parts.append(align["transcribed"])
        for w in align["words"]:
            full_words.append({
                "word": w["word"],
                "start": round((w["start"] or 0) + offset, 3),
                "end": round((w["end"] or 0) + offset, 3),
            })
        offset += tts["audio_duration_s"]
        await asyncio.sleep(1)

    result["audio_duration_s"] = round(total_audio, 3)
    result["tts_latency_s"] = round(total_tts_latency, 2)
    result["stt_latency_s"] = round(total_stt_latency, 2)
    result["transcribed"] = " ".join(transcribed_parts)
    result["words"] = full_words

    orig = _norm_tokens(text)
    trans = _norm_tokens(result["transcribed"])
    result["orig_word_count"] = len(orig)
    result["trans_word_count"] = len(trans)
    result["word_match_ratio"] = round(SequenceMatcher(None, orig, trans).ratio(), 3)

    flagged: list[dict] = []
    for w in full_words:
        dur = (w["end"] or 0) - (w["start"] or 0)
        token = (w["word"] or "").strip()
        if dur <= 0.02 and len(token) > 2:
            flagged.append({"word": token, "reason": "zero-duration"})
        elif dur > 1.2 and len(token) <= 6:
            flagged.append({"word": token, "reason": f"over-long ({dur:.2f}s)"})
    result["flagged_words"] = flagged
    return result


async def main() -> None:
    if not settings.groq_api_key:
        print("ERROR: GROQ_API_KEY not set.", file=sys.stderr)
        sys.exit(1)

    print(f"httpx {httpx.__version__}")

    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    out_dir = REPORTS / f"audio-spike-{stamp}"
    out_dir.mkdir(parents=True, exist_ok=True)

    async with httpx.AsyncClient(timeout=180) as client:
        print("\n=== probe: Orpheus v1 English, voice 'autumn' ===")
        probe_path = out_dir / "_probe.wav"
        try:
            info = await _synthesise(client, "Test.", DEFAULT_VOICE, probe_path)
            print(f"  OK — {info['audio_duration_s']}s audio "
                  f"({info['audio_bytes']} bytes), tts latency {info['tts_latency_s']}s")
            print("  WAV header diagnostic:")
            diag = _wav_header_diag(probe_path)
            for k, v in diag.items():
                print(f"    {k}: {v}")
        except Exception as e:  # noqa: BLE001
            print(f"  FAILED: {e}")
            traceback.print_exc()
            return

        print(f"\n=== running {len(SENTENCES)} sentences, voice='{DEFAULT_VOICE}' ===")
        results: list[dict] = []
        for entry in SENTENCES:
            print(f"  [{entry['id']}]...", end="", flush=True)
            try:
                r = await run_sentence(client, entry, DEFAULT_VOICE, out_dir)
                results.append(r)
                print(f" ok  audio={r['audio_duration_s']}s  "
                      f"match={r['word_match_ratio']}  "
                      f"words={r['trans_word_count']}/{r['orig_word_count']}  "
                      f"chunks={r['chunk_count']}")
            except Exception as e:  # noqa: BLE001
                print(f"\n  ERROR: {e}")
                traceback.print_exc()
                results.append({
                    "id": entry["id"],
                    "script": entry["script"],
                    "visual_intent": entry["visual_intent"],
                    "error": str(e),
                })
            await asyncio.sleep(2)

    report_path = out_dir / "report.json"
    report_path.write_text(json.dumps(
        {"stamp": stamp, "voice": DEFAULT_VOICE,
         "tts_model": "canopylabs/orpheus-v1-english",
         "stt_model": "whisper-large-v3", "results": results},
        indent=2,
    ))

    print("\n=== side-by-side word timing ===\n")
    for r in results:
        print(f"--- [{r['id']}] {r.get('script', '<missing>')}")
        print(f"    intent: {r.get('visual_intent', '')}")
        if "error" in r:
            print(f"    ERROR: {r['error']}\n")
            continue
        print(f"    audio: {r['audio_duration_s']}s  tts: {r['tts_latency_s']}s  "
              f"stt: {r['stt_latency_s']}s  match: {r['word_match_ratio']}")
        print(f"    transcribed: {r['transcribed']!r}")
        for w in r["words"]:
            print(f"      {w['start']:6.2f}–{w['end']:6.2f}  "
                  f"{(w['end'] or 0) - (w['start'] or 0):5.2f}s  {w['word']!r}")
        if r["flagged_words"]:
            print(f"    flagged: {r['flagged_words']}")
        print()

    print(f"report:   {report_path}")
    print(f"WAV dir:  {out_dir}")


if __name__ == "__main__":
    asyncio.run(main())
