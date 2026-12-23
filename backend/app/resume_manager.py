import json
import logging
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from uuid import uuid4

from langchain_google_genai import ChatGoogleGenerativeAI
from pypdf import PdfReader

from .config import GEMINI_API_KEY, GEMINI_MODEL, PROFILES_FILE, RESUMES_DIR
from .models import ResumeProfile, ScreeningPreferences
from .vector_store import vector_store

logger = logging.getLogger(__name__)


def _read_store() -> dict[str, Any]:
    try:
        data = json.loads(PROFILES_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise RuntimeError(f"Unable to read resume profile store: {error}") from error
    data.setdefault("resumes", {})
    data.setdefault("master_facts", {})
    data.setdefault("screening_defaults", {})
    return data


def _write_store(data: dict[str, Any]) -> None:
    temporary = PROFILES_FILE.with_suffix(".tmp")
    temporary.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    temporary.replace(PROFILES_FILE)


def _preferences_from_store(store: dict[str, Any]) -> ScreeningPreferences:
    saved: dict[str, Any] = {}
    master_facts = store.get("master_facts")
    if isinstance(master_facts, dict) and isinstance(master_facts.get("canonical_details"), dict):
        saved.update(master_facts["canonical_details"])
    for key in ("preferences", "canonical_details", "screening_defaults"):
        values = store.get(key)
        if isinstance(values, dict):
            saved.update(values)
    return ScreeningPreferences.model_validate(
        {**ScreeningPreferences().model_dump(), **saved}
    )


def initialize_profile_store() -> None:
    store = _read_store()
    merged = _preferences_from_store(store).model_dump()
    changed = merged != store.get("screening_defaults")
    store["screening_defaults"] = merged
    for resume_id, resume in store["resumes"].items():
        path = RESUMES_DIR / f"{resume_id}.pdf"
        if not path.is_file():
            continue
        facts = resume.setdefault("facts", {})
        for key, value in _extract_pdf_hyperlink_facts(path).items():
            if key == "portfolio_or_project_urls":
                updated = list(dict.fromkeys([*facts.get(key, []), *value]))
                if updated != facts.get(key):
                    facts[key] = updated
                    changed = True
            elif key not in facts:
                facts.setdefault(key, value)
                changed = True
    if changed:
        _write_store(store)


def reconcile_resumes_from_disk() -> dict[str, int]:
    """Restore profiles and embeddings for PDFs persisted in the repository."""
    store = _read_store()
    parsed = 0
    indexed = 0
    for path in sorted(RESUMES_DIR.glob("*.pdf")):
        resume_id = path.stem
        item = store["resumes"].get(resume_id)
        try:
            if item is None:
                text, hyperlink_facts = _extract_pdf_text(path)
                warnings: list[str] = []
                facts = extract_facts(text, warnings)
                facts.update(hyperlink_facts)
                profile = ResumeProfile(
                    id=resume_id,
                    name=path.stem[:120],
                    filename=path.name,
                    uploaded_at=datetime.fromtimestamp(
                        path.stat().st_mtime, tz=timezone.utc
                    ).isoformat(),
                    facts=facts,
                    text=text,
                    warnings=warnings,
                )
                store["resumes"][resume_id] = profile.model_dump()
                _write_store(store)
                parsed += 1
            else:
                profile = ResumeProfile.model_validate(item)
            if vector_store.available and not vector_store.has_resume_embeddings(resume_id):
                vector_store.add_resume(resume_id, profile.text)
                indexed += 1
        except Exception:
            logger.exception("Unable to restore resume '%s' from disk.", resume_id)
    return {"parsed": parsed, "indexed": indexed}


def get_screening_preferences() -> ScreeningPreferences:
    store = _read_store()
    return _preferences_from_store(store)


def save_screening_preferences(preferences: ScreeningPreferences) -> ScreeningPreferences:
    store = _read_store()
    store["screening_defaults"] = preferences.model_dump()
    _write_store(store)
    return preferences


def list_resumes() -> tuple[list[ResumeProfile], dict[str, Any]]:
    store = _read_store()
    profiles = [ResumeProfile.model_validate(item) for item in store["resumes"].values()]
    profiles.sort(key=lambda profile: profile.uploaded_at, reverse=True)
    return profiles, store["master_facts"]


def get_resume(resume_id: str) -> ResumeProfile:
    store = _read_store()
    item = store["resumes"].get(resume_id)
    if item is None:
        raise KeyError(f"Resume '{resume_id}' was not found.")
    return ResumeProfile.model_validate(item)


def extract_facts(text: str, warnings: list[str] | None = None) -> dict[str, Any]:
    facts: dict[str, Any] = {}
    email = re.search(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", text, re.I)
    phone = re.search(r"(?<!\w)(?:\+?\d[\d().\s-]{7,}\d)(?!\w)", text)
    if email:
        facts["email"] = email.group(0)
    if phone:
        facts["phone"] = phone.group(0).strip()

    if GEMINI_API_KEY:
        llm = ChatGoogleGenerativeAI(
            model=GEMINI_MODEL, temperature=0, google_api_key=GEMINI_API_KEY
        )
        response = llm.invoke(
            "Extract a canonical candidate profile from this resume. Return only valid JSON "
            "with keys name, email, phone, location, skills, experience, education, projects, "
            "and certifications. Use null or empty arrays for absent information. Do not infer "
            "or add facts that are not stated in the resume.\n"
            f"Resume text:\n{text[:20000]}"
        )
        content = response.content
        if isinstance(content, list):
            raw = "\n".join(
                str(part["text"])
                for part in content
                if isinstance(part, dict) and isinstance(part.get("text"), str)
            )
        else:
            raw = str(content)
        raw = re.sub(r"^\s*```(?:json)?\s*|\s*```\s*$", "", raw, flags=re.I).strip()
        try:
            start = raw.find("{")
            if start < 0:
                raise json.JSONDecodeError("No JSON object found", raw, 0)
            parsed, _ = json.JSONDecoder().raw_decode(raw[start:])
        except json.JSONDecodeError:
            if warnings is not None:
                warnings.append(
                    "Gemini returned invalid profile JSON; only directly detected resume facts were saved."
                )
        else:
            allowed_keys = {
                "name", "email", "phone", "location", "skills", "experience",
                "education", "projects", "certifications",
            }
            if isinstance(parsed, dict):
                canonical = {
                    key: value
                    for key, value in parsed.items()
                    if key in allowed_keys and value not in (None, "", [])
                }
                facts = {**canonical, **facts}
            elif warnings is not None:
                warnings.append(
                    "Gemini returned an invalid profile shape; only directly detected resume facts were saved."
                )
    return facts


def _categorize_hyperlinks(uris: list[str]) -> dict[str, Any]:
    facts: dict[str, Any] = {"portfolio_or_project_urls": []}
    for uri in dict.fromkeys(uri.strip() for uri in uris if uri.strip()):
        try:
            parsed = urlparse(uri)
        except ValueError:
            continue
        if parsed.scheme not in {"http", "https"} or not parsed.hostname:
            continue
        host = parsed.hostname.lower().removeprefix("www.")
        if host == "github.com" or host.endswith(".github.com"):
            facts.setdefault("github_url", uri)
        elif host == "linkedin.com" or host.endswith(".linkedin.com"):
            facts.setdefault("linkedin_url", uri)
        elif host == "leetcode.com" or host.endswith(".leetcode.com"):
            facts.setdefault("leetcode_url", uri)
        else:
            facts["portfolio_or_project_urls"].append(uri)
    if not facts["portfolio_or_project_urls"]:
        facts.pop("portfolio_or_project_urls")
    return facts


def _extract_pdf_hyperlink_facts(path: Path) -> dict[str, Any]:
    reader = PdfReader(str(path))
    uris = []
    for page in reader.pages:
        for annotation_ref in page.get("/Annots") or []:
            annotation = (
                annotation_ref.get_object()
                if hasattr(annotation_ref, "get_object")
                else annotation_ref
            )
            if annotation.get("/Subtype") != "/Link":
                continue
            action = annotation.get("/A")
            if action is None:
                continue
            action = action.get_object() if hasattr(action, "get_object") else action
            uri = action.get("/URI")
            if uri:
                uris.append(str(uri))
    return _categorize_hyperlinks(uris)


def _extract_pdf_text(path: Path) -> tuple[str, dict[str, Any]]:
    reader = PdfReader(str(path))
    text = "\n".join(page.extract_text() or "" for page in reader.pages).strip()
    if not text:
        raise ValueError(
            "No selectable text was found in this PDF. OCR scanned resumes before uploading."
        )
    return text, _extract_pdf_hyperlink_facts(path)


def add_resume(filename: str, content: bytes) -> ResumeProfile:
    resume_id = str(uuid4())
    safe_name = Path(filename).name
    destination = RESUMES_DIR / f"{resume_id}.pdf"
    destination.write_bytes(content)
    try:
        text, hyperlink_facts = _extract_pdf_text(destination)
        warnings: list[str] = []
        facts = extract_facts(text, warnings)
        facts.update(hyperlink_facts)
        profile = ResumeProfile(
            id=resume_id,
            name=Path(safe_name).stem[:120] or "Resume",
            filename=safe_name[:255],
            uploaded_at=datetime.now(timezone.utc).isoformat(),
            facts=facts,
            text=text,
            warnings=warnings,
        )
        store = _read_store()
        store["resumes"][resume_id] = profile.model_dump()
        _write_store(store)
    except Exception:
        destination.unlink(missing_ok=True)
        raise

    if vector_store.available:
        try:
            vector_store.add_resume(resume_id, text)
        except Exception:
            store = _read_store()
            store["resumes"].pop(resume_id, None)
            _write_store(store)
            destination.unlink(missing_ok=True)
            vector_store.remove_resume(resume_id)
            raise
    return profile


def delete_resume(resume_id: str) -> None:
    store = _read_store()
    item = store["resumes"].pop(resume_id, None)
    if item is None:
        raise KeyError(f"Resume '{resume_id}' was not found.")
    _write_store(store)
    (RESUMES_DIR / f"{resume_id}.pdf").unlink(missing_ok=True)
    vector_store.remove_resume(resume_id)


def resume_texts() -> dict[str, str]:
    profiles, _ = list_resumes()
    return {profile.id: profile.text for profile in profiles}
