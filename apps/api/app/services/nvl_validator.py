"""Validate an NVL scene dict against the exported JSON Schema.

This is the SAME validator the runtime pipeline will use. If a scene
passes here, it should render; if it fails, the errors are precise
enough for an AI repair loop.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

import jsonschema


def _find_schema() -> Path:
    """Walk upward from this file to locate packages/nvl-schema/dist/scene.schema.json."""
    here = Path(__file__).resolve()
    for parent in here.parents:
        candidate = parent / "packages" / "nvl-schema" / "dist" / "scene.schema.json"
        if candidate.exists():
            return candidate
    raise FileNotFoundError(
        "scene.schema.json not found. Run: "
        "pnpm --filter @ailex/nvl-schema export:json"
    )


@lru_cache(maxsize=1)
def _schema() -> dict[str, Any]:
    return json.loads(_find_schema().read_text())


def validate(scene: dict[str, Any]) -> list[str]:
    """Return a list of human-readable errors. Empty list = valid.

    Shape errors come from jsonschema. Semantic errors (e.g. a timeline
    event references an object id that doesn't exist) come from the
    additional checks below, mirroring packages/nvl-schema/src/scene.ts.
    """
    errors: list[str] = []

    validator = jsonschema.Draft7Validator(_schema())
    for err in sorted(validator.iter_errors(scene), key=lambda e: list(e.path)):
        path = "/".join(str(p) for p in err.path) or "<root>"
        errors.append(f"{path}: {err.message}")

    # Semantic checks — same logic as validateScene() in TS.
    if isinstance(scene, dict):
        objects = scene.get("objects") or []
        timeline = scene.get("timeline") or []
        if isinstance(objects, list):
            ids = {o.get("id") for o in objects if isinstance(o, dict)}
            if isinstance(timeline, list):
                for i, ev in enumerate(timeline):
                    if not isinstance(ev, dict):
                        continue
                    target = ev.get("target")
                    if target and target not in ids:
                        errors.append(
                            f"timeline[{i}]: unknown target '{target}' at t={ev.get('at')}"
                        )
                    if ev.get("op") == "create" and not target:
                        errors.append(f"timeline[{i}]: create op missing target")
                    if ev.get("op") == "animate" and not ev.get("motion"):
                        errors.append(f"timeline[{i}]: animate op missing motion")

    return errors
