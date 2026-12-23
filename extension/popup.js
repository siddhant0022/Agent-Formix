const DEFAULT_API_BASE_URL = "http://127.0.0.1:8765";
const RENDER_API_BASE_URL = "https://agent-formix.onrender.com";
let backend = DEFAULT_API_BASE_URL;
const statusEl = document.getElementById("api-status");
const countEl = document.getElementById("resume-count");
const resumeSelect = document.getElementById("resume-select");
const resumesList = document.getElementById("resumes-list");
const fillButton = document.getElementById("fill-button");
const fillButtonLabel = document.getElementById("fill-button-label");
const fileInput = document.getElementById("resume-file");
const dropZone = document.getElementById("drop-zone");
const uploadProgress = document.getElementById("upload-progress");
const uploadProgressBar = document.getElementById("upload-progress-bar");
const uploadProgressLabel = document.getElementById("upload-progress-label");
const messageEl = document.getElementById("message");
const results = document.getElementById("results");
const resultsBody = document.getElementById("results-body");
const preferencesMessage = document.getElementById("preferences-message");
const historyList = document.getElementById("history-list");
const historyMessage = document.getElementById("history-message");
let loadedPreferences = {};
const preferenceFields = {
  open_to_relocate: "pref-relocate",
  willing_to_travel: "pref-travel",
  work_mode_preference: "pref-work-mode",
  communication_rating_out_of_5: "pref-communication-5",
  communication_rating_out_of_10: "pref-communication-10",
  english_proficiency_rating_out_of_5: "pref-english-5",
  english_proficiency_rating_out_of_10: "pref-english-10",
  english_proficiency_text: "pref-english-text",
  availability_to_join: "pref-availability",
  notice_period: "pref-notice-period",
  legally_authorized_to_work: "pref-authorized",
  require_visa_sponsorship: "pref-visa",
  night_shift: "pref-night-shift",
  expected_role: "pref-role",
  tenth_percentage: "pref-tenth",
  twelfth_percentage: "pref-twelfth",
  cgpa: "pref-cgpa",
  graduation_month_year: "pref-graduation",
  current_ctc: "pref-current-ctc",
  expected_ctc: "pref-ctc",
  github_url: "pref-github-url",
  linkedin_url: "pref-linkedin-url",
  portfolio_url: "pref-portfolio-url",
  tech_stack: "pref-tech-stack",
  preferred_locations: "pref-preferred-locations",
};

let selectedResumeId = "";
let resumes = [];
let lastResult = null;
let backendConnected = false;
let userIdPromise;

async function getUserId() {
  if (!userIdPromise) {
    userIdPromise = (async () => {
      const { userId } = await chrome.storage.local.get("userId");
      if (userId) return userId;
      const generated = crypto.randomUUID();
      await chrome.storage.local.set({ userId: generated });
      return generated;
    })();
  }
  return userIdPromise;
}

async function getFormixHeaders(headers = {}) {
  return {
    ...headers,
    "X-Formix-User": await getUserId(),
  };
}

function normalizeApiBaseUrl(value) {
  const normalized = String(value || "").trim().replace(/\/+$/, "");
  try {
    const url = new URL(normalized);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    return url.origin;
  } catch {
    return "";
  }
}

async function getApiBaseUrl() {
  const { apiBaseUrl } = await chrome.storage.local.get("apiBaseUrl");
  return normalizeApiBaseUrl(apiBaseUrl) || DEFAULT_API_BASE_URL;
}

function backendDisplayName(baseUrl) {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
}

async function fetchApiStatus(baseUrl, onWake) {
  const controller = new AbortController();
  let timedOut = false;
  const wakeTimer = setTimeout(() => onWake?.(), 3000);
  const timeoutTimer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 60000);
  try {
    const response = await fetch(`${baseUrl}/api/status`, {
      signal: controller.signal,
      headers: await getFormixHeaders(),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.detail || `Backend returned ${response.status}.`);
    }
    return result;
  } catch (error) {
    if (timedOut) {
      throw new Error("Formix server did not wake within 60 seconds.");
    }
    throw error;
  } finally {
    clearTimeout(wakeTimer);
    clearTimeout(timeoutTimer);
  }
}

function setMessage(text, isError = false) {
  messageEl.textContent = text;
  messageEl.classList.toggle("error", isError);
}

function selectedResume() {
  return resumes.find((resume) => resume.id === selectedResumeId) || null;
}

function setSelectedResume(id) {
  selectedResumeId = id || "";
  resumeSelect.value = selectedResumeId;
  chrome.storage.local.set({ selectedResumeId });
  renderResumes();
}

function renderResumes() {
  resumesList.replaceChildren();
  const autoButton = document.createElement("button");
  autoButton.type = "button";
  autoButton.className = `secondary-button auto-match${selectedResumeId ? "" : " is-active"}`;
  autoButton.textContent = "✦  Let AI choose the best match";
  autoButton.setAttribute("aria-pressed", String(!selectedResumeId));
  autoButton.addEventListener("click", () => setSelectedResume(""));
  resumesList.append(autoButton);

  if (!resumes.length) {
    const empty = document.createElement("p");
    empty.className = "empty-resumes";
    empty.textContent = "Upload a PDF resume to start filling forms.";
    resumesList.append(empty);
    return;
  }

  resumes.forEach((resume, index) => {
    const card = document.createElement("article");
    card.className = `resume-card${selectedResumeId === resume.id ? " is-selected" : ""}`;
    card.style.setProperty("--card-index", index);

    const main = document.createElement("div");
    main.className = "resume-main";
    const copy = document.createElement("div");
    copy.style.minWidth = "0";
    const name = document.createElement("div");
    name.className = "resume-name";
    name.textContent = resume.name;
    const filename = document.createElement("div");
    filename.className = "resume-filename";
    filename.textContent = resume.filename;
    copy.append(name, filename);
    main.append(copy);

    if (lastResult?.selectedResumeId === resume.id &&
        Number.isFinite(lastResult.selectedResumeScore)) {
      const match = document.createElement("span");
      match.className = "resume-fit";
      match.textContent = `${Math.round(lastResult.selectedResumeScore * 100)}% JD match`;
      match.title = "Calculated from resume/JD similarity, not a guarantee of fit.";
      main.append(match);
    }

    const actions = document.createElement("div");
    actions.className = "resume-actions";
    const useButton = document.createElement("button");
    useButton.type = "button";
    useButton.className = `mini-button${selectedResumeId === resume.id ? " is-active" : ""}`;
    useButton.textContent = selectedResumeId === resume.id ? "Selected" : "Use this resume";
    useButton.setAttribute("aria-pressed", String(selectedResumeId === resume.id));
    useButton.addEventListener("click", () => setSelectedResume(resume.id));

    const downloadButton = document.createElement("button");
    downloadButton.type = "button";
    downloadButton.className = "mini-button";
    downloadButton.textContent = "Download";
    downloadButton.addEventListener("click", () => downloadResume(resume));

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "mini-button remove";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => deleteResume(resume));
    actions.append(useButton, downloadButton, removeButton);
    card.append(main, actions);
    resumesList.append(card);
  });
}

function renderHistory(applications) {
  historyList.replaceChildren();
  if (!applications.length) {
    const empty = document.createElement("p");
    empty.className = "history-empty";
    empty.textContent = "Filled applications will appear here.";
    historyList.append(empty);
    return;
  }
  applications.forEach((application, index) => {
    const card = document.createElement("article");
    card.className = "history-card";
    card.style.setProperty("--card-index", index);
    const heading = document.createElement("h3");
    heading.textContent = `${application.company} · ${application.role}`;
    const meta = document.createElement("p");
    meta.className = "history-meta";
    const timestamp = new Date(application.timestamp);
    const dateText = Number.isNaN(timestamp.getTime()) ? application.timestamp : timestamp.toLocaleString();
    meta.textContent = `${dateText} · ${application.selected_resume}`;
    const link = document.createElement("a");
    link.href = application.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.className = "history-meta";
    link.textContent = application.url;
    const counts = document.createElement("p");
    counts.className = "history-counts";
    counts.textContent = `${application.filled_count} filled · ${application.needs_review_count} to review`;
    card.append(heading, meta, link, counts);

    if (application.generated_qa?.length) {
      const details = document.createElement("details");
      details.className = "history-qa";
      const summary = document.createElement("summary");
      summary.textContent = `Generated Q&A · ${application.generated_qa.length}`;
      details.append(summary);
      for (const item of application.generated_qa) {
        const answer = document.createElement("div");
        answer.className = "history-answer";
        const question = document.createElement("strong");
        question.textContent = item.question;
        const response = document.createElement("p");
        response.textContent = item.answer;
        answer.append(question, response);
        details.append(answer);
      }
      card.append(details);
    }
    historyList.append(card);
  });
}

async function loadHistory() {
  historyMessage.textContent = "Loading application history…";
  historyMessage.classList.remove("error");
  const response = await fetch(`${backend}/api/applications`, {
    headers: await getFormixHeaders(),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || `Could not load history (${response.status}).`);
  renderHistory(data);
  historyMessage.textContent = "";
}

async function downloadHistoryCsv() {
  const button = document.getElementById("download-history-csv");
  button.disabled = true;
  try {
    const response = await fetch(`${backend}/api/applications/export.csv`, {
      headers: await getFormixHeaders(),
    });
    if (!response.ok) {
      const error = await response.json();
      throw new Error(error.detail || `CSV export failed (${response.status}).`);
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "applications.csv";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) {
    historyMessage.textContent = error.message;
    historyMessage.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

async function loadResumes() {
  const response = await fetch(`${backend}/api/resumes`, {
    headers: await getFormixHeaders(),
  });
  if (!response.ok) throw new Error(`Could not load resumes (${response.status}).`);
  const data = await response.json();
  resumes = data.resumes || [];
  const saved = await chrome.storage.local.get("selectedResumeId");
  selectedResumeId = resumes.some((resume) => resume.id === saved.selectedResumeId)
    ? saved.selectedResumeId : "";
  resumeSelect.replaceChildren(new Option("Best match for this job", ""));
  for (const resume of resumes) resumeSelect.add(new Option(resume.name, resume.id));
  resumeSelect.value = selectedResumeId;
  countEl.textContent = `${resumes.length} saved`;
  fillButton.disabled = resumes.length === 0 || !backendConnected;
  renderResumes();
}

function animateCount(element, target) {
  const start = performance.now();
  const duration = 500;
  function frame(now) {
    const progress = Math.min((now - start) / duration, 1);
    element.textContent = String(Math.round(target * (1 - Math.pow(1 - progress, 3))));
    if (progress < 1) requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}

function renderResult(response) {
  const actions = response.actions || [];
  const reviewActions = actions.filter((action) =>
    !action.alreadyFilled &&
    (action.needs_review || action.manualUpload || action.action_type === "needs_user_input" ||
      (action.action_type === "file" && !action.applied))
  );
  document.getElementById("result-summary").textContent =
    `${response.filled || 0} filled · ${reviewActions.length} review`;
  animateCount(document.getElementById("filled-count"), response.filled || 0);
  animateCount(document.getElementById("review-count"), reviewActions.length);
  document.getElementById("selected-resume-result").textContent = response.resumeName || "—";
  results.hidden = false;
  results.classList.remove("is-collapsed");
  document.getElementById("results-toggle").setAttribute("aria-expanded", "true");
  resultsBody.hidden = false;

  const list = document.getElementById("result-list");
  list.replaceChildren();
  for (const action of actions) {
    const item = document.createElement("li");
    let status;
    if (action.action_type === "needs_user_input") {
      status = action.reason || "Your input is needed";
    } else if (action.manualUpload) {
      status = `Manual upload required — ${action.reason}`;
    } else if (action.action_type === "file" && !action.applied) {
      status = "Resume attachment failed — attach it manually";
    } else if (action.alreadyFilled) {
      status = "Already filled";
    } else if (action.needs_review) {
      status = action.applied ? "AI suggestion filled — review before continuing" : "Review suggested";
    } else if (action.applied) {
      status = "Filled";
    } else {
      status = "Not changed";
    }
    item.textContent = `${action.label}: ${status}`;
    if (action.needs_review || action.manualUpload ||
        action.action_type === "needs_user_input" ||
        (action.action_type === "file" && !action.applied)) {
      item.className = "review";
    } else if (action.applied) {
      item.className = "filled";
    }
    list.append(item);
  }

  const warnings = (response.warnings || []).join(" ");
  const fileNeedsReview = actions.some((action) =>
    action.manualUpload || (action.action_type === "file" && !action.applied)
  );
  const suffix = fileNeedsReview ? " A file upload needs your attention." : "";
  setMessage(`${response.resumeName ? `${response.resumeName} selected. ` : ""}Review this step before continuing.${suffix}${warnings ? ` ${warnings}` : ""}`);
}

async function restoreLastResult() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const { lastFillResult } = await chrome.storage.session.get("lastFillResult");
  if (!tab || !lastFillResult || lastFillResult.tabId !== tab.id ||
      lastFillResult.url !== tab.url || Date.now() - lastFillResult.savedAt > 30 * 60 * 1000) return;
  lastResult = lastFillResult;
  if (lastResult.selectedResumeId && resumes.some((resume) => resume.id === lastResult.selectedResumeId)) {
    selectedResumeId = lastResult.selectedResumeId;
    resumeSelect.value = selectedResumeId;
  }
  renderResumes();
  renderResult(lastFillResult);
}

async function loadPreferences() {
  const response = await fetch(`${backend}/api/preferences`, {
    headers: await getFormixHeaders(),
  });
  if (!response.ok) throw new Error(`Could not load preferences (${response.status}).`);
  const preferences = await response.json();
  loadedPreferences = preferences;
  for (const [key, id] of Object.entries(preferenceFields)) {
    const element = document.getElementById(id);
    const value = preferences[key];
    element.value = Array.isArray(value)
      ? value.join(", ")
      : value === null || value === undefined ? "" : String(value);
  }
  document.getElementById("save-preferences").disabled = false;
}

async function initialize() {
  await getUserId();
  backend = await getApiBaseUrl();
  document.getElementById("backend-url").value = backend;
  try {
    const status = await fetchApiStatus(backend, () => {
      statusEl.querySelector("span:last-child").textContent =
        "Waking up Formix server on Render...";
    });
    backendConnected = true;
    statusEl.classList.add("is-connected");
    statusEl.querySelector("span:last-child").textContent = status.gemini_configured
      ? `${backendDisplayName(backend)} · Gemini ready`
      : `${backendDisplayName(backend)} · Gemini not configured`;
    await loadResumes();
    await restoreLastResult();
  } catch (error) {
    backendConnected = false;
    statusEl.classList.add("is-error");
    statusEl.querySelector("span:last-child").textContent =
      `Backend offline · ${backendDisplayName(backend)}`;
    setMessage(error.message, true);
    fillButton.disabled = true;
    return;
  }
  try {
    await loadPreferences();
  } catch (error) {
    document.getElementById("save-preferences").disabled = true;
    preferencesMessage.textContent = "Preferences API unavailable. Restart the backend to enable editing.";
    preferencesMessage.classList.add("error");
  }
}

async function uploadResume(file) {
  if (!file || !/\.pdf$/i.test(file.name) || file.type && file.type !== "application/pdf") {
    setMessage("Choose a PDF resume.", true);
    return;
  }
  const form = new FormData();
  form.append("file", file);
  uploadProgress.hidden = false;
  uploadProgressBar.style.width = "0%";
  uploadProgressLabel.textContent = "Uploading · 0%";
  setMessage("Uploading and parsing your resume…");
  const request = new XMLHttpRequest();
  request.open("POST", `${backend}/api/resumes`);
  request.setRequestHeader("X-Formix-User", await getUserId());
  request.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    const percent = Math.round((event.loaded / event.total) * 100);
    uploadProgressBar.style.width = `${percent}%`;
    uploadProgressLabel.textContent = `Uploading · ${percent}%`;
  };
  request.onload = async () => {
    try {
      const result = JSON.parse(request.responseText);
      if (request.status < 200 || request.status >= 300) {
        throw new Error(result.detail || `Upload failed (${request.status}).`);
      }
      await loadResumes();
      const added = (result.resumes || []).find((resume) => resume.filename === file.name);
      if (added) setSelectedResume(added.id);
      const warning = added?.warnings?.length ? ` ${added.warnings.join(" ")}` : "";
      setMessage(`Resume saved.${warning}`);
    } catch (error) {
      setMessage(error.message, true);
    } finally {
      fileInput.value = "";
      setTimeout(() => { uploadProgress.hidden = true; }, 500);
    }
  };
  request.onerror = () => {
    setMessage("Resume upload failed. Check that the Formix backend is running.", true);
    uploadProgress.hidden = true;
  };
  request.send(form);
}

async function downloadResume(resume) {
  setMessage(`Preparing ${resume.name} for download…`);
  try {
    const response = await fetch(
      `${backend}/api/resumes/${encodeURIComponent(resume.id)}/file`,
      { headers: await getFormixHeaders() }
    );
    const result = response.ok ? null : await response.json();
    if (!response.ok) throw new Error(result?.detail || `Download failed (${response.status}).`);
    const blobUrl = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = blobUrl;
    anchor.download = resume.filename || "resume.pdf";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    setMessage("Resume downloaded.");
  } catch (error) {
    setMessage(error.message, true);
  }
}

async function deleteResume(resume) {
  if (!window.confirm(`Permanently remove "${resume.name}" and its local data?`)) return;
  try {
    const response = await fetch(
      `${backend}/api/resumes/${encodeURIComponent(resume.id)}`,
      {
        method: "DELETE",
        headers: await getFormixHeaders(),
      }
    );
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || `Removal failed (${response.status}).`);
    if (selectedResumeId === resume.id) {
      selectedResumeId = "";
      await chrome.storage.local.set({ selectedResumeId: "" });
    }
    if (lastResult?.selectedResumeId === resume.id) lastResult = null;
    await loadResumes();
    results.hidden = true;
    setMessage("Resume removed.");
  } catch (error) {
    setMessage(error.message, true);
  }
}

async function saveBackendUrl() {
    const input = document.getElementById("backend-url");
    const button = document.getElementById("save-backend-url");
    const statusMessage = document.getElementById("backend-status-message");
    const baseUrl = normalizeApiBaseUrl(input.value);
    if (!baseUrl) {
      statusMessage.textContent = "Enter a valid http:// or https:// backend URL.";
      statusMessage.classList.add("error");
      return;
    }
    button.disabled = true;
    statusMessage.classList.remove("error");
    statusMessage.textContent = "Testing Formix connection…";
    try {
      await chrome.storage.local.set({ apiBaseUrl: baseUrl });
      backend = baseUrl;
      input.value = baseUrl;
      const status = await fetchApiStatus(baseUrl, () => {
        statusMessage.textContent = "Waking up Formix server on Render...";
      });
      backendConnected = true;
      statusEl.classList.remove("is-error");
      statusEl.classList.add("is-connected");
      statusEl.querySelector("span:last-child").textContent = status.gemini_configured
        ? `${backendDisplayName(baseUrl)} · Gemini ready`
        : `${backendDisplayName(baseUrl)} · Gemini not configured`;
      statusMessage.textContent = "Formix backend connected.";
      await loadResumes();
      await loadPreferences();
    } catch (error) {
      backendConnected = false;
      statusEl.classList.add("is-error");
      statusEl.querySelector("span:last-child").textContent =
        `Backend offline · ${backendDisplayName(baseUrl)}`;
      statusMessage.textContent = error.message;
      statusMessage.classList.add("error");
      fillButton.disabled = true;
    } finally {
      button.disabled = false;
    }
}

async function savePreferences(event) {
  event.preventDefault();
  const button = document.getElementById("save-preferences");
  button.disabled = true;
  preferencesMessage.textContent = "Saving preferences…";
  preferencesMessage.classList.remove("error");
  const preferences = { ...loadedPreferences };
  for (const [key, id] of Object.entries(preferenceFields)) {
    const value = document.getElementById(id).value.trim();
    preferences[key] = ["tech_stack", "preferred_locations"].includes(key)
      ? value.split(/[,\n|]/).map((item) => item.trim()).filter(Boolean)
      : value || null;
  }
  try {
    const response = await fetch(`${backend}/api/preferences`, {
      method: "PUT",
      headers: await getFormixHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(preferences),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.detail || `Save failed (${response.status}).`);
    loadedPreferences = result;
    preferencesMessage.textContent = "Preferences saved on this device.";
  } catch (error) {
    preferencesMessage.textContent = error.message;
    preferencesMessage.classList.add("error");
  } finally {
    button.disabled = false;
  }
}

function setActiveTab(tabName) {
  for (const name of ["resumes", "preferences", "history"]) {
    const active = name === tabName;
    document.getElementById(`tab-${name}`).classList.toggle("is-active", active);
    document.getElementById(`tab-${name}`).setAttribute("aria-selected", String(active));
    document.getElementById(`pane-${name}`).hidden = !active;
  }
  if (tabName === "history") {
    loadHistory().catch((error) => {
      historyMessage.textContent = error.message;
      historyMessage.classList.add("error");
    });
  }
}

resumeSelect.addEventListener("change", () => setSelectedResume(resumeSelect.value));
fileInput.addEventListener("change", () => uploadResume(fileInput.files?.[0]));
dropZone.addEventListener("click", (event) => {
  if (event.target !== fileInput) fileInput.click();
});
dropZone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    fileInput.click();
  }
});
for (const eventName of ["dragenter", "dragover"]) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  });
}
for (const eventName of ["dragleave", "drop"]) {
  dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
  });
}
dropZone.addEventListener("drop", (event) => uploadResume(event.dataTransfer?.files?.[0]));
document.getElementById("preferences-form").addEventListener("submit", savePreferences);
document.getElementById("tab-resumes").addEventListener("click", () => setActiveTab("resumes"));
document.getElementById("tab-preferences").addEventListener("click", () => setActiveTab("preferences"));
document.getElementById("tab-history").addEventListener("click", () => setActiveTab("history"));
document.getElementById("download-history-csv").addEventListener("click", downloadHistoryCsv);
document.getElementById("save-backend-url").addEventListener("click", saveBackendUrl);
document.getElementById("backend-local-preset").addEventListener("click", () => {
  document.getElementById("backend-url").value = DEFAULT_API_BASE_URL;
  saveBackendUrl();
});
document.getElementById("backend-render-preset").addEventListener("click", () => {
  document.getElementById("backend-url").value = RENDER_API_BASE_URL;
  saveBackendUrl();
});
document.getElementById("results-toggle").addEventListener("click", (event) => {
  const collapsed = results.classList.toggle("is-collapsed");
  resultsBody.hidden = collapsed;
  event.currentTarget.setAttribute("aria-expanded", String(!collapsed));
});

fillButton.addEventListener("click", async () => {
  fillButton.disabled = true;
  fillButton.classList.add("is-busy");
  results.hidden = true;
  const stages = ["Analyzing JD…", "Mapping fields…", "Filling form…"];
  let stageIndex = 0;
  fillButtonLabel.textContent = stages[stageIndex];
  const stageTimer = setInterval(() => {
    stageIndex = (stageIndex + 1) % stages.length;
    fillButtonLabel.textContent = stages[stageIndex];
  }, 1100);
  setMessage("Inspecting this page’s form and preparing answers…");
  try {
    const response = await chrome.runtime.sendMessage({
      type: "FILL_CURRENT_FORM",
      resumeId: selectedResumeId || null,
    });
    if (!response || !response.ok) throw new Error(response?.error || "Could not fill this page.");
    lastResult = response;
    if (response.selectedResumeId && resumes.some((resume) => resume.id === response.selectedResumeId)) {
      selectedResumeId = response.selectedResumeId;
      resumeSelect.value = selectedResumeId;
      await chrome.storage.local.set({ selectedResumeId });
    }
    renderResumes();
    renderResult(response);
  } catch (error) {
    setMessage(error.message, true);
  } finally {
    clearInterval(stageTimer);
    fillButton.classList.remove("is-busy");
    fillButtonLabel.textContent = "Fill Current Form";
    fillButton.disabled = resumes.length === 0 || !backendConnected;
  }
});

initialize();
