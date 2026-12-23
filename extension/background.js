const DEFAULT_API_BASE_URL = "http://127.0.0.1:8765";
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

async function getApiBaseUrl() {
  const { apiBaseUrl } = await chrome.storage.local.get("apiBaseUrl");
  const normalized = String(apiBaseUrl || "").trim().replace(/\/+$/, "");
  try {
    const url = new URL(normalized);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error();
    return url.origin;
  } catch {
    return DEFAULT_API_BASE_URL;
  }
}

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
  if (message.type === "REGENERATE_FIELD") {
    (async () => {
      if (!sender.tab?.id) throw new Error("The originating form tab is no longer available.");
      const backend = await getApiBaseUrl();
      const response = await fetch(`${backend}/api/regenerate-field`, {
        method: "POST",
        headers: await getFormixHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          resume_id: message.resumeId,
          field: message.field,
          job_description: message.jobDescription || "",
          previous_answer: message.previousAnswer || "",
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || `Regeneration failed (${response.status}).`);
      sendResponse({ ok: true, action: result });
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }
  if (message.type !== "FILL_CURRENT_FORM") return false;

  (async () => {
    const backend = await getApiBaseUrl();
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error("No active tab is available.");
    if (!tab.url || !/^https?:/.test(tab.url)) {
      throw new Error("Open a web page with a form to use the fill agent.");
    }
    let injections = [];
    try {
      injections = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        files: ["content.js"],
      });
    } catch (frameError) {
      injections = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["content.js"],
      });
    }
    const frameIds = [...new Set(
      (injections || []).map((item) => item.frameId).filter(Number.isInteger)
    )];
    if (!frameIds.includes(0)) frameIds.unshift(0);
    frameIds.sort((left, right) => left - right);

    const frameResults = [];
    for (const frameId of frameIds) {
      try {
        const frameData = await chrome.tabs.sendMessage(
          tab.id,
          { type: "EXTRACT_FORM" },
          { frameId }
        );
        if (frameData?.error) {
          if (frameId === 0) throw new Error(frameData.error);
          continue;
        }
        if (frameData) frameResults.push({ frameId, ...frameData });
      } catch (error) {
        if (frameId === 0) throw new Error(`Form extraction failed: ${error.message}`);
      }
    }
    const topFrame = frameResults.find((frame) => frame.frameId === 0) ||
      frameResults[0] || null;
    const allFieldEntries = [];
    const fieldFrames = new Map();
    for (const frame of frameResults) {
      for (const field of frame.fields || []) {
        if (fieldFrames.has(field.id)) continue;
        fieldFrames.set(field.id, frame.frameId);
        allFieldEntries.push({ field, frameId: frame.frameId });
      }
    }
    const allFields = allFieldEntries.map(({ field }) => field);
    if (!allFields.length) throw new Error("No supported visible form fields were found.");
    const topJobDescription = String(topFrame?.jobDescription || "").trim();
    const longestFrameDescription = frameResults
      .map((frame) => String(frame.jobDescription || "").trim())
      .sort((left, right) => right.length - left.length)[0] || "";
    const jobDescription = (
      topJobDescription.length >= 200 ? topJobDescription : longestFrameDescription
    ) || topJobDescription;
    const metadataFrame = (topFrame?.company && topFrame?.role)
      ? topFrame
      : frameResults.find((frame) => frame.company || frame.role) || topFrame;
    const extracted = {
      fields: allFields,
      jobDescription,
      company: metadataFrame?.company || topFrame?.company || "",
      role: metadataFrame?.role || topFrame?.role || "",
      pageTitle: topFrame?.pageTitle || tab.title || "",
      hasFileUpload: allFields.some((field) => ["file", "manual_upload"].includes(field.type)),
    };

    const response = await fetch(`${backend}/api/plan`, {
      method: "POST",
      headers: await getFormixHeaders({ "Content-Type": "application/json" }),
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
        `${backend}/api/resumes/${encodeURIComponent(plan.selected_resume_id)}/file`,
        { headers: await getFormixHeaders() }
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
    const fieldsByFrame = new Map();
    for (const { field, frameId } of allFieldEntries) {
      if (!fieldsByFrame.has(frameId)) fieldsByFrame.set(frameId, []);
      fieldsByFrame.get(frameId).push(field);
    }
    const actionsByFrame = new Map();
    for (const action of actionsToApply) {
      const frameId = fieldFrames.get(action.field_id) ?? 0;
      if (!actionsByFrame.has(frameId)) actionsByFrame.set(frameId, []);
      actionsByFrame.get(frameId).push(
        action.action_type === "file" ? { ...action, resumeFile } : action
      );
    }
    const filledSummary = {
      fieldIds: [],
      manualUploadIds: [],
      needsUserInputIds: [],
      manualSelectionIds: [],
    };
    for (const [frameId, frameActions] of actionsByFrame.entries()) {
      const frameFilled = await chrome.tabs.sendMessage(
        tab.id,
        {
          type: "FILL_ACTIONS",
          actions: frameActions,
          context: {
            fields: fieldsByFrame.get(frameId) || [],
            resumeId: plan.selected_resume_id,
            jobDescription: extracted.jobDescription,
          },
        },
        { frameId }
      );
      if (frameFilled?.error) {
        throw new Error(`Form filling failed in frame ${frameId}: ${frameFilled.error}`);
      }
      filledSummary.fieldIds.push(...(frameFilled?.fieldIds || []));
      filledSummary.manualUploadIds.push(...(frameFilled?.manualUploadIds || []));
      filledSummary.needsUserInputIds.push(...(frameFilled?.needsUserInputIds || []));
      filledSummary.manualSelectionIds.push(...(frameFilled?.manualSelectionIds || []));
    }
    const filled = {
      filled: new Set(filledSummary.fieldIds).size,
      fieldIds: [...new Set(filledSummary.fieldIds)],
      manualUploadIds: [...new Set(filledSummary.manualUploadIds)],
      needsUserInputIds: [...new Set(filledSummary.needsUserInputIds)],
      manualSelectionIds: [...new Set(filledSummary.manualSelectionIds)],
    };
    const planned = new Map(actionsToApply.map((action) => [action.field_id, action]));
    const actions = extracted.fields.flatMap((field) => {
      const action = planned.get(field.id);
      if (!action && !field.already_filled) return [];
      const manualSelection = filled.manualSelectionIds.includes(field.id);
      return [{
        ...(action || {}),
        field_id: field.id,
        label: field.label,
        needs_review: Boolean(action?.needs_review || manualSelection),
        alreadyFilled: field.already_filled,
        applied: filled.fieldIds.includes(field.id),
        manualUpload: action?.action_type === "manual_upload" ||
          filled.manualUploadIds.includes(field.id),
        filename: action?.filename,
        action_type: manualSelection ? "needs_user_input" : (action?.action_type || "fill"),
        reason: manualSelection
          ? `Could not automatically match "${action?.value ?? ""}". Please select it manually.`
          : action?.reason,
      }];
    });
    const warnings = [...(plan.warnings || [])];
    let historyRecordId = null;
    if (filled.filled > 0) {
      const fieldsById = new Map(extracted.fields.map((field) => [field.id, field]));
      const generatedQa = actions.flatMap((action) => {
        const field = fieldsById.get(action.field_id);
        const narrativeField = field && (
          field.type === "textarea" || field.type === "contenteditable" ||
          Number(field.max_chars || field.max_length) >= 300
        );
        if (!action.applied || !narrativeField ||
            !String(action.source || "").toLowerCase().includes("gemini") ||
            typeof action.value !== "string") return [];
        return [{ question: action.label, answer: action.value }];
      });
      const needsReviewCount = actions.filter((action) =>
        action.needs_review || action.manualUpload ||
        action.action_type === "needs_user_input" ||
        (action.action_type === "file" && !action.applied)
      ).length;
      try {
        const historyResponse = await fetch(`${backend}/api/applications`, {
          method: "POST",
          headers: await getFormixHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            company: extracted.company || new URL(tab.url).hostname,
            role: extracted.role || extracted.pageTitle || tab.title || "Unknown role",
            url: tab.url,
            selected_resume: plan.selected_resume_filename,
            filled_count: filled.filled,
            needs_review_count: needsReviewCount,
            generated_qa: generatedQa,
          }),
        });
        const history = await historyResponse.json();
        if (!historyResponse.ok) throw new Error(history.detail || `History save failed (${historyResponse.status}).`);
        historyRecordId = history.id;
      } catch (error) {
        warnings.push(`Application history was not saved: ${error.message}`);
      }
    }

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
      warnings,
      historyRecordId,
      hasFileUpload: extracted.hasFileUpload,
      manualUploadIds: filled.manualUploadIds,
      manualSelectionIds: filled.manualSelectionIds,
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
