import os
from pathlib import Path


APP_DIR = Path(__file__).resolve().parent
BACKEND_DIR = APP_DIR.parent
DATA_DIR = Path(os.getenv("FORM_FILL_DATA_DIR", BACKEND_DIR / "data")).resolve()
RESUMES_DIR = DATA_DIR / "resumes"
VECTOR_DIR = DATA_DIR / "chroma_db"
PROFILES_FILE = DATA_DIR / "profiles.json"
APPLICATIONS_FILE = DATA_DIR / "applications.json"

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
GEMINI_EMBEDDING_MODEL = os.getenv(
    "GEMINI_EMBEDDING_MODEL", "models/gemini-embedding-001"
)
ALLOWED_ORIGINS = os.getenv("ALLOWED_ORIGINS", "*").strip()
BACKEND_HOST = os.getenv("BACKEND_HOST", "127.0.0.1")
BACKEND_PORT = int(os.getenv("BACKEND_PORT", "8765"))
MAX_RESUME_BYTES = 15 * 1024 * 1024

for directory in (DATA_DIR, RESUMES_DIR, VECTOR_DIR):
    directory.mkdir(parents=True, exist_ok=True)

if not PROFILES_FILE.exists():
    PROFILES_FILE.write_text('{"resumes": {}, "master_facts": {}}\n', encoding="utf-8")

if not APPLICATIONS_FILE.exists():
    APPLICATIONS_FILE.write_text("[]\n", encoding="utf-8")
