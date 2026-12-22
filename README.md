# AI Form-Filling Agent

A local FastAPI + LangGraph + Gemini service and Chrome Manifest V3 extension for filling visible web-form steps using stored PDF resumes. The extension proposes answers and marks low-confidence suggestions for review; it never clicks a submit button.

## Backend setup

1. Use Python 3.11 or newer.
2. In `backend`, create and activate a virtual environment, then install `requirements.txt`.
3. Set `GEMINI_API_KEY` in your environment (or copy `.env.example` to `.env` and export its values; the app does not load `.env` automatically).
4. Start the API from the project root with `python -m uvicorn backend.app.main:app --host 127.0.0.1 --port 8765`, or from `backend` with `python -m uvicorn app.main:app --host 127.0.0.1 --port 8765`.
5. Upload PDF resumes in the extension popup. Local extracted resume data is stored under `backend/data`; protect this directory as it contains personal information.

Without a Gemini key, the API can still use directly parsed resume facts and lexical resume/JD matching, but semantic retrieval and generated answers are unavailable. With a key configured, resume text and job descriptions are sent to Google Gemini for profile extraction, resume matching, and grounded answer generation. If Gemini returns malformed profile JSON, the resume is still saved using directly detected facts and the popup displays a warning. Scanned/image-only PDFs need OCR before upload. `master_facts` in `backend/data/profiles.json` can hold manually verified facts shared across resumes; shared facts override parsed resume facts when planning.

## Chrome extension

1. Open `chrome://extensions`, enable **Developer mode**, and choose **Load unpacked**.
2. Select the `extension` folder.
3. Visit an application form, open the extension, choose a resume or leave **Let AI choose the best match**, and click **Fill Current Form**. The popup shows a similarity score after an automatic JD-based selection.
4. Review highlighted fields. For a multi-step application, advance the site yourself and click **Fill Current Form** again. The agent does not navigate away or submit.
5. The popup remembers the last fill summary for the current tab during the browser session and distinguishes newly filled fields from fields that were already populated. Saved resumes remain in the local backend data folder across popup and server restarts.
6. Clearly labeled standard resume file inputs receive the selected saved PDF when you click **Fill current step**. Other file inputs are left for manual review so the resume is not attached to the wrong question. Google Forms Drive Picker questions require a manual upload; the agent highlights those questions and lists them for review. **Download selected resume** provides the PDF for the site's own file picker.
7. Use **Quick preferences** to edit locally stored screening answers, academic details, CTC, and notice period; **Quick Profile & Links** saves GitHub, LinkedIn, portfolio URLs, tech stack, and preferred work locations. Resume-grounded narrative suggestions use a concise STAR-style answer with a gold review highlight and a **Regenerate** control. Application history stores filled-form summaries and generated Q&A locally for review and CSV export.

The extension supports standard inputs and selects, Google Forms custom dropdowns, textareas, accessible radio and multi-checkbox groups, contenteditable fields, hidden native file inputs, and open shadow roots. PDF hyperlink annotations are extracted into GitHub, LinkedIn, LeetCode, and portfolio/project profile facts. Cross-origin iframes and closed shadow roots are inaccessible to the extension's current content script. Form responses are saved by the website only when you submit them yourself; the agent does not submit. Test answers before relying on them; the agent does not make employment, legal, or other personal declarations without resume evidence.

## Local API

- `GET /api/status`
- `GET /api/resumes`
- `GET /api/preferences`
- `PUT /api/preferences` (complete `ScreeningPreferences` JSON object)
- `GET /api/applications`
- `GET /api/applications/export.csv`
- `POST /api/applications` (local application-history record)
- `POST /api/regenerate-field` (generate a fresh resume-grounded narrative answer)
- `POST /api/resumes` (multipart field `file`, PDF, maximum 15 MB)
- `DELETE /api/resumes/{resume_id}`
- `POST /api/plan` (visible fields, optional job description and selected resume id)

The service binds to loopback by default. Do not expose it to a network or store resume data in a shared directory.
