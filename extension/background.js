const BACKEND = "http://127.0.0.1:8765";

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunks = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(""));
}

function isResumeUpload(field) {
  return /\b(resume|cv)\b|curriculum vitae/i.test(field.label);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "FILL_CURRENT_FORM") return false;

  (async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error("No active tab is available.");
    if (!tab.url || !/^https?:/.test(tab.url)) {
      throw new Error("Open a web page with a form to use the fill agent.");
    }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
    const extracted = await chrome.tabs.sendMessage(tab.id, { type: "EXTRACT_FORM" });
    if (extracted?.error) throw new Error(`Form extraction failed: ${extracted.error}`);
    if (!extracted?.fields?.length) throw new Error("No supported visible form fields were found.");

    const response = await fetch(`${BACKEND}/api/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fields: extracted.fields,
        job_description: extracted.jobDescription,
        resume_id: message.resumeId,
      }),
    });
    const plan = await response.json();
    if (!response.ok) throw new Error(plan.detail || `Planning failed (${response.status})`);
    const fileActions = extracted.fields
      .filter((field) => field.type === "file" && !field.already_filled && isResumeUpload(field))
      .map((field) => ({
        field_id: field.id,
        action_type: "file",
        value: null,
        filename: plan.selected_resume_filename,
        confidence: 1,
        source: "selected resume",
        reason: "Attached the selected saved resume to this file input.",
        needs_review: false,
      }));
    const manualActions = extracted.fields
      .filter((field) => field.type === "manual_upload")
      .map((field) => ({
        field_id: field.id,
        action_type: "manual_upload",
        value: null,
        filename: plan.selected_resume_filename,
        confidence: 0,
        source: "manual upload required",
        reason: `Google Drive file picker cannot be auto-filled by extensions — attach ${plan.selected_resume_filename}.`,
        needs_review: true,
      }));
    for (const field of extracted.fields.filter(
      (item) => item.type === "file" && !item.already_filled && !isResumeUpload(item)
    )) {
      manualActions.push({
        field_id: field.id,
        action_type: "manual_upload",
        value: null,
        confidence: 0,
        source: "manual upload required",
        reason: "This field is not clearly a resume upload; choose the correct file manually.",
        needs_review: true,
      });
    }
    let resumeFile;
    if (fileActions.length) {
      const fileResponse = await fetch(
        `${BACKEND}/api/resumes/${encodeURIComponent(plan.selected_resume_id)}/file`
      );
      if (!fileResponse.ok) {
        throw new Error(`Could not retrieve the selected resume (${fileResponse.status}).`);
      }
      const fileBuffer = await fileResponse.arrayBuffer();
      if (fileBuffer.byteLength > 15 * 1024 * 1024) {
        throw new Error("The selected resume exceeds the 15 MB upload limit.");
      }
      resumeFile = {
        filename: plan.selected_resume_filename,
        base64: toBase64(fileBuffer),
      };
    }
    const actionsToApply = [...plan.actions, ...fileActions, ...manualActions];
    const filled = await chrome.tabs.sendMessage(tab.id, {
      type: "FILL_ACTIONS",
      actions: actionsToApply.map((action) =>
        action.action_type === "file" ? { ...action, resumeFile } : action
      ),
    });
    if (filled?.error) throw new Error(`Form filling failed: ${filled.error}`);
    const planned = new Map(actionsToApply.map((action) => [action.field_id, action]));
    const actions = extracted.fields.flatMap((field) => {
      const action = planned.get(field.id);
      if (!action && !field.already_filled) return [];
      return [{
        ...(action || {}),
        field_id: field.id,
        label: field.label,
        needs_review: action?.needs_review || false,
        alreadyFilled: field.already_filled,
        applied: filled.fieldIds.includes(field.id),
        manualUpload: action?.action_type === "manual_upload" ||
          filled.manualUploadIds.includes(field.id),
        filename: action?.filename,
        action_type: action?.action_type || "fill",
      }];
    });
    const result = {
      ok: true,
      tabId: tab.id,
      url: tab.url,
      filled: filled.filled,
      alreadyFilled: actions.filter((action) => action.alreadyFilled).length,
      actions,
      resumeName: plan.selected_resume_name,
      selectedResumeId: plan.selected_resume_id,
      selectedResumeScore: plan.selected_resume_score,
      warnings: plan.warnings,
      hasFileUpload: extracted.hasFileUpload,
      manualUploadIds: filled.manualUploadIds,
      savedAt: Date.now(),
    };
    await chrome.storage.session.set({
      lastFillResult: {
        ...result,
        actions: actions.map(({ field_id, label, needs_review, alreadyFilled, applied, manualUpload, filename, action_type, reason }) => ({
          field_id,
          label,
          needs_review,
          alreadyFilled,
          applied,
          manualUpload,
          filename,
          action_type,
          reason,
        })),
      },
    });
    sendResponse({
      ...result,
    });
  })().catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
});
