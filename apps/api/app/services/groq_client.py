"""Thin Groq client stub. Real prompting + JSON schema enforcement arrives
with the NVL generation benchmark (Test #0 in the plan)."""
from typing import Any
import httpx
from app.core.config import settings

GROQ_BASE = "https://api.groq.com/openai/v1"


async def chat_json(messages: list[dict[str, str]], model: str | None = None) -> dict[str, Any]:
    if not settings.groq_api_key:
        raise RuntimeError("GROQ_API_KEY not set")
    async with httpx.AsyncClient(timeout=60) as client:
        resp = await client.post(
            f"{GROQ_BASE}/chat/completions",
            headers={"Authorization": f"Bearer {settings.groq_api_key}"},
            json={
                "model": model or settings.groq_model,
                "messages": messages,
                "response_format": {"type": "json_object"},
                "temperature": 0.2,
            },
        )
        resp.raise_for_status()
        return resp.json()
