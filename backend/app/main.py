from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import ValidationError
import re

from . import application_manager, resume_manager
from .config import BACKEND_HOST, BACKEND_PORT, GEMINI_API_KEY, MAX_RESUME_BYTES, RESUMES_DIR
from .graph import fill_graph, regenerate_field_answer
from .jd_matcher import select_resume_with_score
from .models import (
    ApplicationCreate,
    ApplicationRecord,
    PlanRequest,
    PlanResponse,
    PlannedAction,
    RegenerateFieldRequest,
    ResumeListResponse,
    ResumeSummary,
    ScreeningPreferences,
)

app = FastAPI(
    title="AI Form-Filling Agent",
    version="1.0.0",
    description="Local resume-grounded form planning API. It never submits forms.",
)
resume_manager.initialize_profile_store()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[],
    allow_origin_regex=r"^(chrome-extension://[a-p]{32}|http://(localhost|127\.0\.0\.1)(:\d+)?)$",
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type"],
)

@app.middleware("http")
async def reject_untrusted_origins(request, call_next):
    origin = request.headers.get("origin")
    allowed = r"^(chrome-extension://[a-p]{32}|http://(localhost|127\.0\.0\.1)(:\d+)?)$"
    if origin and not re.fullmatch(allowed, origin):
        return JSONResponse(status_code=403, content={"detail": "Origin not allowed."})
    return await call_next(request)


@app.get("/api/status")
def status() -> dict[str, object]:
    resumes, _ = resume_manager.list_resumes()
    return {
        "status": "ok",
        "gemini_configured": bool(GEMINI_API_KEY),
        "resume_count": len(resumes),
        "message": "Gemini is configured." if GEMINI_API_KEY else "Set GEMINI_API_KEY for semantic matching and generated answers.",
    }


@app.get("/api/resumes", response_model=ResumeListResponse)
def get_resumes() -> ResumeListResponse:
    resumes, _ = resume_manager.list_resumes()
    return ResumeListResponse(
        resumes=[
            ResumeSummary(
                id=resume.id,
                name=resume.name,
                filename=resume.filename,
                uploaded_at=resume.uploaded_at,
                warnings=resume.warnings,
            )
            for resume in resumes
        ]
    )


@app.get("/api/preferences", response_model=ScreeningPreferences)
def get_preferences() -> ScreeningPreferences:
    try:
        return resume_manager.get_screening_preferences()
    except (OSError, RuntimeError, ValidationError) as error:
        raise HTTPException(status_code=500, detail=f"Unable to load preferences: {error}") from error


@app.put("/api/preferences", response_model=ScreeningPreferences)
def update_preferences(preferences: ScreeningPreferences) -> ScreeningPreferences:
    try:
        return resume_manager.save_screening_preferences(preferences)
    except (OSError, RuntimeError) as error:
        raise HTTPException(status_code=500, detail=f"Unable to save preferences: {error}") from error


@app.get("/api/applications", response_model=list[ApplicationRecord])
def get_applications() -> list[ApplicationRecord]:
    try:
        return application_manager.list_applications()
    except RuntimeError as error:
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.get("/api/applications/export.csv")
def export_applications() -> Response:
    try:
        csv_content = application_manager.export_applications_csv(
            application_manager.list_applications()
        )
    except RuntimeError as error:
        raise HTTPException(status_code=500, detail=str(error)) from error
    return Response(
        content=csv_content,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="applications.csv"'},
    )


@app.post("/api/applications", response_model=ApplicationRecord, status_code=201)
def create_application(application: ApplicationCreate) -> ApplicationRecord:
    try:
        return application_manager.add_application(application)
    except RuntimeError as error:
        raise HTTPException(status_code=500, detail=str(error)) from error


@app.post("/api/regenerate-field", response_model=PlannedAction)
def regenerate_field(request: RegenerateFieldRequest) -> PlannedAction:
    if not GEMINI_API_KEY:
        raise HTTPException(status_code=503, detail="Gemini is not configured.")
    try:
        selected = resume_manager.get_resume(request.resume_id)
        _, master_facts = resume_manager.list_resumes()
        profile = selected.model_copy(
            update={"facts": {**selected.facts, **master_facts}}
        )
        return regenerate_field_answer(
            profile,
            request.field,
            request.job_description,
            resume_manager.get_screening_preferences().model_dump(),
            request.previous_answer,
        )
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"Answer regeneration failed: {error}") from error


@app.post("/api/resumes", response_model=ResumeListResponse)
async def upload_resume(file: UploadFile = File(...)) -> ResumeListResponse:
    if not file.filename or not file.filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=415, detail="Upload a PDF resume.")
    content = await file.read(MAX_RESUME_BYTES + 1)
    if len(content) > MAX_RESUME_BYTES:
        raise HTTPException(status_code=413, detail="PDF exceeds the 15 MB upload limit.")
    if not content.startswith(b"%PDF-"):
        raise HTTPException(status_code=415, detail="The uploaded file is not a valid PDF.")
    try:
        resume_manager.add_resume(file.filename, content)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"Resume processing failed: {error}") from error
    return get_resumes()


@app.get("/api/resumes/{resume_id}/file")
def download_resume(resume_id: str) -> FileResponse:
    try:
        profile = resume_manager.get_resume(resume_id)
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    path = RESUMES_DIR / f"{profile.id}.pdf"
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Saved resume file was not found.")
    return FileResponse(path, media_type="application/pdf", filename=profile.filename)


@app.delete("/api/resumes/{resume_id}")
def remove_resume(resume_id: str) -> dict[str, str]:
    try:
        resume_manager.delete_resume(resume_id)
    except KeyError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Resume removal failed: {error}") from error
    return {"status": "deleted"}


@app.post("/api/plan", response_model=PlanResponse)
def plan_fill(request: PlanRequest) -> PlanResponse:
    if not request.fields:
        raise HTTPException(status_code=422, detail="No visible form fields were found.")
    resumes, master_facts = resume_manager.list_resumes()
    try:
        selected, score = select_resume_with_score(
            request.job_description, resumes, request.resume_id
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    warnings = []
    try:
        profile = selected.model_copy(
            update={"facts": {**selected.facts, **master_facts}}
        )
        result = fill_graph.invoke(
            {
                "fields": request.fields,
                "profile": profile,
                "job_description": request.job_description[:12000],
                "screening_defaults": resume_manager.get_screening_preferences().model_dump(),
                "warnings": warnings,
            }
        )
    except Exception as error:
        raise HTTPException(status_code=502, detail=f"Fill planning failed: {error}") from error
    return PlanResponse(
        selected_resume_id=selected.id,
        selected_resume_name=selected.name,
        selected_resume_filename=selected.filename,
        selected_resume_score=score,
        actions=result.get("actions", []),
        warnings=result.get("warnings", []),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=BACKEND_HOST, port=BACKEND_PORT)
