(() => {
  if (window.__formFillAgentLoaded) return;
  window.__formFillAgentLoaded = true;

  const agentIdAttribute = "data-ff-agent-id";
  const reviewColor = "#d4af37";

  function collectRoots(root, result = []) {
    result.push(root);
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) collectRoots(element.shadowRoot, result);
    }
    return result;
  }

  function visible(element) {
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" &&
      element.getClientRects().length > 0;
  }

  function fieldLabel(element) {
    const labels = element.labels ? [...element.labels].map((label) => label.innerText.trim()) : [];
    const root = element.getRootNode();
    const labelledBy = (element.getAttribute("aria-labelledby") || "")
      .split(/\s+/).map((id) => root.getElementById?.(id)?.innerText?.trim()).filter(Boolean);
    const nearby = element.closest("label")?.innerText?.trim();
    const question = element.closest("[role='listitem']") ||
      element.closest("[role='group'], [role='list'], fieldset") || element;
    const heading = question.querySelector?.("[role='heading'], legend")?.innerText?.trim();
    const questionLabelledBy = (question.getAttribute?.("aria-labelledby") || "")
      .split(/\s+/).map((id) => root.getElementById?.(id)?.innerText?.trim()).filter(Boolean);
    const questionLabel = heading || questionLabelledBy.join(" ") ||
      question.getAttribute?.("aria-label");
    const elementLabel = (element.getAttribute("aria-labelledby") || "")
      .split(/\s+/).map((id) => root.getElementById?.(id)?.innerText?.trim()).filter(Boolean);
    if (["radio", "radiogroup", "group", "list", "listbox", "listitem", "fieldset"].includes(element.type || element.getAttribute("role") || element.tagName.toLowerCase())) {
      return questionLabel || elementLabel.join(" ") ||
        element.getAttribute("aria-label") || element.getAttribute("name") || "Unlabelled choice";
    }
    if ((element.type || element.getAttribute("type"))?.toLowerCase() === "file") {
      const fileContainer = element.closest(
        "[role='listitem'], fieldset, [class*='form-group' i], [class*='upload' i], [class*='file' i]"
      ) || element.parentElement;
      const containerLabel = fileContainer?.querySelector(
        "[role='heading'], legend, label, [class*='label' i]"
      )?.innerText?.trim();
      return labels[0] || labelledBy.join(" ") || elementLabel.join(" ") ||
        containerLabel || questionLabel || element.getAttribute("aria-label") ||
        fileContainer?.innerText?.replace(/\b(add file|upload|browse)\b/gi, "").trim() ||
        element.getAttribute("name") || "Resume file upload";
    }
    return labels[0] || labelledBy.join(" ") || nearby ||
      element.getAttribute("aria-label") || element.getAttribute("placeholder") ||
      element.getAttribute("name") || element.getAttribute("id") || "Unlabelled field";
  }

  function fieldDescription(element) {
    const root = element.getRootNode();
    const question = element.closest("[role='listitem']") ||
      element.closest("[role='group'], fieldset, [class*='form-group' i]") || element.parentElement;
    const describedBy = (element.getAttribute("aria-describedby") || "")
      .split(/\s+/).map((id) => root.getElementById?.(id)?.innerText?.trim()).filter(Boolean);
    const hints = question
      ? [...question.querySelectorAll(
        "[role='note'], [class*='description' i], [class*='helper' i], [class*='hint' i]"
      )].map((hint) => hint.innerText?.trim()).filter(Boolean)
      : [];
    return [...new Set([...describedBy, element.getAttribute("aria-description"), ...hints]
      .filter(Boolean))].join(" ").slice(0, 2000);
  }

  function fieldLimits(element, label, description) {
    const text = `${label} ${description}`;
    const charHints = [...text.matchAll(
      /\b(?:max(?:imum)?|up\s+to|no\s+more\s+than|limit\s+of)\s*(\d{1,5})\s*(?:characters?|chars?)\b|\b(?:character|char)\s+limit(?:\s+of)?\s*(\d{1,5})\b|\b(\d{1,5})\s*(?:characters?|chars?)\s+(?:or\s+less|maximum|max)\b/gi
    )].map((match) => Number(match[1] || match[2] || match[3]));
    const wordHints = [...text.matchAll(
      /\b(?:max(?:imum)?|up\s+to|no\s+more\s+than|limit\s+of)\s*(\d{1,4})\s+words?\b|\bword\s+limit(?:\s+of)?\s*(\d{1,4})\b|\b(\d{1,4})\s+words?\s+(?:or\s+less|maximum|max)\b/gi
    )].map((match) => Number(match[1] || match[2] || match[3]));
    const nativeMax = Number(element.maxLength) > 0 ? Number(element.maxLength) : null;
    const maxChars = [...charHints, nativeMax].filter((value) => Number.isInteger(value) && value > 0);
    return {
      max_chars: maxChars.length ? Math.min(...maxChars) : null,
      max_words: wordHints.length ? Math.min(...wordHints) : null,
    };
  }

  function optionLabel(element) {
    return element.getAttribute("aria-label") ||
      element.labels?.[0]?.innerText?.trim() ||
      element.querySelector("[class*='LabelText'], [class*='labelText']")?.innerText?.trim() ||
      element.innerText?.trim() ||
      element.getAttribute("data-value") ||
      element.value ||
      "";
  }

  function dropdownOptionLabel(element) {
    return element.getAttribute("data-value") ||
      element.getAttribute("aria-label") ||
      element.innerText?.trim() ||
      "";
  }

  function normalizeOption(value) {
    return String(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  }

  function optionMatches(element, desired) {
    const labels = [
      element.getAttribute("aria-label"),
      element.getAttribute("data-value"),
      element.labels?.[0]?.innerText,
      element.querySelector("[class*='LabelText'], [class*='labelText']")?.innerText,
      element.innerText,
      element.value,
    ].map(normalizeOption).filter(Boolean);
    return labels.some((label) => normalizedOptionMatches(label, desired));
  }

  function normalizedOptionMatches(label, desired) {
    const normalizedLabel = normalizeOption(label);
    const normalizedDesired = normalizeOption(desired);
    if (!normalizedLabel || !normalizedDesired) return false;
    const labelTokens = new Set(normalizedLabel.split(/\s+/));
    const desiredTokens = normalizedDesired.split(/\s+/);
    if (normalizedLabel === normalizedDesired) return true;
    return desiredTokens.some((token) =>
      token.length > 1 && labelTokens.has(token)
    );
  }

  function isFilled(element) {
    if (element.type === "checkbox" || element.type === "radio" ||
        ["checkbox", "radio"].includes(element.getAttribute("role"))) {
      return element.checked || element.getAttribute("aria-checked") === "true";
    }
    if (element.tagName === "SELECT") {
      return element.multiple
        ? [...element.selectedOptions].length > 0
        : element.selectedIndex >= 0 && element.options[element.selectedIndex].value !== "";
    }
    return Boolean((element.value ?? element.innerText ?? "").trim());
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function visibleDropdownOptions(roots) {
    return roots.flatMap((root) => [...root.querySelectorAll("[role='option']")])
      .filter((option) => visible(option))
      .map((option) => ({ element: option, label: dropdownOptionLabel(option) }))
      .filter(({ label }) => label && !normalizeOption(label).startsWith("choose"));
  }

  async function extractFields() {
    const fields = [];
    const seen = new Set();
    const groupedControls = new Set();
    const uploadContainers = new Set();
    let index = 0;
    for (const root of collectRoots(document)) {
      for (const group of root.querySelectorAll("[role='radiogroup']")) {
        const options = [...group.querySelectorAll("[role='radio'], input[type='radio']")];
        if (!options.length || !visible(group)) continue;
        const id = `ff-${index++}`;
        group.setAttribute(agentIdAttribute, id);
        for (const option of options) groupedControls.add(option);
        fields.push({
          id,
          label: fieldLabel(group),
          type: "radio",
          required: group.getAttribute("aria-required") === "true",
          options: [...new Set(options.map(optionLabel).filter(Boolean))],
          already_filled: options.some(isFilled),
        });
      }

      for (const group of root.querySelectorAll(
        "[role='group'], [role='listitem'], [role='list'], fieldset"
      )) {
        const options = [...group.querySelectorAll("[role='checkbox'], input[type='checkbox']")];
        if (!options.length || !visible(group)) continue;
        const nestedQuestionHasOptions = [...group.querySelectorAll(
          "[role='group'], [role='listitem'], fieldset"
        )].some((nested) =>
          nested !== group && nested.querySelector(
            "[role='checkbox'], input[type='checkbox']"
          )
        );
        if (nestedQuestionHasOptions || options.some((option) => groupedControls.has(option))) continue;
        const id = `ff-${index++}`;
        group.setAttribute(agentIdAttribute, id);
        for (const option of options) groupedControls.add(option);
        fields.push({
          id,
          label: fieldLabel(group),
          type: "checkbox",
          multiple: true,
          required: group.getAttribute("aria-required") === "true",
          options: [...new Set(options.map(optionLabel).filter(Boolean))],
          already_filled: false,
        });
      }

      for (const listbox of root.querySelectorAll("[role='listbox']")) {
        if (!visible(listbox)) continue;
        const id = `ff-${index++}`;
        listbox.setAttribute(agentIdAttribute, id);
        const question = listbox.closest("[role='listitem'], fieldset") || listbox.parentElement;
        const optionRoots = collectRoots(document);
        let options = [
          ...listbox.querySelectorAll("[role='option']"),
        ].filter(visible).map(dropdownOptionLabel)
          .filter((label) => label && !normalizeOption(label).startsWith("choose"));
        if (!options.length) {
          listbox.scrollIntoView({ behavior: "smooth", block: "center" });
          listbox.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
          listbox.click();
          await wait(200);
          options = visibleDropdownOptions(optionRoots).map(({ label }) => label);
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
          );
          await wait(50);
        }
        fields.push({
          id,
          label: fieldLabel(question || listbox),
          type: "select",
          required: listbox.getAttribute("aria-required") === "true",
          options: [...new Set(options)],
          already_filled: Boolean(
            (listbox.innerText || "").trim() &&
            !normalizeOption(listbox.innerText || "").startsWith("choose")
          ),
        });
        groupedControls.add(listbox);
      }

      for (const button of root.querySelectorAll("button, [role='button']")) {
        const buttonLabel = normalizeOption(
          button.getAttribute("aria-label") || button.innerText || ""
        );
        if (!/\b(add file|upload resume|upload cv|add attachment)\b/.test(buttonLabel)) continue;
        const container = button.parentElement?.closest("[role='listitem'], fieldset") ||
          button.parentElement;
        if (!container || uploadContainers.has(container) ||
            container.querySelector("input[type='file']")) continue;
        uploadContainers.add(container);
        const id = `ff-${index++}`;
        container.setAttribute(agentIdAttribute, id);
        fields.push({
          id,
          label: fieldLabel(container),
          type: "manual_upload",
          required: container.getAttribute("aria-required") === "true",
          options: [],
          already_filled: false,
        });
      }

      const elements = root.querySelectorAll(
        "input, textarea, select, [contenteditable='true'], [role='textbox'], [role='combobox'], [role='radio'], [role='checkbox']"
      );
      for (const element of elements) {
        const type = (element.getAttribute("type") || element.tagName.toLowerCase()).toLowerCase();
        if (groupedControls.has(element) || (type !== "file" && !visible(element)) ||
            element.disabled || element.readOnly) continue;
        const role = element.getAttribute("role");
        const fieldType = role === "radio" ? "radio" :
          role === "checkbox" ? "checkbox" :
            role === "combobox" ? "select" : type;
        if (["hidden", "submit", "button", "reset", "password", "image"].includes(type)) continue;
        const radioFieldset = fieldType === "radio" ? element.closest("fieldset") : null;
        if (fieldType === "radio" && (element.name || radioFieldset)) {
          const key = element.name ? `radio:${element.name}` : radioFieldset;
          if (seen.has(key)) continue;
          seen.add(key);
        }
        const id = `ff-${index++}`;
        element.setAttribute(agentIdAttribute, id);
        const radioPeers = fieldType === "radio"
          ? element.name
            ? [...root.querySelectorAll(`input[type="radio"][name="${CSS.escape(element.name)}"]`)]
            : radioFieldset
              ? [...radioFieldset.querySelectorAll("input[type='radio']")]
              : [element]
          : [];
        const options = element.tagName === "SELECT"
          ? [...element.options].map((option) => option.label || option.value).filter(Boolean)
          : fieldType === "radio"
            ? radioPeers.map(optionLabel).filter(Boolean)
            : role === "combobox"
              ? visibleDropdownOptions(collectRoots(document)).map(({ label }) => label)
            : [];
        const label = fieldLabel(element);
        const description = fieldDescription(element);
        const limits = fieldLimits(element, label, description);
        fields.push({
          id,
          label,
          type: role === "combobox" ? "select" :
            ["checkbox", "radio"].includes(fieldType) ? fieldType :
            element.isContentEditable || element.getAttribute("role") === "textbox"
              ? "contenteditable" : type,
          required: Boolean(element.required || element.getAttribute("aria-required") === "true"),
          options: [...new Set(options)],
          already_filled: fieldType === "radio" ? radioPeers.some(isFilled) : isFilled(element),
          placeholder: element.getAttribute("placeholder"),
          max_length: Number(element.maxLength) > 0 ? Number(element.maxLength) : null,
          description,
          ...limits,
        });
      }
    }
    return fields;
  }

  function extractJobDescription() {
    const selectors = [
      "[data-testid*='job-description' i]", "[class*='job-description' i]",
      "[id*='job-description' i]", "main [class*='description' i]",
      "article", "[role='main']",
    ];
    for (const selector of selectors) {
      const candidate = document.querySelector(selector);
      const text = candidate?.innerText?.trim();
      if (text && text.length > 200) return text.slice(0, 12000);
    }
    const body = document.body?.innerText || "";
    const marker = body.search(/job description|about the role|about this job|position overview/i);
    return (marker >= 0 ? body.slice(marker) : body).slice(0, 12000);
  }

  function extractApplicationMetadata() {
    const company = document.querySelector("meta[property='og:site_name']")?.content?.trim() ||
      location.hostname.replace(/^www\./, "");
    const role = document.querySelector("main h1, [role='main'] h1, h1")?.innerText?.trim() ||
      document.title.trim() || "Unknown role";
    return { company, role };
  }

  function setNativeValue(element, value) {
    const prototype = element.tagName === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : element.tagName === "SELECT"
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(value) }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function checkboxElements(element) {
    return [...new Set(collectRoots(element).flatMap((root) =>
      [...root.querySelectorAll("[role='checkbox'], input[type='checkbox']")]
    ))];
  }

  function choiceValues(value, values) {
    if (Array.isArray(values)) return values.map(String).map((item) => item.trim()).filter(Boolean);
    if (Array.isArray(value)) return value.map(String).map((item) => item.trim()).filter(Boolean);
    if (typeof value !== "string") return [];
    const trimmed = value.trim();
    if (trimmed.startsWith("[")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return parsed.map(String).map((item) => item.trim()).filter(Boolean);
        }
      } catch {
        // Continue with the legacy delimited-string format.
      }
    }
    return trimmed.split(/[,|\n]/).map((item) => item.trim()).filter(Boolean);
  }

  async function applyValue(element, field, value, values) {
    const multipleValues = choiceValues(value, values);
    if (field.type === "checkbox_group" ||
        (field.type === "checkbox" && (Array.isArray(values) || Array.isArray(value)))) {
      const desired = multipleValues;
      const options = checkboxElements(element);
      if (element.matches("[role='checkbox'], input[type='checkbox']") && !options.length) {
        options.push(element);
      }
      const matches = options.filter((option) =>
        desired.some((item) => optionMatches(option, item))
      );
      if (!matches.length) return false;
      let allChecked = true;
      for (const option of matches) {
        const checked = option.getAttribute("role") === "checkbox"
          ? option.getAttribute("aria-checked") === "true"
          : option.checked;
        if (checked) continue;
        option.scrollIntoView({ behavior: "smooth", block: "center" });
        option.dispatchEvent(new MouseEvent("mousedown", {
          bubbles: true, cancelable: true, view: window,
        }));
        option.click();
        await wait(40);
        let updated = option.getAttribute("role") === "checkbox"
          ? option.getAttribute("aria-checked") === "true"
          : option.checked;
        if (!updated && option.getAttribute("role") === "checkbox") {
          option.dispatchEvent(new MouseEvent("click", {
            bubbles: true, cancelable: true, view: window,
          }));
          await wait(40);
          updated = option.getAttribute("aria-checked") === "true";
        }
        if (!updated && option.matches("input[type='checkbox']")) {
          option.checked = true;
          option.dispatchEvent(new Event("input", { bubbles: true }));
          option.dispatchEvent(new Event("change", { bubbles: true }));
          updated = option.checked;
        }
        allChecked = allChecked && updated;
      }
      return allChecked;
    }
    if (field.type === "checkbox") {
      if (typeof value !== "boolean") return false;
      if (element.getAttribute("role") === "checkbox") {
        if ((element.getAttribute("aria-checked") === "true") !== value) {
          element.click();
          if ((element.getAttribute("aria-checked") === "true") !== value) {
            element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
          }
        }
        if ((element.getAttribute("aria-checked") === "true") !== value) return false;
      } else {
        if (element.checked !== value) element.click();
        if (element.checked !== value) {
          element.checked = value;
          element.dispatchEvent(new Event("input", { bubbles: true }));
          element.dispatchEvent(new Event("change", { bubbles: true }));
        }
        if (element.checked !== value) return false;
      }
    } else if (field.type === "radio") {
      const desired = normalizeOption(value);
      const radios = element.getAttribute("role") === "radiogroup"
        ? [...element.querySelectorAll("[role='radio'], input[type='radio']")]
        : element.name
          ? [...element.getRootNode().querySelectorAll(`input[type="radio"][name="${CSS.escape(element.name)}"]`)]
          : element.closest("fieldset")
            ? [...element.closest("fieldset").querySelectorAll("input[type='radio']")]
            : [element];
      const match = radios.find((radio) => optionMatches(radio, desired));
      if (!match) return false;
      match.scrollIntoView({ behavior: "smooth", block: "center" });
      match.click();
      if (match.getAttribute("role") === "radio" && match.getAttribute("aria-checked") !== "true") {
        match.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        if (match.getAttribute("aria-checked") !== "true") return false;
      } else if (match.type === "radio" && !match.checked) {
        match.checked = true;
        match.dispatchEvent(new Event("input", { bubbles: true }));
        match.dispatchEvent(new Event("change", { bubbles: true }));
      }
    } else if (element.getAttribute("role") === "combobox" &&
        element.getAttribute("aria-autocomplete") === "list") {
      const desired = String(value || "").trim();
      if (!desired) return false;
      element.focus();
      if (element.matches("input, textarea")) {
        setNativeValue(element, desired);
      } else if (element.isContentEditable) {
        element.textContent = desired;
        element.dispatchEvent(new InputEvent("input", {
          bubbles: true, inputType: "insertText", data: desired,
        }));
      } else {
        element.dispatchEvent(new KeyboardEvent("keydown", {
          key: desired, bubbles: true,
        }));
      }
      await wait(300);
      const options = visibleDropdownOptions(collectRoots(document));
      const exact = options.find(({ label }) => normalizeOption(label) === normalizeOption(desired));
      const match = exact || options.find(({ label }) => normalizedOptionMatches(label, desired));
      if (!match) return false;
      match.element.click();
    } else if (element.getAttribute("role") === "listbox") {
      const desired = choiceValues(value, values)[0];
      if (!desired) return false;
      element.scrollIntoView({ behavior: "smooth", block: "center" });
      element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, view: window }));
      element.click();
      await wait(200);
      let options = visibleDropdownOptions(collectRoots(document));
      if (!options.length) {
        element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
        await wait(200);
        options = visibleDropdownOptions(collectRoots(document));
      }
      const normalizedDesired = normalizeOption(desired);
      const match = options.find(({ label }) => normalizeOption(label) === normalizedDesired) ||
        options.find(({ label }) => normalizeOption(label).includes(normalizedDesired)) ||
        options.find(({ label }) => normalizedOptionMatches(label, desired));
      if (!match) {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        return false;
      }
      match.element.click();
      return true;
    } else if (element.tagName === "SELECT") {
      const desired = choiceValues(value, values);
      const options = [...element.options].filter((option) =>
        desired.some((item) =>
          normalizedOptionMatches(option.value, item) ||
          normalizedOptionMatches(option.label, item)
        )
      );
      if (!options.length) return false;
      if (element.multiple) {
        for (const option of options) option.selected = true;
        element.dispatchEvent(new Event("input", { bubbles: true }));
        element.dispatchEvent(new Event("change", { bubbles: true }));
      } else setNativeValue(element, options[0].value);
    } else if (element.isContentEditable || element.getAttribute("role") === "textbox") {
      element.textContent = String(value);
      element.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: String(value) }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      setNativeValue(element, String(value));
    }
    element.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }

  function attachResumeFile(element, resumeFile) {
    if (element.type !== "file" || !resumeFile?.base64) return false;
    const binary = atob(resumeFile.base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    const file = new File([bytes], resumeFile.filename, { type: "application/pdf" });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    element.files = transfer.files;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    element.scrollIntoView({ behavior: "smooth", block: "center" });
    return [...(element.files || [])].some((item) => item.name === resumeFile.filename);
  }

  function highlightManualUpload(element, message) {
    const target = element.type === "file"
      ? element.closest("[role='listitem'], fieldset, [class*='upload' i], [class*='file' i]") ||
        element.parentElement || document.body
      : element;
    target.style.outline = "2px solid #f59e0b";
    target.style.outlineOffset = "3px";
    const formixMessage = `Formix: ${message}`;
    target.title = formixMessage;
    target.setAttribute("aria-description", formixMessage);
    if (!target.querySelector("[data-ff-manual-upload-badge]")) {
      const badge = document.createElement("span");
      badge.setAttribute("data-ff-manual-upload-badge", "");
      badge.textContent = `Formix · ${message}`;
      badge.title = formixMessage;
      badge.style.cssText = "display:block;width:max-content;max-width:100%;margin:4px 0;padding:6px 10px;border:1px solid rgba(212,175,55,.55);border-radius:8px;background:#171a21;color:#f5c84c;font:600 12px/1.4 Inter,-apple-system,Segoe UI,sans-serif;box-shadow:0 6px 18px rgba(15,17,21,.25);transition:opacity .2s ease;position:relative;z-index:2147483647";
      target.prepend(badge);
    }
  }

  function highlightForReview(element, action) {
    const color = action.highlight === "amber" ? "#f59e0b" : reviewColor;
    const target = element.matches("input, select, textarea")
      ? element.closest("label, fieldset, [role='group'], [role='listitem']") || element.parentElement || element
      : element;
    target.style.outline = `2px solid ${color}`;
    target.style.outlineOffset = "2px";
    target.title = `Formix: ${action.reason || "AI suggestion — please review before continuing."}`;
    target.setAttribute("aria-description", target.title);
    if (target.querySelector("[data-ff-review-badge]")) return;
    const badge = document.createElement("span");
    badge.setAttribute("data-ff-review-badge", "");
    badge.textContent = action.action_type === "needs_user_input"
      ? `Formix · Needs your input: ${action.reason}`
      : "Formix · AI draft · please review";
    badge.style.cssText = `display:block;width:max-content;max-width:100%;margin:4px 0;padding:5px 9px;border:1px solid ${color};border-radius:8px;background:#171a21;color:${color};font:600 12px/1.4 Inter,-apple-system,Segoe UI,sans-serif;box-shadow:0 6px 18px rgba(15,17,21,.25);transition:opacity .2s ease;position:relative;z-index:2147483647`;
    target.prepend(badge);
  }

  function addRegenerateButton(element, action, field, context) {
    element.parentElement?.querySelector("[data-ff-regenerate]")?.remove();
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-ff-regenerate", "");
    button.textContent = "↻ Regenerate";
    button.title = "Formix — generate a different answer grounded in the selected resume.";
    button.style.cssText = "display:inline-flex;align-items:center;gap:5px;margin:6px 0;padding:5px 9px;border:1px solid rgba(212,175,55,.55);border-radius:999px;background:#171a21;color:#f5c84c;font:600 12px/1.3 Inter,-apple-system,Segoe UI,sans-serif;cursor:pointer;box-shadow:0 4px 14px rgba(15,17,21,.24)";
    let currentAnswer = String(action.value || "");
    button.addEventListener("click", async () => {
      button.disabled = true;
      button.textContent = "Regenerating…";
      currentAnswer = element.value || currentAnswer;
      try {
        const response = await chrome.runtime.sendMessage({
          type: "REGENERATE_FIELD",
          resumeId: context.resumeId,
          jobDescription: context.jobDescription || "",
          field,
          previousAnswer: currentAnswer,
        });
        if (!response?.ok || !response.action?.value) {
          throw new Error(response?.error || "Could not regenerate this answer.");
        }
        currentAnswer = String(response.action.value);
        action.value = currentAnswer;
        setNativeValue(element, currentAnswer);
        button.textContent = "✓ Regenerated";
        setTimeout(() => { button.textContent = "↻ Regenerate"; }, 1200);
      } catch (error) {
        button.textContent = "Retry regenerate";
        button.title = error.message;
      } finally {
        button.disabled = false;
      }
    });
    element.insertAdjacentElement("afterend", button);
  }

  async function fillActions(actions, context = {}) {
    const fieldIds = [];
    const manualUploadIds = [];
    const needsUserInputIds = [];
    for (const action of actions || []) {
      const selector = `[${agentIdAttribute}="${CSS.escape(action.field_id)}"]`;
      const element = collectRoots(document)
        .map((root) => root.querySelector(selector))
        .find(Boolean);
      if (!element) continue;
      if (action.action_type === "manual_upload") {
        highlightManualUpload(element, `Manual upload required: ${action.reason}`);
        manualUploadIds.push(action.field_id);
        continue;
      }
      if (action.action_type === "needs_user_input") {
        highlightForReview(element, action);
        needsUserInputIds.push(action.field_id);
        continue;
      }
      if (action.action_type === "file") {
        if (attachResumeFile(element, action.resumeFile)) fieldIds.push(action.field_id);
        continue;
      }
      const role = element.getAttribute("role");
      const hasCheckboxOptions = element.querySelectorAll(
        "[role='checkbox'], input[type='checkbox']"
      ).length > 0;
      const fieldType = role === "radiogroup" ? "radio" :
        ["group", "list", "listitem"].includes(role) ||
          (element.matches("fieldset") && hasCheckboxOptions) ? "checkbox_group" :
          role === "listbox" ? "select" :
          role === "combobox" ? "select" :
          role === "radio" || role === "checkbox" ? role : element.type || element.tagName.toLowerCase();
      const hasActionValue = action.value !== null && action.value !== undefined &&
        action.value !== "" || Array.isArray(action.values) && action.values.length > 0;
      if (!hasActionValue) continue;
      if (element.type === "checkbox" && element.checked) continue;
      if (element.type === "radio") {
        const radios = element.name
          ? [...element.getRootNode().querySelectorAll(`input[type="radio"][name="${CSS.escape(element.name)}"]`)]
          : element.closest("fieldset")
            ? [...element.closest("fieldset").querySelectorAll("input[type='radio']")]
            : [element];
        if (radios.some((radio) => radio.checked)) continue;
      }
      if (role === "radio" && element.getAttribute("aria-checked") === "true") continue;
      if (role === "checkbox" && element.getAttribute("aria-checked") === "true") continue;
      if (element.tagName === "SELECT" && !element.multiple &&
          element.selectedIndex >= 0 && element.options[element.selectedIndex].value !== "") continue;
      if ((element.isContentEditable || role === "textbox") &&
          element.textContent.trim()) continue;
      if (!["checkbox", "radio"].includes(fieldType) && fieldType !== "checkbox_group" &&
          element.tagName !== "SELECT" &&
          role !== "combobox" && String(element.value || "").trim()) continue;
      if (await applyValue(element, { type: fieldType }, action.value, action.values)) {
        fieldIds.push(action.field_id);
        if (action.needs_review) highlightForReview(element, action);
        const field = context.fields?.find((item) => item.id === action.field_id);
        if (element.tagName === "TEXTAREA" &&
            String(action.source || "").toLowerCase().includes("gemini") && field) {
          addRegenerateButton(element, action, field, context);
        }
      }
    }
    return { filled: fieldIds.length, fieldIds, manualUploadIds, needsUserInputIds };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "EXTRACT_FORM") {
      extractFields().then((fields) => {
        const metadata = extractApplicationMetadata();
        sendResponse({
          fields,
          jobDescription: extractJobDescription(),
          pageTitle: document.title,
          ...metadata,
          hasFileUpload: fields.some((field) => ["file", "manual_upload"].includes(field.type)),
        });
      }).catch((error) => sendResponse({ error: error.message }));
      return true;
    }
    if (message.type === "FILL_ACTIONS") {
      fillActions(message.actions, message.context).then(sendResponse)
        .catch((error) => sendResponse({ error: error.message }));
      return true;
    }
    return false;
  });
})();
