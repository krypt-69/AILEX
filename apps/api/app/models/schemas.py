from typing import Any, Literal
from pydantic import BaseModel, Field


class SceneObject(BaseModel):
    id: str
    type: str
    geometry: dict[str, Any] | None = None
    properties: dict[str, Any] | None = None
    position: dict[str, float] | None = None


class TimelineEvent(BaseModel):
    op: Literal["create", "set", "define", "animate", "relate", "present", "control", "delete", "group"]
    target: str | None = None
    at: float = Field(ge=0)
    duration: float | None = Field(default=None, ge=0)
    motion: Literal["move", "fade", "draw", "rotate"] | None = None
    easing: Literal["linear", "easeIn", "easeOut", "easeInOut"] | None = None
    kind: str | None = None
    text: str | None = None
    props: dict[str, Any] | None = None


class Scene(BaseModel):
    nvl_version: Literal["0.1"] = "0.1"
    scene_id: str
    objects: list[SceneObject]
    timeline: list[TimelineEvent]


class LessonRequest(BaseModel):
    topic: str = Field(min_length=3, max_length=300)


class LessonJobStatus(BaseModel):
    job_id: str
    status: Literal[
        "requested", "planning", "script", "visuals",
        "validation", "audio", "alignment", "packaging",
        "ready", "failed",
    ]
    progress: int = 0
    message: str | None = None
    lesson_id: str | None = None
