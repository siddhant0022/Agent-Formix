# Formix — Intelligent JD-Matched Resume Selector & Form-Filling Copilot

Formix eliminates repetitive manual data entry across modern job portals and application forms. It combines deterministic profile mapping, resume/JD ranking, retrieval-augmented answer generation, and human review so that an LLM never blindly submits a form or invents unsupported personal facts.

The system uses a hybrid **deterministic + RAG + human-in-the-loop** design. Exact profile facts and configured screening answers are applied without generation; open-ended fields use selected-resume context retrieved from ChromaDB; and uncertain or sensitive fields are surfaced for manual review. Formix fills visible fields but never clicks a site's Submit button.

**Current implementation highlights**

- Manifest V3 Chrome extension with popup, service worker, and page content script
- Multi-PDF upload, automatic JD ranking, manual resume selection, and JD-match score display
- LangGraph four-node form-planning workflow with deterministic routing and final validation
- ChromaDB cosine retrieval scoped to one selected `resume_id`
- Pydantic v2 request/response schemas and structured Gemini JSON parsing
- Open Shadow DOM traversal, accessible label resolution, and native/synthetic event dispatch
- Gold review highlights, amber `NEEDS_USER_INPUT` warnings, and inline `↻ Regenerate`
- Local JSON/binary storage plus Render cold-start reconstruction

---

## 1. End-to-End System Architecture

The implementation is organized into three tiers:

```mermaid
flowchart TD
    U["User"] --> P["Popup: popup.html + popup.js"]

    subgraph Browser["Browser Tier — Chrome Extension / Manifest V3"]
        P -->|"chrome.runtime.sendMessage(FILL_CURRENT_FORM)"| SW["background.js<br/>MV3 service worker"]
        SW -->|"chrome.scripting.executeScript(content.js)"| CS["content.js<br/>DOM + open Shadow DOM scraper"]
        CS -->|"EXTRACT_FORM"| SW
        SW -->|"FILL_ACTIONS"| CS
        P -->|"GET / PUT / POST / DELETE"| API
        P -->|"chrome.storage.local"| ST["apiBaseUrl, selectedResumeId"]
        P -->|"chrome.storage.session"| SES["lastFillResult"]
    end

    subgraph APITier["API & Orchestration Tier — FastAPI + LangGraph"]
        API["main.py<br/>FastAPI REST + CORS"]
        API --> RM["resume_manager.py<br/>PDF parse, profiles, startup reconcile"]
        API --> JM["jd_matcher.py<br/>lexical + vector + Gemini ranking"]
        API --> GR["graph.py<br/>LangGraph state machine"]
        API --> AM["application_manager.py<br/>history + CSV"]
        GR --> CL["classify"]
        CL --> MS["map_static"]
        MS --> RAG["rag_open_ended"]
        RAG --> VA["validate"]
    end

    subgraph Storage["Storage & AI Tier"]
        RM --> PDF["backend/data/resumes/*.pdf"]
        RM --> PRO["backend/data/profiles.json"]
        AM --> APP["backend/data/applications.json"]
        RM --> CH["backend/data/chroma_db/<br/>resume_context collection"]
        GR --> CH
        JM --> CH
        RM --> GEM["Google Gemini API<br/>gemini-2.5-flash"]
        GR --> GEM
        JM --> GEM
        EMB["Gemini embeddings<br/>models/gemini-embedding-001"] --> CH
    end

    SW -->|"POST /api/plan"| API
    SW -->|"POST /api/regenerate-field"| API
    SW -->|"GET /api/resumes/{id}/file"| API
    SW -->|"POST /api/applications"| API

    CS -->|"Native prototype setter + input/change"| DOM["Host page DOM"]
    CS -->|"mousedown/click/keydown + wait"| CUSTOM["React / Wiz custom controls"]
    CS -->|"DataTransfer + File"| FILE["Native resume file input"]
    CS -->|"Gold / amber badges + Regenerate"| HITL["Human review overlays"]
```

### Browser tier

- `popup.html` and `popup.js` provide:
  - PDF upload/drop, saved-resume list, manual resume selection, and automatic JD matching
  - `Fill Current Form` with fill/review counts and selected-resume score
  - Quick preferences and Quick Profile & Links
  - Backend URL switcher with Local and Render presets
  - Application history and CSV export
- `background.js` is the MV3 service worker. It queries the active tab, executes `content.js`, sends extraction/fill messages, calls the selected backend, retrieves resume binaries, creates application history records, and performs inline field regeneration.
- `content.js` traverses the document and open `shadowRoot` trees, resolves labels, extracts visible fields and JD text, dispatches events, attaches PDFs where supported, and adds review overlays.

### API and orchestration tier

- `main.py` defines FastAPI routes, CORS behavior, startup hooks, and HTTP error mapping.
- `models.py` defines Pydantic v2 schemas for form fields, planned actions, resume profiles, preferences, plans, regeneration requests, and application history.
- `resume_manager.py` extracts PDF text and links, creates canonical profile JSON, manages preferences, and reconstructs missing profiles/embeddings.
- `jd_matcher.py` ranks resumes using lexical overlap, Chroma cosine similarity, and a Gemini final ranking pass.
- `graph.py` compiles the LangGraph state machine.
- `application_manager.py` stores application records atomically and escapes spreadsheet formulas during CSV export.

### Storage and AI tier

- `backend/data/resumes/*.pdf` is the binary source of truth.
- `backend/data/profiles.json` stores resume profiles, shared `master_facts`, and screening preferences.
- `backend/data/applications.json` stores application history.
- `backend/data/chroma_db/` stores the `resume_context` collection.
- Google Gemini performs profile extraction, resume selection, and open-ended answer generation.
- Gemini embeddings are used for resume/JD similarity and RAG retrieval.

---

## 2. Request Lifecycle & Workflow

The following sequence describes an actual `Fill Current Form` click. Resume selection is performed by `jd_matcher.py` before the LangGraph graph runs; selection is not a graph node.

```mermaid
sequenceDiagram
    autonumber
    actor User
    participant Popup as popup.js
    participant Worker as background.js
    participant Content as content.js
    participant API as FastAPI main.py
    participant Rank as jd_matcher.py
    participant Graph as LangGraph graph.py
    participant Vector as ChromaDB
    participant Gemini as Google Gemini
    participant Page as Application page

    User->>Popup: Click Fill Current Form
    Popup->>Worker: chrome.runtime.sendMessage(FILL_CURRENT_FORM)
    Worker->>Worker: Query active HTTP(S) tab
    Worker->>Content: chrome.scripting.executeScript(content.js)
    Worker->>Content: EXTRACT_FORM
    Content->>Content: Traverse document + open shadowRoots
    Content->>Content: Resolve labels, options, limits, and filled state
    Content->>Content: Extract JD text and page metadata
    Content-->>Worker: fields + jobDescription + metadata

    Worker->>API: POST /api/plan
    API->>Rank: select_resume_with_score(job_description, resumes, resume_id)
    Rank->>Vector: Embed JD and query per-resume cosine distance
    Vector-->>Rank: Embedding similarity
    Rank->>Rank: Blend 75% vector + 25% lexical
    opt More than one candidate and Gemini configured
        Rank->>Gemini: Rank top five candidates
        Gemini-->>Rank: Selected resume ID
    end
    Rank-->>API: selected profile + score

    API->>Graph: invoke(fields, profile, JD, preferences)
    Graph->>Graph: classify fields
    Graph->>Graph: map_static deterministic facts/preferences
    Graph->>Vector: search unresolved field labels + JD
    Vector-->>Graph: Top resume passages
    opt Gemini configured and unresolved fields remain
        Graph->>Gemini: Generate grounded action JSON
        Gemini-->>Graph: LLMPlan actions
    end
    Graph->>Graph: validate options, limits, confidence, and review flags
    Graph-->>API: actions + warnings
    API-->>Worker: PlanResponse

    Worker->>API: GET selected resume PDF if file action exists
    API-->>Worker: application/pdf bytes
    Worker->>Content: FILL_ACTIONS
    Content->>Page: Native prototype setter + input/change
    Content->>Page: Synthetic mousedown/click/keydown for custom controls
    Content->>Page: DataTransfer + File for clear resume inputs
    Content-->>Worker: filled IDs + manual-upload IDs

    opt At least one field was filled
        Worker->>API: POST /api/applications
        API-->>Worker: ApplicationRecord
    end
    Worker-->>Popup: Fill result + selected resume + warnings
    Popup-->>User: Filled/review counts and field statuses
```

### State-machine details

The compiled graph contains four nodes:

1. `classify` routes fields into `static`, `open_ended`, or `strict_url`.
2. `map_static` applies canonical facts, configured preferences, aliases, URLs, and sensitive-field guardrails.
3. `rag_open_ended` retrieves selected-resume passages and asks Gemini to generate grounded answers for unresolved fields.
4. `validate` filters invalid actions, normalizes option choices, enforces character/word limits, and sets review flags.

The graph is linear: `START -> classify -> map_static -> rag_open_ended -> validate -> END`.

---

## 3. Internal Working: Hard Engineering Problems

### A. DOM, Open Shadow DOM, and Synthetic Event Binding

Setting `element.value = "..."` is not sufficient for React, Next.js, and many custom controls. Frameworks often keep an internal value tracker and ignore a direct property assignment that did not pass through the framework's expected event path.

Formix handles this with a layered strategy:

- `content.js` recursively walks the document and open `shadowRoot` trees.
- `fieldLabel()` resolves labels from native `<label>`, `aria-labelledby`, nearby labels, `aria-label`, placeholders, names, IDs, and enclosing question headings.
- `fieldDescription()` collects `aria-describedby`, `aria-description`, and nearby helper text.
- `fieldLimits()` extracts native `maxLength`, character limits, and word limits.
- `setNativeValue()` invokes the native HTML prototype setter (`HTMLInputElement.prototype.value`, `HTMLTextAreaElement.prototype.value`, or `HTMLSelectElement.prototype.value`) before dispatching bubbling `input` and `change` events. This bypasses the framework's value tracker while preserving the browser's native setter semantics.
- Custom controls receive `mousedown`, `click`, `keydown`, `input`, and `change` events.
- `role="listbox"` controls are opened, allowed to render portal options, queried after a 200 ms wait, matched to the desired option, and clicked.
- `role="combobox"` controls receive text/input events, wait 300 ms for async options, and select a visible matching option.
- `role="radiogroup"`, `role="radio"`, `role="checkbox"`, and native checkbox/radio controls are matched by normalized labels and clicked.
- Native `<select>` options are matched by label/value and selected.
- `contenteditable` and `role="textbox"` fields receive text plus `input`/`change`.

The current content script is injected into the top-level document only (`all_frames: false`). Cross-origin iframes and closed shadow roots are therefore not accessible. Open shadow roots are supported.

### B. PDF Hyperlink Annotation Extraction

`pypdf` text extraction captures visible resume text but does not reliably expose clickable URLs. Formix therefore scans each PDF page's `/Annots` array:

1. Resolve each annotation object.
2. Keep annotations whose `/Subtype` is `/Link`.
3. Read `/A` and then `/URI`.
4. Categorize domains:
   - `github.com` and `*.github.com` -> `github_url`
   - `linkedin.com` and `*.linkedin.com` -> `linkedin_url`
   - `leetcode.com` and `*.leetcode.com` -> `leetcode_url`
   - Other HTTP(S) URLs -> `portfolio_or_project_urls`

This allows URL fields to be filled even when the hyperlink was not included in extracted text.

### C. Deterministic Mapping, Alias Expansion, and RAG

Deterministic mapping is intentionally preferred for facts that should never be hallucinated:

- Canonical profile facts: name, email, phone, location, skills, experience, education, projects, certifications
- Shared `master_facts` merged into a selected profile at plan time
- Configured screening preferences: relocation, travel, work mode, ratings, authorization, notice period, CTC, graduation details, and preferred locations
- Explicit profile URLs

The graph expands aliases before matching technology options. Examples include:

- `MERN` -> MongoDB, Express, React, Node
- `MEAN` -> MongoDB, Express, Angular, Node
- `RAG` / `GenAI` -> LangChain, LangGraph, RAG, vector, Gemini, LLM
- `React JS`, `Next JS`, `Node JS`, and `Mongo DB` normalize to their common forms

For unresolved open-ended fields, `rag_open_ended` retrieves up to five selected-resume passages from ChromaDB, scoped by `resume_id`, and supplies those passages plus profile facts, full resume text, and the JD to Gemini. The model is instructed to use only explicit evidence and to return structured `LLMPlan` JSON.

### D. Anti-Hallucination and Human-in-the-Loop Guardrails

Formix applies multiple guardrails:

- Missing URL fields become `NEEDS_USER_INPUT` rather than guessed.
- Missing configured preferences become `NEEDS_USER_INPUT`.
- Sensitive identifiers are explicitly blocked:
  - PAN/Aadhaar
  - SSN
  - Passport number
  - Compensation details
  - Referral IDs
- Unresolved fields are skipped if Gemini is unavailable.
- Gemini `null` values are skipped.
- Choice fields are matched only against supplied options.
- Multi-checkbox values are normalized to supplied option labels.
- Word and character limits are enforced after generation.
- A generated action with confidence below `0.8` is marked for review.
- Narrative answers are marked for review and receive a gold highlight.
- `NEEDS_USER_INPUT` receives an amber highlight and reason.
- Formix never invokes a site's submit control.

The current UI does not add green outlines for high-confidence fields. High-confidence fields are applied silently; reviewable fields receive gold or amber overlays.

### E. Ephemeral Cloud Storage Resilience

Render's free tier may lose local files after sleep or redeploy. The startup hook in `main.py` runs:

1. `initialize_profile_store()` — migrate/normalize preferences and refresh PDF hyperlink facts.
2. `reconcile_resumes_from_disk()` — inspect every PDF in `backend/data/resumes/`.

For each PDF:

- If its `resume_id` is absent from `profiles.json`, extract text and links, parse profile facts, and write a new profile.
- If the profile already exists, reuse it.
- If Gemini is configured and ChromaDB lacks embeddings for that `resume_id`, chunk the resume text and re-index it.

The startup hook logs and continues if one resume cannot be restored. Embedding reconstruction requires `GEMINI_API_KEY`; profile reconstruction does not.

---

## 4. Tech Stack & Architectural Trade-Offs

| Choice | Why this tool | Alternatives and trade-off |
|---|---|---|
| **ChromaDB** | Embedded persistent vector database, zero external service, metadata filtering by `resume_id`, and a local/free-tier-friendly deployment. | Pinecone/Qdrant add network latency, credentials, and recurring cost. Plain keyword search is simpler but misses semantic phrasing. ChromaDB is suitable for one-user/small-team storage, not horizontal distributed retrieval. |
| **LangGraph** | Explicit state nodes separate classification, deterministic mapping, RAG generation, and validation. State transitions are visible and testable. | A single prompt is harder to audit and cannot guarantee deterministic routing. A linear LangChain chain has less explicit state/control and is weaker for a future conditional graph. |
| **FastAPI + Pydantic v2** | Automatic OpenAPI docs, async-capable request handling, clean dependency/error mapping, and strict schemas for 30+ form fields. Pydantic validators normalize preference lists and reject malformed data. | Flask/Express require more manual validation and documentation. Formix does not rely on `BeforeValidator`; it uses Pydantic `Field`, `field_validator`, and model validation. |
| **Manifest V3 extension** | Runs inside the user's authenticated browser session, avoiding server-side login walls, bot detection, and CAPTCHA problems. It can inspect and dispatch events in the current page. | Playwright/Selenium server-side automation requires a separate browser session and often fails on authenticated or bot-protected portals. The extension cannot access cross-origin iframes or closed shadow roots. |
| **Google Gemini Flash + embeddings** | Low-latency `gemini-2.5-flash` fits interactive form filling; Gemini embeddings support semantic resume/JD ranking and RAG. | Heavier reasoning models are slower and more expensive for this interactive workflow. Gemini does not make the system inherently factual: Formix applies evidence, option, limit, and review guardrails around it. |
| **Local JSON + binary storage** | Simple, inspectable, single-user storage with atomic temporary-file replacement. No database server or migration layer is required. | A relational database would improve concurrent transactions and queryability, but adds operational overhead for this local/free-tier design. |

### Why not a monolithic prompt?

A monolithic prompt would combine field classification, resume fact lookup, preferences, option matching, answer generation, limits, and guardrails. That is difficult to debug and can let unsupported facts leak into answers. Formix instead:

- routes fields deterministically before generation;
- retrieves only selected-resume passages;
- validates action shape and option membership;
- marks uncertain actions for review.

### Why not server-side browser automation?

Formix is intentionally a browser-side copilot. It can operate in a session where the user is already authenticated and can review answers before continuing. Server-side automation would need to reproduce authentication, handle CAPTCHA/bot defenses, and carry sensitive session state across a separate browser.

---

## 5. Project Structure

```text
form-filling-agent/
├── README.md
├── render.yaml
├── .gitignore
├── backend/
│   ├── .env.example
│   ├── requirements.txt
│   ├── app/
│   │   ├── __init__.py
│   │   ├── main.py                 # FastAPI routes, CORS, startup
│   │   ├── config.py               # paths, environment, limits
│   │   ├── models.py               # Pydantic v2 schemas
│   │   ├── resume_manager.py       # PDF/profile/link/index lifecycle
│   │   ├── vector_store.py         # ChromaDB collection + embeddings
│   │   ├── jd_matcher.py           # lexical/vector/Gemini ranking
│   │   ├── graph.py                # LangGraph state machine
│   │   └── application_manager.py  # history JSON + CSV
│   ├── data/
│   │   ├── resumes/                # PDF binary store
│   │   ├── profiles.json           # ignored generated profile data
│   │   ├── applications.json       # ignored generated history
│   │   └── chroma_db/              # ignored generated vectors
│   └── tests/
│       ├── test_planning.py
│       └── test_application_manager.py
└── extension/
    ├── manifest.json
    ├── popup.html
    ├── popup.css
    ├── popup.js
    ├── background.js
    ├── content.js
    └── icons/
        ├── icon16.png
        ├── icon48.png
        └── icon128.png
```

`backend/.env` and `.venv/` are ignored. `backend/data/profiles.json`, `backend/data/applications.json`, and generated `backend/data/chroma_db/*` are ignored. PDFs under `backend/data/resumes/` are not ignored, allowing a private repository to persist them for startup reconstruction.

---

## 6. API Reference

FastAPI also exposes interactive docs at `/docs` and `/redoc`.

| Method | Path | Purpose | Request / response |
|---|---|---|---|
| `GET` | `/` | Fast, immediate service health response | `{"service":"Formix API","status":"ok",...}` |
| `GET` | `/api/status` | Render health check and Gemini configuration status | Same status shape plus `gemini_configured` and `resume_count` |
| `GET` | `/api/resumes` | List saved resume summaries | `ResumeListResponse` |
| `POST` | `/api/resumes` | Upload and parse a PDF | Multipart `file`; max 15 MB; returns `ResumeListResponse` |
| `GET` | `/api/resumes/{resume_id}/file` | Download the saved PDF | `application/pdf` |
| `DELETE` | `/api/resumes/{resume_id}` | Delete profile, PDF, and Chroma embeddings | `{"status":"deleted"}` |
| `GET` | `/api/preferences` | Read current screening preferences | `ScreeningPreferences` |
| `PUT` | `/api/preferences` | Replace current screening preferences | Complete `ScreeningPreferences` JSON |
| `POST` | `/api/plan` | Rank resume and plan visible form actions | `PlanRequest` -> `PlanResponse` |
| `POST` | `/api/regenerate-field` | Generate a different grounded narrative answer | `RegenerateFieldRequest` -> `PlannedAction` |
| `GET` | `/api/applications` | List application history newest-first | `ApplicationRecord[]` |
| `POST` | `/api/applications` | Save a completed fill summary | `ApplicationCreate` -> `ApplicationRecord` (`201`) |
| `GET` | `/api/applications/export.csv` | Export history as CSV | `text/csv`; formula-leading strings are prefixed with `'` |

### Core schemas

- `FormField`: `id`, `label`, `type`, `required`, `already_filled`, `options`, `multiple`, `value`, `placeholder`, `description`, `max_length`, `max_chars`, `max_words`
- `PlanRequest`: `fields`, optional `job_description`, optional `resume_id`
- `PlanResponse`: selected resume identity, optional `selected_resume_score`, `actions`, `warnings`
- `PlannedAction`: `field_id`, `value`/`values`, `action_type`, `confidence`, `source`, `reason`, `needs_review`, `highlight`
- `ScreeningPreferences`: candidate screening answers and profile links
- `ApplicationCreate` / `ApplicationRecord`: company, role, URL, selected resume, fill/review counts, generated Q&A, ID, timestamp

The repository does **not** currently implement `/api/learned-qa` or `/api/generate-outreach`. The README intentionally documents only routes present in `backend/app/main.py`.

---

## 7. Local Development

### Prerequisites

- Python 3.11 or newer
- Google Chrome
- Optional Gemini API key

### Git Bash

```bash
cd /c/coding/form-filling-agent
python -m venv .venv
source .venv/Scripts/activate
python -m pip install -r backend/requirements.txt

export GEMINI_API_KEY="your-key"
export GEMINI_MODEL="gemini-2.5-flash"
export GEMINI_EMBEDDING_MODEL="models/gemini-embedding-001"

python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8765
```

### PowerShell

```powershell
Set-Location C:\coding\form-filling-agent
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r backend\requirements.txt

$env:GEMINI_API_KEY = "your-key"
$env:GEMINI_MODEL = "gemini-2.5-flash"
$env:GEMINI_EMBEDDING_MODEL = "models/gemini-embedding-001"

python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8765
```

The application does not automatically load `backend/.env`. Use environment variables or explicitly export the values from `.env.example`.

### Load the extension

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Choose **Load unpacked**.
4. Select the repository's `extension/` directory.
5. Open the extension on an application form.
6. Leave the backend URL at `http://127.0.0.1:8765`, or change it under **Quick preferences**.

Without `GEMINI_API_KEY`, Formix can use direct profile facts and lexical resume/JD matching. Semantic retrieval and generated answers require Gemini.

### Run tests

```bash
cd backend
python -m unittest discover -s tests -v
```

The tests cover application history, CSV escaping, preference migration, option matching, answer limits, and resume selection.

---

## 8. Render Deployment

The root `render.yaml` defines a free Python web service named `formix-api`:

- Runtime: `python`
- Plan: `free`
- Build: `pip install -r backend/requirements.txt`
- Start: `uvicorn backend.app.main:app --host 0.0.0.0 --port $PORT`
- Health check: `/api/status`
- Python: `3.11.9`
- Secret: `GEMINI_API_KEY`
- CORS: `ALLOWED_ORIGINS=*`

### Deploy

1. Push the repository to GitHub, including the private `backend/data/resumes/` PDFs if you want startup reconstruction.
2. In Render, create a Blueprint/Web Service from `render.yaml`.
3. Set `GEMINI_API_KEY` in Render's secret environment.
4. Deploy and wait for `/api/status` to return HTTP 200.
5. In the extension, open **Quick preferences**.
6. Enter `https://agent-formix.onrender.com` or use the **Render Cloud** preset.
7. Click **Save & Test**.

The popup uses `chrome.storage.local.apiBaseUrl`. It defaults to `http://127.0.0.1:8765`. `normalizeApiBaseUrl()` accepts HTTP(S) origins and strips trailing slashes.

The status request:

- shows `Waking up Formix server on Render...` after 3 seconds;
- aborts after 60 seconds if the service does not wake;
- preserves the local default when no saved URL exists.

Render's free-tier filesystem is ephemeral, so the startup reconciliation hook rebuilds missing profiles and embeddings from committed PDFs. The generated ChromaDB, profile JSON, and application JSON are intentionally ignored and are not treated as durable storage.

### CORS

`main.py` adds `CORSMiddleware` with:

- `allow_origins=["*"]` when `ALLOWED_ORIGINS=*`;
- `allow_origin_regex` for `chrome-extension://...` and `http(s)://localhost` / `127.0.0.1` ports;
- wildcard methods and headers.

For a stricter production deployment, set `ALLOWED_ORIGINS` to a comma-separated list of explicit origins rather than `*`.

---

## 9. Privacy, Safety, and Operational Notes

- Resume text and job descriptions are sent to Google Gemini when the key is configured.
- `GEMINI_API_KEY` remains on the backend; the extension never stores it.
- `backend/data/` contains personal resume and application data. Protect it and use a private repository if PDFs are committed.
- Scanned/image-only PDFs require OCR because `pypdf` extraction needs selectable text.
- Formix fills fields but never clicks Submit.
- The extension cannot access cross-origin iframes or closed shadow roots.
- Custom portal behavior varies; test each target site and review generated answers.
- The local backend binds to `127.0.0.1` by default. Do not expose it to a shared network without authentication and a deliberate CORS policy.
