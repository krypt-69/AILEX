"""Test #0 — NVL generation benchmark against Groq.

Measures the four numbers that decide whether the pipeline is viable:
  1. valid-JSON rate
  2. schema-valid rate (first attempt)
  3. schema-valid rate (after up to 2 repair passes)
  4. semantic correctness (hand-graded — template generated for you)

Usage (from apps/api, with .venv active and GROQ_API_KEY in .env):
    python3 scripts/benchmark.py --dry-run           # show system prompt, no API calls
    python3 scripts/benchmark.py --limit 3           # smoke test on first 3 prompts
    python3 scripts/benchmark.py                     # full 30-prompt run
    python3 scripts/benchmark.py --prompt 21         # single prompt

Writes apps/api/reports/benchmark-<utc-stamp>.json and .md.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from tqdm import tqdm

# Make `app.*` importable when run as a script from apps/api/
API_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(API_ROOT))

from app.core.config import settings  # noqa: E402
from app.services.nvl_validator import validate  # noqa: E402

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
REPORTS = API_ROOT / "reports"
PROMPTS_PATH = Path(__file__).resolve().parent / "benchmark_prompts.json"

# ---- Prompt design -------------------------------------------------------
# Deliberately good, because we are measuring the architecture's ceiling,
# not the model's floor. Registry, motions, an example, and the "json" word
# (required by Groq's JSON mode) are all present.

SYSTEM_PROMPT = """You design short educational visual scenes in a JSON language called NVL.

You MUST return a single JSON object — no prose, no markdown fences, nothing else.

Available object types (use ONLY these):
  triangle, circle, square, rectangle, line, arrow, text, label

Available motion values (use ONLY these):
  move, fade, draw, rotate

Available easings:
  linear, easeIn, easeOut, easeInOut

Available present kinds:
  label, caption, measurement, arrow

Timeline ops:
  create, set, animate, present, delete, group

Rules:
  - Every object in `timeline` must reference an existing `id` in `objects`.
  - `create` events must have a `target`.
  - `animate` events must have a `motion`.
  - Times (`at`, `duration`) are in seconds, >= 0. Keep scenes under 10 seconds.
  - For text or label objects, put the displayed string in `geometry.text`.
  - Use only registered object types. If the topic needs something that is
    not in the registry, approximate it using primitive shapes (rectangles,
    circles, lines) rather than inventing new types.
  - Keep scenes small: 1–6 objects, 3–10 timeline events.

Example output for the prompt "Draw a triangle and label it":
{
  "nvl_version": "0.1",
  "scene_id": "triangle_label",
  "objects": [
    {
      "id": "t1",
      "type": "triangle",
      "geometry": {"kind": "equilateral", "side": 220},
      "properties": {"fill": "#3b82f6", "stroke": "#1e3a8a", "strokeWidth": 2},
      "position": {"x": 400, "y": 300}
    },
    {
      "id": "lbl",
      "type": "label",
      "geometry": {"text": "Equilateral Triangle"},
      "properties": {"fill": "#111827"},
      "position": {"x": 400, "y": 120}
    }
  ],
  "timeline": [
    {"op": "create",  "target": "t1",  "at": 0.0},
    {"op": "create",  "target": "lbl", "at": 0.3},
    {"op": "animate", "target": "t1",  "motion": "draw", "duration": 1.5, "at": 0.5, "easing": "easeInOut"}
  ]
}
"""

REPAIR_PROMPT = """Your previous JSON output failed validation with these errors:

{errors}

Return a corrected JSON object that fixes ONLY these errors. Preserve everything
else. Output ONLY the corrected JSON object, nothing else.
"""

# Rough Groq pricing for cost estimate (USD per million tokens).
# llama-3.3-70b-versatile: adjust if Groq changes rates.
COST_IN_PER_M = 0.15  # approximate, gpt-oss-120b on Groq
COST_OUT_PER_M = 0.75  # approximate, gpt-oss-120b on Groq


# ---- HTTP -----------------------------------------------------------------

async def call_groq(
    client: httpx.AsyncClient,
    messages: list[dict[str, str]],
    sem: asyncio.Semaphore,
    use_json_mode: bool = True,
) -> dict[str, Any]:
    async with sem:
        for attempt in range(3):
            try:
                body = {
                    "model": settings.groq_model,
                    "messages": messages,
                    "temperature": 0.2,
                    "max_tokens": 3000,
                }
                if use_json_mode:
                    body["response_format"] = {"type": "json_object"}
                r = await client.post(
                    GROQ_URL,
                    headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                    json=body,
                )
                if r.status_code == 429:
                    wait = int(r.headers.get("retry-after", "5"))
                    await asyncio.sleep(wait)
                    continue
                r.raise_for_status()
                return r.json()
            except httpx.HTTPStatusError:
                if attempt == 2:
                    raise
                await asyncio.sleep(2)
            except httpx.RequestError:
                if attempt == 2:
                    raise
                await asyncio.sleep(2)
        raise RuntimeError("call_groq: exhausted retries")


# ---- One prompt -----------------------------------------------------------

async def run_one(
    client: httpx.AsyncClient,
    prompt_entry: dict[str, Any],
    sem: asyncio.Semaphore,
) -> dict[str, Any]:
    pid = prompt_entry["id"]
    prompt = prompt_entry["prompt"]
    difficulty = prompt_entry["difficulty"]

    messages = [
        {"role": "system", "content": SYSTEM_PROMPT},
        {"role": "user", "content": f"Create an NVL scene for: {prompt}"},
    ]

    result: dict[str, Any] = {
        "id": pid,
        "difficulty": difficulty,
        "prompt": prompt,
        "attempts": [],
        "valid_json": False,
        "schema_valid_first": False,
        "schema_valid_final": False,
        "repaired": False,
        "parsed": None,
        "total_tokens_in": 0,
        "total_tokens_out": 0,
        "total_latency_s": 0.0,
    }

    for attempt in range(3):  # attempt 0 = first try; attempts 1,2 = repairs
        t0 = time.monotonic()
        try:
            raw = await call_groq(client, messages, sem)
        except Exception as e:  # noqa: BLE001
            result["attempts"].append({"attempt": attempt, "error": f"request failed: {e}"})
            break
        latency = time.monotonic() - t0

        content = raw["choices"][0]["message"]["content"]
        usage = raw.get("usage", {})
        result["total_tokens_in"] += usage.get("prompt_tokens", 0)
        result["total_tokens_out"] += usage.get("completion_tokens", 0)
        result["total_latency_s"] += latency

        # Empty-content fallback: retry once WITHOUT response_format.
        # gpt-oss models sometimes return empty under json_object mode.
        if not content:
            raw2 = await call_groq(client, messages, sem, use_json_mode=False)
            content = raw2["choices"][0]["message"]["content"]
            usage2 = raw2.get("usage", {})
            result["total_tokens_in"] += usage2.get("prompt_tokens", 0)
            result["total_tokens_out"] += usage2.get("completion_tokens", 0)
            result["empty_fallback_used"] = True

        # Parse
        content = content.strip()
        if content.startswith("```"):
            content = content.split("```", 2)[1]
            if content.startswith("json"):
                content = content[4:]
            content = content.strip().rstrip("`").strip()
        try:
            parsed = json.loads(content)
            parse_ok = True
        except json.JSONDecodeError as e:
            parsed = None
            parse_ok = False
            err = f"json parse error: {e}"

        if parse_ok:
            errors = validate(parsed)
            if attempt == 0:
                result["schema_valid_first"] = len(errors) == 0
            if not errors:
                result["valid_json"] = True
                result["schema_valid_final"] = True
                result["parsed"] = parsed
                result["attempts"].append({
                    "attempt": attempt,
                    "latency_s": round(latency, 2),
                    "parsed_ok": True,
                    "schema_errors": [],
                })
                if attempt > 0:
                    result["repaired"] = True
                break
            err = "validation errors:\n- " + "\n- ".join(errors)
            result["attempts"].append({
                "attempt": attempt,
                "latency_s": round(latency, 2),
                "parsed_ok": True,
                "schema_errors": errors,
                "raw": content,
            })
        else:
            result["attempts"].append({
                "attempt": attempt,
                "latency_s": round(latency, 2),
                "parsed_ok": False,
                "raw": content,
            })

        if attempt < 2:
            messages = messages + [
                {"role": "assistant", "content": content},
                {"role": "user", "content": REPAIR_PROMPT.format(errors=err)},
            ]

    if result["parsed"] is None:
        # keep last raw for inspection
        raws = [a.get("raw") for a in result["attempts"] if a.get("raw")]
        result["last_raw"] = raws[-1] if raws else None

    return result


# ---- Report ---------------------------------------------------------------

def write_reports(results: list[dict[str, Any]]) -> tuple[Path, Path]:
    REPORTS.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    json_path = REPORTS / f"benchmark-{stamp}.json"
    md_path = REPORTS / f"benchmark-{stamp}.md"

    n = len(results)
    by_diff: dict[str, dict[str, int]] = {}
    for r in results:
        d = r["difficulty"]
        b = by_diff.setdefault(d, {"n": 0, "json_ok": 0, "schema_first": 0, "schema_final": 0, "repaired": 0})
        b["n"] += 1
        b["json_ok"] += int(r["valid_json"])
        b["schema_first"] += int(r["schema_valid_first"])
        b["schema_final"] += int(r["schema_valid_final"])
        b["repaired"] += int(r["repaired"])

    total_in = sum(r["total_tokens_in"] for r in results)
    total_out = sum(r["total_tokens_out"] for r in results)
    cost_usd = (total_in / 1_000_000) * COST_IN_PER_M + (total_out / 1_000_000) * COST_OUT_PER_M
    total_latency = sum(r["total_latency_s"] for r in results)

    summary = {
        "generated_at": stamp,
        "model": settings.groq_model,
        "prompts": n,
        "valid_json": sum(r["valid_json"] for r in results),
        "schema_valid_first": sum(r["schema_valid_first"] for r in results),
        "schema_valid_final": sum(r["schema_valid_final"] for r in results),
        "repaired": sum(r["repaired"] for r in results),
        "by_difficulty": by_diff,
        "tokens_in": total_in,
        "tokens_out": total_out,
        "estimated_cost_usd": round(cost_usd, 4),
        "total_latency_s": round(total_latency, 2),
    }

    json_path.write_text(json.dumps({"summary": summary, "results": results}, indent=2))

    lines: list[str] = []
    lines.append(f"# NVL generation benchmark — {stamp}\n")
    lines.append(f"Model: `{settings.groq_model}`  ·  prompts: {n}\n")
    lines.append("## Summary\n")
    lines.append("| Metric | Value |")
    lines.append("|---|---|")
    lines.append(f"| Valid JSON (parseable) | {summary['valid_json']}/{n} |")
    lines.append(f"| Schema-valid, first attempt | {summary['schema_valid_first']}/{n} |")
    lines.append(f"| Schema-valid, after repair | {summary['schema_valid_final']}/{n} |")
    lines.append(f"| Repaired successfully | {summary['repaired']}/{n} |")
    lines.append(f"| Estimated cost | ${summary['estimated_cost_usd']} |")
    lines.append(f"| Total latency | {summary['total_latency_s']}s |")
    lines.append("")
    lines.append("## By difficulty\n")
    lines.append("| Difficulty | n | JSON ok | Schema ok (first) | Schema ok (final) | Repaired |")
    lines.append("|---|---|---|---|---|---|")
    for d, b in by_diff.items():
        lines.append(f"| {d} | {b['n']} | {b['json_ok']} | {b['schema_first']} | {b['schema_final']} | {b['repaired']} |")
    lines.append("")
    lines.append("## Semantic grading template\n")
    lines.append("Open this file after the run and fill in the last two columns.\n")
    lines.append("Grade as: `correct` (visually matches the prompt), `partial` (roughly right, missing pieces), `wrong` (misleading or fails to teach), `refused` (empty/degenerate).\n")
    lines.append("| # | Diff | Prompt | Schema ok | Semantic | Notes |")
    lines.append("|---|---|---|---|---|---|")
    for r in results:
        ok = "✓" if r["schema_valid_final"] else "✗"
        notes = ""
        if not r["schema_valid_final"]:
            first = r["attempts"][0] if r["attempts"] else {}
            errs = first.get("schema_errors") or [first.get("error", "")]
            notes = (errs[0] if errs else "")[:80]
        lines.append(f"| {r['id']} | {r['difficulty']} | {r['prompt'][:60]} | {ok} | ___ | {notes} |")
    lines.append("")

    md_path.write_text("\n".join(lines))
    return json_path, md_path


# ---- Main -----------------------------------------------------------------

async def main_async(args: argparse.Namespace) -> None:
    if not settings.groq_api_key:
        print("ERROR: GROQ_API_KEY not set. Add it to apps/api/.env or export it.", file=sys.stderr)
        sys.exit(1)

    data = json.loads(PROMPTS_PATH.read_text())
    prompts = data["prompts"]
    if args.prompt is not None:
        prompts = [p for p in prompts if p["id"] == args.prompt]
    if args.limit:
        prompts = prompts[: args.limit]

    if args.dry_run:
        print("=== SYSTEM PROMPT ===\n")
        print(SYSTEM_PROMPT)
        print("\n=== PROMPTS ===\n")
        for p in prompts:
            print(f"[{p['id']:>2}] ({p['difficulty']:>6}) {p['prompt']}")
        print(f"\nTotal: {len(prompts)} prompts. Dry run complete (no API calls made).")
        return

    print(f"Running {len(prompts)} prompt(s) against {settings.groq_model}")
    sem = asyncio.Semaphore(args.concurrency)
    results: list[dict[str, Any]] = []

    async with httpx.AsyncClient(timeout=60) as client:
        tasks = [run_one(client, p, sem) for p in prompts]
        for fut in tqdm(asyncio.as_completed(tasks), total=len(tasks), desc="prompts"):
            results.append(await fut)

    results.sort(key=lambda r: r["id"])
    json_path, md_path = write_reports(results)

    print("\n--- summary ---")
    n = len(results)
    print(f"valid JSON:            {sum(r['valid_json'] for r in results)}/{n}")
    print(f"schema-valid (first):  {sum(r['schema_valid_first'] for r in results)}/{n}")
    print(f"schema-valid (final):  {sum(r['schema_valid_final'] for r in results)}/{n}")
    print(f"repaired:              {sum(r['repaired'] for r in results)}/{n}")
    print(f"\nreports:\n  {json_path}\n  {md_path}")
    print(f"\nNext: open {md_path.name} and fill in the 'Semantic' column for each row.")

    # Try to also copy a short summary to clipboard if xclip is present.
    try:
        summary_lines = [
            f"Ailex Test #0 — {datetime.now(timezone.utc).isoformat(timespec='seconds')}",
            f"  model:                {settings.groq_model}",
            f"  prompts:              {n}",
            f"  valid JSON:           {sum(r['valid_json'] for r in results)}/{n}",
            f"  schema-valid (first): {sum(r['schema_valid_first'] for r in results)}/{n}",
            f"  schema-valid (final): {sum(r['schema_valid_final'] for r in results)}/{n}",
            f"  repaired:             {sum(r['repaired'] for r in results)}/{n}",
            f"  report:               {md_path}",
        ]
        import subprocess
        subprocess.run(
            ["xclip", "-selection", "clipboard"],
            input="\n".join(summary_lines).encode(),
            check=False,
        )
    except Exception:  # noqa: BLE001
        pass


def main() -> None:
    ap = argparse.ArgumentParser(description="Test #0 — NVL generation benchmark")
    ap.add_argument("--dry-run", action="store_true", help="print prompt and inputs, no API calls")
    ap.add_argument("--limit", type=int, default=0, help="only first N prompts")
    ap.add_argument("--prompt", type=int, default=None, help="run a single prompt by id")
    ap.add_argument("--concurrency", type=int, default=3, help="parallel Groq calls (default 3)")
    args = ap.parse_args()
    asyncio.run(main_async(args))


if __name__ == "__main__":
    main()
