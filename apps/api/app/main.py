from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.core.config import settings
from app.routers import health, lessons

app = FastAPI(title="Ailex API", version="0.0.1")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.web_origin],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(lessons.router)


@app.get("/")
def root() -> dict:
    return {"name": "ailex-api", "docs": "/docs"}
