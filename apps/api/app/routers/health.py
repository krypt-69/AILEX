from fastapi import APIRouter
from app.core.config import settings

router = APIRouter()


@router.get("/health")
def health() -> dict:
    return {
        "ok": True,
        "groq_configured": bool(settings.groq_api_key),
        "model": settings.groq_model,
    }
