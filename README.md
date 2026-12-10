<<<<<<< HEAD
# Ailex — AI Learning Experience

Foundational vision: see project_foundation.txt.

Stack:
- Frontend: Next.js (App Router) + TypeScript
- Renderer: PixiJS (framework-agnostic package)
- NVL: structured JSON, Zod-validated, compiled to wire format internally
- Backend: FastAPI (Python)
- LLM: Groq
- TTS: Groq (Orpheus/PlayAI voice)
- Alignment: whisperX (path A) / Groq STT round-trip (path B)

Layout:
- apps/web          — Next.js frontend
- apps/api          — FastAPI backend
- packages/nvl-schema — Zod schema + registry, source of truth
- packages/lpf-types  — Lesson Package Format types
- packages/renderer   — PixiJS renderer

Run:
  pnpm install
  cp .env.example .env  # fill GROQ_API_KEY
  pnpm dev:web   # http://localhost:3000
  pnpm dev:api   # http://localhost:8000/docs
=======
# AILEX
these is an Ai tutor
>>>>>>> 1458b2f90f6fc0bc882bbf694832389c495593a6
