from uuid import uuid4
from fastapi import APIRouter, HTTPException
from app.models.schemas import LessonRequest, LessonJobStatus

router = APIRouter(prefix="/lessons", tags=["lessons"])

# In-memory placeholder. Real job store arrives with the orchestration service.
_JOBS: dict[str, LessonJobStatus] = {}


@router.post("", response_model=LessonJobStatus, status_code=202)
def create_lesson(req: LessonRequest) -> LessonJobStatus:
    job_id = uuid4().hex
    job = LessonJobStatus(
        job_id=job_id,
        status="requested",
        progress=0,
        message=f"Queued lesson for topic: {req.topic}",
    )
    _JOBS[job_id] = job
    return job


@router.get("/{job_id}", response_model=LessonJobStatus)
def get_lesson_status(job_id: str) -> LessonJobStatus:
    job = _JOBS.get(job_id)
    if not job:
        raise HTTPException(status_code=404, detail="job not found")
    return job
