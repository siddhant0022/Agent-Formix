(() => {
  if (window.__formFillAgentLoaded) return;
  window.__formFillAgentLoaded = true;

  const formixIdAttribute = "data-formix-id";
  const frameReadyAttribute = "data-formix-frame-ready";
  const reviewColor = "#d4af37";
  const actionPacingMs = 80;
  const frameToken = Math.random().toString(36).slice(2, 8);
  let idCounter = 0;
  const elementRegistry = new Map();

  try {
    document.documentElement?.setAttribute(frameReadyAttribute, frameToken);
  } catch {
    // Ignore documentElement restrictions on unusual documents.
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function registerElement(element) {
    if (!element || !(element instanceof Element)) return null;
    let id = element.getAttribute(formixIdAttribute);
    if (!id) {
      id = `fmx-${frameToken}-${++idCounter}`;
      element.setAttribute(formixIdAttribute, id);
    }
    elementRegistry.set(id, element);
    return id;
  }

  function lookupElement(fieldId) {
    if (!fieldId) return null;
    const cached = elementRegistry.get(fieldId);
    if (cached?.isConnected) return cached;
    const selector = `[${formixIdAttribute}="${CSS.escape(fieldId)}"]`;
    for (const root of collectRoots(document)) {
      const found = root.querySelector?.(selector);
      if (found) {
        elementRegistry.set(fieldId, found);
        return found;
      }
    }
    return null;
  }

  function collectRoots(root, result = [], seen = new Set()) {
    if (!root || seen.has(root)) return result;
    seen.add(root);
    result.push(root);
    if (!root.querySelectorAll) return result;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) collectRoots(element.shadowRoot, result, seen);
      const tag = element.tagName?.toLowerCase();
      if (tag === "iframe" || tag === "frame") {
        let frameDocument = null;
        try {
          frameDocument = element.contentDocument || element.contentWindow?.document || null;
        } catch {
          // Cross-origin iframe: handled by the frame's own content script.
        }
        if (!frameDocument) continue;
        if (frameDocument.documentElement?.hasAttribute(frameReadyAttribute)) continue;
        collectRoots(frameDocument, result, seen);
      }
    }
    return result;
  }

  function visible(element) {
    if (!element || !(element instanceof Element)) return false;
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden" &&
      Number(style.opacity || 1) !== 0 && element.getClientRects().length > 0;
  }

  function cleanLabel(value) {
    return String(value || "")
      .replace(/[\u200b-\u200d\ufeff]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getRootNodeSafe(element) {
    try {
      return element.getRootNode?.() || document;
    } catch {
      return document;
    }
  }

  function resolveById(root, id) {
    if (!root || !id) return null;
    try {
      const direct = root.getElementById?.(id);
      if (direct) return direct;
    } catch {
      // Fall through to querySelector.
    }
    try {
      return root.querySelector?.(`#${CSS.escape(id)}`) || null;
    } catch {
      return null;
    }
  }

  function closestComposed(element, selector) {
    let node = element;
    while (node) {
      if (node instanceof Element && node.matches?.(selector)) return node;
      if (node.parentElement) {
        node = node.parentElement;
      } else {
        const root = node.getRootNode?.();
        node = root?.host || null;
      }
    }
    return null;
  }

  const genericAutomationIds = new Set([
    "selectwidget", "promptoption", "selectoption", "formfield", "formlabel",
    "input", "textinput", "textarea", "textbox", "dropdown", "listbox",
    "dropzone", "fileupload", "button", "icon", "widget", "multiselect",
    "multiselectcontainer", "searchbox", "datewidget", "datesection",
    "checkbox", "radio", "radiogroup", "option", "menu", "menuitem",
  ]);

  function humanizeAutomationId(raw) {
    const value = cleanLabel(raw);
    if (!value) return "";
    if (genericAutomationIds.has(value.toLowerCase())) return "";
    let tokens = value
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/[_\-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .filter(Boolean);
    if (tokens.length >= 2 &&
        tokens[0].toLowerCase() === "form" &&
        tokens[1].toLowerCase() === "field") {
      tokens = tokens.slice(2);
    }
    const sectionIndex = tokens.findIndex((token) =>
      ["section", "sectionname"].includes(token.toLowerCase())
    );
    if (sectionIndex >= 0 && sectionIndex < tokens.length - 1) {
      tokens = tokens.slice(sectionIndex + 1);
    }
    tokens = tokens.filter((token) =>
      !/^(formField|field|fieldName|input|widget|multiSelect)$/i.test(token)
    );
    return tokens
      .map((token) => {
        if (token.length <= 1) return token.toUpperCase();
        if (/^[A-Z0-9]+$/.test(token)) return token;
        return token.charAt(0).toUpperCase() + token.slice(1).toLowerCase();
      })
      .join(" ");
  }

  function resolveFieldLabel(element) {
    if (!element) return "Unlabelled field";
    const root = getRootNodeSafe(element);
    const tag = element.tagName?.toLowerCase();
    const role = (element.getAttribute?.("role") || "").toLowerCase();

    // 1. Explicit labels (element.labels / label[for]) in the current root, then document.
    if (element.labels?.length) {
      const text = [...element.labels]
        .map((label) => cleanLabel(label.innerText || label.textContent))
        .filter(Boolean);
      if (text.length) return text[0];
    }
    if (element.id) {
      const escapedId = CSS.escape(element.id);
      const labels = [];
      if (root.querySelector) labels.push(...root.querySelectorAll(`label[for="${escapedId}"]`));
      if (root !== document && document.querySelectorAll) {
        labels.push(...document.querySelectorAll(`label[for="${escapedId}"]`));
      }
      for (const label of labels) {
        const text = cleanLabel(label.innerText || label.textContent);
        if (text) return text;
      }
    }
    const wrappingLabel = closestComposed(element, "label");
    if (wrappingLabel) {
      const text = cleanLabel(wrappingLabel.innerText || wrappingLabel.textContent);
      if (text && text.length <= 300) return text;
    }

    // 2. aria-labelledby resolved inside the same ShadowRoot/root first.
    const labelledBy = (element.getAttribute("aria-labelledby") || "").trim();
    if (labelledBy) {
      const pieces = labelledBy
        .split(/\s+/)
        .map((id) => resolveById(root, id) || resolveById(document, id))
        .map((node) => cleanLabel(node?.innerText || node?.textContent))
        .filter(Boolean);
      if (pieces.length) return pieces.join(" ");
    }

    // 3. aria-label or humanized data-automation-id.
    const ariaLabel = cleanLabel(element.getAttribute("aria-label"));
    if (ariaLabel) return ariaLabel;
    const automationLabel = humanizeAutomationId(element.getAttribute("data-automation-id"));
    if (automationLabel) return automationLabel;

    // 4. Closest field container / question wrapper.
    const containerSelectors = [
      "[data-automation-id^='formField']",
      "[data-automation-id$='formField']",
      "[role='listitem']",
      ".application-question",
      ".field",
      "fieldset",
      "[class*='form-group' i]",
      "[class*='question' i]",
      "[data-automation-id*='formField' i]",
    ];
    let container = null;
    for (const selector of containerSelectors) {
      container = closestComposed(element, selector);
      if (container) break;
    }
    if (container) {
      const candidateSelectors = [
        "[data-automation-id='formLabel']",
        "[data-automation-id$='formLabel']",
        "[role='heading']",
        "h1, h2, h3, h4, h5, h6",
        "legend",
        "label",
        ".label",
        "[class*='label' i]",
      ];
      for (const selector of candidateSelectors) {
        for (const candidate of container.querySelectorAll(selector)) {
          if (candidate === element || candidate.contains(element)) continue;
          if (candidate.querySelector?.("input, textarea, select, [role='combobox']") &&
              !candidate.matches("[role='heading'], h1, h2, h3, h4, h5, h6")) {
            continue;
          }
          const text = cleanLabel(candidate.innerText || candidate.textContent);
          if (text && text.length <= 300 && !/^\*+$/.test(text)) return text;
        }
      }
    }

    // Group semantics: legend / question heading for fieldsets and radio groups.
    if (["radio", "radiogroup", "group", "list", "listbox", "listitem", "fieldset"].includes(
      role || tag
    )) {
      const groupText = cleanLabel(
        closestComposed(element, "fieldset")?.querySelector?.("legend")?.innerText
      );
      if (groupText) return groupText;
    }

    // 5. Placeholder / name attribute fallback.
    const placeholder = cleanLabel(element.getAttribute("placeholder"));
    if (placeholder && !/^(mm|dd|yyyy|search|select|choose|type here)$/i.test(placeholder)) {
      return placeholder;
    }
    const name = cleanLabel(element.getAttribute("name"));
    if (name) return humanizeAutomationId(name) || name;

    return "Unlabelled field";
  }

  const sectionHeadingSelector = [
    "[data-automation-id='sectionHeading']",
    "[data-automation-id*='SectionHeading' i]",
    "[data-automation-id*='sectionHeader' i]",
    "[data-automation-id*='Header' i]",
    "[role='heading']",
    "h1, h2, h3, h4",
    "legend",
    ".section-title, .section-header",
  ].join(", ");

  const sectionKeywords = /\b(my information|my experience|education|experience|work experience|employment|voluntary disclosures|self identify|application questions|personal information|contact information|address|additional information|questions|resume|attachments|skills|projects|certifications)\b/i;

  function resolveSectionContext(element, fieldLabel = "") {
    if (!element) return "";
    const normalizedFieldLabel = normalizeOption(fieldLabel);
    const checked = new Set();
    let node = element;
    let depth = 0;
    while (node && depth < 18) {
      depth += 1;
      if (node instanceof Element && !checked.has(node)) {
        checked.add(node);
        const isSectionLike = node.matches?.(
          "section, [role='region'], fieldset, [data-automation-id*='section' i], [data-automation-id*='formSection' i], [class*='section' i]"
        );
        if (isSectionLike) {
          const headings = [...node.querySelectorAll(sectionHeadingSelector)];
          for (const heading of headings) {
            if (heading === element || heading.contains(element)) continue;
            if (node.matches("fieldset") && heading.matches("legend") &&
                heading.closest("fieldset") === node.closest("fieldset")) {
              // A fieldset legend usually names the question, not the section.
              continue;
            }
            const text = cleanLabel(heading.innerText || heading.textContent);
            if (!text || text.length > 100) continue;
            if (normalizeOption(text) === normalizedFieldLabel) continue;
            if (sectionKeywords.test(text)) return text;
          }
        }
      }
      if (node.parentElement) {
        node = node.parentElement;
      } else {
        const root = node.getRootNode?.();
        node = root?.host || null;
      }
    }

    // Fallback: nearest preceding section heading in the same root.
    const root = getRootNodeSafe(element);
    if (root.querySelectorAll) {
      let best = null;
      for (const heading of root.querySelectorAll(sectionHeadingSelector)) {
        if (heading === element || heading.contains(element)) continue;
        const text = cleanLabel(heading.innerText || heading.textContent);
        if (!text || text.length > 100) continue;
        if (normalizeOption(text) === normalizedFieldLabel) continue;
        const relation = heading.compareDocumentPosition(element);
        if (!(relation & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        if (!best) {
          best = heading;
        } else {
          const bestRelation = best.compareDocumentPosition(heading);
          if (bestRelation & Node.DOCUMENT_POSITION_FOLLOWING) best = heading;
        }
      }
      if (best) {
        const text = cleanLabel(best.innerText || best.textContent);
        if (text && (sectionKeywords.test(text) || best.matches("h1, h2, h3, [role='heading']"))) {
          return text;
        }
      }
    }
    return "";
  }

  function isRequiredField(element, labelText) {
    if (!element) return false;
    if (element.required) return true;
    if (element.getAttribute("aria-required") === "true") return true;
    if (String(labelText || "").includes("*")) return true;
    const requiredMarker = element.getAttribute("data-required") === "true" ||
      element.getAttribute("aria-invalid") === "required";
    return requiredMarker;
  }

  function fieldDescription(element) {
    const root = getRootNodeSafe(element);
    const question = closestComposed(
      element, "[role='listitem'], [data-automation-id^='formField'], [role='group'], fieldset, [class*='form-group' i]"
    ) || element.parentElement;
    const describedBy = (element.getAttribute("aria-describedby") || "")
      .split(/\s+/)
      .map((id) => resolveById(root, id) || resolveById(document, id))
      .map((node) => cleanLabel(node?.innerText || node?.textContent))
      .filter(Boolean);
    const hints = question
      ? [...question.querySelectorAll(
        "[role='note'], [class*='description' i], [class*='helper' i], [class*='hint' i]"
      )].map((hint) => cleanLabel(hint.innerText || hint.textContent)).filter(Boolean)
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
    return cleanLabel(
      element.getAttribute("aria-label") ||
      element.labels?.[0]?.innerText ||
      element.querySelector("[class*='LabelText'], [class*='labelText']")?.innerText ||
      element.innerText ||
      element.getAttribute("data-value") ||
      element.value ||
      ""
    );
  }

  function dropdownOptionLabel(element) {
    return cleanLabel(
      element.getAttribute("data-value") ||
      element.getAttribute("aria-label") ||
      element.innerText ||
      element.textContent ||
      ""
    );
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
    if (normalizedLabel === normalizedDesired) return true;
    const labelTokens = new Set(normalizedLabel.split(/\s+/));
    const desiredTokens = normalizedDesired.split(/\s+/);
    if (normalizedLabel.startsWith(`${normalizedDesired} `) ||
        normalizedLabel.includes(` ${normalizedDesired} `)) return true;
    return desiredTokens.some((token) =>
      token.length > 1 && labelTokens.has(token)
    );
  }

  function optionMatchScore(label, desired) {
    const normalizedLabel = normalizeOption(label);
    const normalizedDesired = normalizeOption(desired);
    if (!normalizedLabel || !normalizedDesired) return 0;
    if (normalizedLabel === normalizedDesired) return 1000;
    if (normalizedLabel.startsWith(`${normalizedDesired} `)) {
      return 880 - Math.min(normalizedLabel.length - normalizedDesired.length, 100);
    }
    if (normalizedDesired.startsWith(`${normalizedLabel} `)) {
      return 820 - Math.min(normalizedDesired.length - normalizedLabel.length, 100);
    }
    if (normalizedLabel.endsWith(` ${normalizedDesired}`)) return 780;
    if (normalizedLabel.includes(` ${normalizedDesired} `)) return 760;
    const labelTokens = new Set(normalizedLabel.split(/\s+/));
    const desiredTokens = normalizedDesired.split(/\s+/).filter(Boolean);
    if (!desiredTokens.length) return 0;
    const significant = desiredTokens.filter((token) => token.length > 1 || /\d/.test(token));
    const matchedSignificant = significant.filter((token) => labelTokens.has(token));
    const matchedAll = desiredTokens.filter((token) => labelTokens.has(token));
    if (significant.length && matchedSignificant.length === significant.length) {
      return 700 - Math.min(desiredTokens.length, 50);
    }
    const prefixMatches = desiredTokens.filter((token) => {
      if (token.length < 3) return false;
      for (const labelToken of labelTokens) {
        if (labelToken.startsWith(token) || token.startsWith(labelToken)) return true;
      }
      return false;
    });
    if (significant.length && prefixMatches.length === significant.length) return 650;
    const ratio = matchedAll.length / desiredTokens.length;
    if ((matchedSignificant.length >= 1 && ratio >= 0.5) || ratio >= 0.75) {
      return 450 + Math.round(ratio * 180);
    }
    if (matchedSignificant.length >= 1 && matchedSignificant[0].length >= 4) {
      return 380 + matchedSignificant.length * 20;
    }
    return 0;
  }

  function bestMatchingOption(options, desired) {
    let best = null;
    let bestScore = 0;
    for (const option of options) {
      const score = optionMatchScore(option.label, desired);
      if (score > bestScore) {
        best = option;
        bestScore = score;
      }
    }
    return bestScore >= 320 ? best : null;
  }

  function isFilled(element) {
    if (!element) return false;
    if (element.type === "checkbox" || element.type === "radio" ||
        ["checkbox", "radio"].includes(element.getAttribute("role"))) {
      return Boolean(element.checked || element.getAttribute("aria-checked") === "true");
    }
    if (element.tagName === "SELECT") {
      return element.multiple
        ? [...element.selectedOptions].length > 0
        : element.selectedIndex >= 0 && element.options[element.selectedIndex].value !== "";
    }
    return Boolean(String(element.value ?? element.innerText ?? "").trim());
  }

  const dropdownOptionSelector = [
    "[role='option']",
    "[data-automation-id='promptOption']",
    "[data-automation-id='selectOption']",
    "[data-automation-id*='promptOption' i]",
    ".select__option",
    "[class*='select__option' i]",
  ].join(", ");

  function visibleDropdownOptions(roots = collectRoots(document)) {
    const seenOptions = new Set();
    const options = [];
    for (const root of roots) {
      for (const option of root.querySelectorAll(dropdownOptionSelector)) {
        if (seenOptions.has(option) || !visible(option)) continue;
        const label = dropdownOptionLabel(option);
        const normalized = normalizeOption(label);
        if (!normalized || /^(choose|select|loading|no options|searching)/.test(normalized)) {
          continue;
        }
        seenOptions.add(option);
        options.push({ element: option, label });
      }
    }
    return options;
  }

  function isComboboxElement(element) {
    if (!element || !(element instanceof Element)) return false;
    if (element.tagName === "SELECT") return false;
    return Boolean(
      element.matches?.(
        "[role='combobox'], [aria-haspopup='listbox'], [aria-autocomplete='list'], " +
        "[data-automation-id='selectWidget'], [data-automation-id='multiSelectContainer'], " +
        ".select__control, .select__container"
      ) || element.closest?.(".select__control") ||
      element.closest?.("[data-automation-id='selectWidget']")
    );
  }

  function findComboboxTrigger(element) {
    if (!element) return null;
    if (element.matches?.(
      "input, textarea, button, [role='combobox'], [aria-haspopup='listbox'], " +
      "[aria-autocomplete='list'], [data-automation-id='selectWidget'], .select__control"
    )) {
      if (element.matches?.("[data-automation-id='selectWidget']") && !element.matches("button")) {
        const widgetTrigger = element.querySelector?.(
          "button, [role='combobox'], [aria-haspopup='listbox'], input:not([type='hidden']):not([type='file'])"
        );
        if (widgetTrigger) return widgetTrigger;
      }
      return element;
    }
    const inner = element.querySelector?.(
      "button, [role='combobox'], [aria-haspopup='listbox'], [aria-autocomplete='list'], " +
      ".select__control, input:not([type='hidden']):not([type='file'])"
    );
    if (inner) return inner;
    return closestComposed(element, ".select__control, [data-automation-id='selectWidget']") || element;
  }

  function findComboboxInput(trigger, container) {
    const candidates = [];
    for (const host of [trigger, container, trigger?.parentElement]) {
      if (!host) continue;
      if (host.matches?.("input:not([type='hidden']), textarea, [contenteditable='true'], [role='textbox']")) {
        candidates.push(host);
      }
      candidates.push(...(host.querySelectorAll?.(
        "input:not([type='hidden']):not([type='file']), textarea, [contenteditable='true'], [role='textbox']"
      ) || []));
      if (host.parentElement) {
        candidates.push(...host.parentElement.querySelectorAll?.(
          ":scope > input:not([type='hidden']):not([type='file'])"
        ) || []);
      }
    }
    return [...new Set(candidates)].find((input) =>
      (input.matches?.("input[aria-autocomplete='list'], input[role='combobox'], [data-automation-id*='search' i], .select__input") ||
        input.closest?.(".select__control") || input.closest?.("[data-automation-id='selectWidget']") ||
        input.getAttribute("role") === "combobox") && visible(input)
    ) || [...new Set(candidates)].find((input) => visible(input)) || null;
  }

  function dispatchMouseClick(element) {
    if (!element) return;
    element.scrollIntoView?.({ block: "center", inline: "nearest" });
    for (const type of ["mousedown", "mouseup", "click"]) {
      element.dispatchEvent(new MouseEvent(type, {
        bubbles: true, cancelable: true, composed: true, view: window, button: 0,
      }));
    }
  }

  function pressKey(element, key) {
    const target = element || document.activeElement || document.body;
    for (const type of ["keydown", "keyup"]) {
      target?.dispatchEvent?.(new KeyboardEvent(type, {
        key, code: key, bubbles: true, cancelable: true, composed: true,
      }));
    }
  }

  function setNativeValue(element, value, options = {}) {
    if (!element) return;
    const tag = element.tagName;
    const prototype = tag === "TEXTAREA"
      ? HTMLTextAreaElement.prototype
      : tag === "SELECT"
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
    try {
      if (descriptor?.set) descriptor.set.call(element, value);
      else element.value = value;
    } catch {
      element.value = value;
    }
    try {
      if (element._valueTracker && typeof element._valueTracker.setValue === "function") {
        element._valueTracker.setValue("");
      }
    } catch {
      // Ignore non-React elements without a tracker.
    }
    if (options.focus !== false) {
      try {
        element.focus?.({ preventScroll: true });
      } catch {
        element.focus?.();
      }
      element.dispatchEvent(new FocusEvent("focus", { bubbles: true, composed: true }));
    }
    const text = String(value);
    element.dispatchEvent(new InputEvent("input", {
      bubbles: true, composed: true, inputType: "insertText", data: text,
    }));
    if (options.change !== false) {
      element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    }
    if (options.blur !== false) {
      element.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));
    }
  }

  function findDateControls(roots) {
    const segmentNames = {
      month: "dateSectionMonth",
      day: "dateSectionDay",
      year: "dateSectionYear",
    };
    const result = [];
    for (const root of roots) {
      for (const [part, automationId] of Object.entries(segmentNames)) {
        const nodes = root.querySelectorAll(
          `[data-automation-id='${automationId}'], [data-automation-id^='${automationId}'], [data-automation-id*='${automationId}' i]`
        );
        for (const node of nodes) {
          let control = node;
          if (!node.matches?.("input, select, textarea")) {
            control = node.querySelector?.("input:not([type='hidden']), select, textarea") || node;
          }
          if (!control) continue;
          result.push({ part, node, control });
        }
      }
    }
    return result;
  }

  function dateGroupContainer(control, node) {
    return closestComposed(
      node || control,
      "[data-automation-id='dateSection'], [data-automation-id$='dateSection'], " +
      "[data-automation-id*='dateWidget' i], [data-automation-id^='formField'], " +
      "[role='listitem'], fieldset"
    ) || control.parentElement || node?.parentElement || null;
  }

  function dateFieldHost(group) {
    return closestComposed(
      group,
      "[data-automation-id^='formField'], [role='listitem'], fieldset, [class*='form-group' i]"
    ) || group;
  }

  function markDescendantsGrouped(container, groupedControls, registerOptions = false) {
    if (!container?.querySelectorAll) return;
    for (const child of container.querySelectorAll(
      "input, textarea, select, button, [contenteditable='true'], [role='combobox'], " +
      "[role='textbox'], [role='radio'], [role='checkbox'], [role='listbox'], [role='option']"
    )) {
      groupedControls.add(child);
      if (registerOptions) registerElement(child);
    }
  }

  function getRadioPeers(element) {
    if (!element) return [];
    const role = (element.getAttribute?.("role") || "").toLowerCase();
    const root = getRootNodeSafe(element);
    if (role === "radiogroup") {
      const options = [...element.querySelectorAll("[role='radio'], input[type='radio']")];
      if (options.length) return options;
    }
    if (element.name) {
      const selector = `input[type='radio'][name="${CSS.escape(element.name)}"], ` +
        `[role='radio'][name="${CSS.escape(element.name)}"]`;
      const named = [...(root.querySelectorAll?.(selector) || [])];
      if (named.length) return named;
    }
    const container = closestComposed(
      element, "[role='radiogroup'], [role='group'], [role='listitem'], fieldset"
    );
    if (container) {
      const options = [...container.querySelectorAll("[role='radio'], input[type='radio']")];
      if (options.length) return options;
    }
    return element.matches?.("[role='radio'], input[type='radio']") ? [element] : [];
  }

  function markRadioPeers(element, groupedControls) {
    for (const peer of getRadioPeers(element)) {
      groupedControls.add(peer);
      registerElement(peer);
    }
  }

  function detectEmptyRepeatableSections(roots) {
    const addButtons = [];
    for (const root of roots) {
      for (const button of root.querySelectorAll(
        "[data-automation-id='add-button'], button[data-automation-id*='add' i], [role='button'][data-automation-id*='add' i]"
      )) {
        if (!visible(button) || addButtons.includes(button)) continue;
        addButtons.push(button);
      }
    }
    const emptySections = [];
    for (const button of addButtons) {
      const buttonText = normalizeOption(button.getAttribute("aria-label") || button.innerText || "");
      const section = closestComposed(
        button,
        "section, fieldset, [role='group'], [data-automation-id*='formSection' i], " +
        "[data-automation-id*='section' i], [class*='section' i]"
      ) || button.parentElement?.parentElement || null;
      const sectionText = normalizeOption(section?.innerText || "");
      const combined = `${buttonText} ${sectionText}`;
      const relevant = /\b(education|experience|work experience|employment|academic)\b/.test(combined);
      if (!relevant && !/^add\b/.test(buttonText)) continue;
      const hasExpandedFields = Boolean(section?.querySelector?.(
        "input:not([type='hidden']):not([type='file']), textarea, select, [role='combobox'], [contenteditable='true']"
      ));
      if (!hasExpandedFields) {
        emptySections.push({ button, section, title: cleanLabel(section?.innerText || "") });
      }
    }
    return emptySections;
  }

  function showRepeatableSectionBanner() {
    if (document.querySelector("[data-formix-repeatable-banner]")) return;
    const banner = document.createElement("div");
    banner.setAttribute("data-formix-repeatable-banner", "");
    banner.textContent = "Click 'Add' on Education / Experience sections first, then click Fill Current Form";
    banner.style.cssText = [
      "position:fixed",
      "top:16px",
      "left:50%",
      "transform:translateX(-50%)",
      "z-index:2147483647",
      "max-width:min(620px,calc(100vw - 32px))",
      "padding:10px 16px",
      "border:1px solid rgba(212,175,55,.65)",
      "border-radius:10px",
      "background:#2a2c32",
      "color:#f5c84c",
      "font:600 13px/1.4 Inter,-apple-system,Segoe UI,sans-serif",
      "box-shadow:0 8px 24px rgba(15,17,21,.35)",
      "text-align:center",
      "pointer-events:none",
    ].join(";");
    (document.body || document.documentElement)?.appendChild(banner);
  }

  async function extractFields() {
    const fields = [];
    const groupedControls = new Set();
    const uploadContainers = new Set();
    const dateControls = new Set();
    const seenRadioGroups = new Set();
    const processedComboboxes = new Set();
    elementRegistry.clear();
    const roots = collectRoots(document);

    const pushField = (field) => fields.push(field);

    // Radio groups (ARIA or native fieldset)
    for (const root of roots) {
      for (const group of root.querySelectorAll("[role='radiogroup']")) {
        const options = [...group.querySelectorAll("[role='radio'], input[type='radio']")];
        if (!options.length || !visible(group) || !options.some((option) => visible(option))) continue;
        const id = registerElement(group);
        const label = resolveFieldLabel(group);
        for (const option of options) {
          groupedControls.add(option);
          registerElement(option);
        }
        pushField({
          id,
          label,
          type: "radio",
          required: isRequiredField(group, label),
          options: [...new Set(options.map(optionLabel).filter(Boolean))],
          already_filled: options.some(isFilled),
          multiple: false,
          placeholder: null,
          description: fieldDescription(group),
          section_context: resolveSectionContext(group, label),
        });
      }
    }

    // Checkbox groups
    for (const root of roots) {
      for (const group of root.querySelectorAll(
        "[role='group'], [role='listitem'], [role='list'], fieldset"
      )) {
        const options = [...group.querySelectorAll("[role='checkbox'], input[type='checkbox']")];
        if (!options.length || !visible(group) || !options.some((option) => visible(option))) continue;
        const nestedQuestionHasOptions = [...group.querySelectorAll(
          "[role='group'], [role='listitem'], fieldset"
        )].some((nested) =>
          nested !== group && nested.querySelector("[role='checkbox'], input[type='checkbox']")
        );
        if (nestedQuestionHasOptions || options.some((option) => groupedControls.has(option))) continue;
        const id = registerElement(group);
        const label = resolveFieldLabel(group);
        for (const option of options) {
          groupedControls.add(option);
          registerElement(option);
        }
        pushField({
          id,
          label,
          type: "checkbox",
          multiple: true,
          required: isRequiredField(group, label),
          options: [...new Set(options.map(optionLabel).filter(Boolean))],
          already_filled: false,
          placeholder: null,
          description: fieldDescription(group),
          section_context: resolveSectionContext(group, label),
        });
      }
    }

    // Custom searchable comboboxes (Workday selectWidget, React-Select, Greenhouse/Lever/Ashby)
    const comboboxSelector = [
      "[data-automation-id='selectWidget']",
      "[data-automation-id='multiSelectContainer']",
      "[role='combobox']",
      "[aria-haspopup='listbox']",
      "[aria-autocomplete='list']",
      ".select__control",
      ".select__container",
    ].join(", ");
    for (const root of roots) {
      for (const candidate of root.querySelectorAll(comboboxSelector)) {
        if (candidate.tagName === "SELECT" || groupedControls.has(candidate) || dateControls.has(candidate)) continue;
        let target = candidate;
        if (candidate.matches("input, textarea")) {
          const selectControl = closestComposed(candidate, ".select__control, .select__container");
          if (selectControl) target = selectControl;
        }
        if (processedComboboxes.has(target) ||
            [...processedComboboxes].some((processed) => processed.contains?.(target))) continue;
        if (!visible(target) && ![...target.querySelectorAll?.("input:not([type='hidden']), [role='combobox']") || []].some(visible)) {
          continue;
        }
        if (target.closest?.("[role='listbox']") && !target.matches("[role='combobox']")) continue;
        // Skip the inner role=combobox input if its outer custom container is already represented.
        const outerContainer = closestComposed(target, ".select__container, .select__control, [data-automation-id='selectWidget'], [data-automation-id='multiSelectContainer']");
        if (outerContainer && outerContainer !== target &&
            (processedComboboxes.has(outerContainer) ||
             [...processedComboboxes].some((processed) => processed.contains?.(outerContainer)))) continue;
        const canonical = outerContainer && outerContainer !== target ? outerContainer : target;
        if (processedComboboxes.has(canonical) ||
            [...processedComboboxes].some((processed) => processed.contains?.(canonical))) continue;
        processedComboboxes.add(canonical);
        if (target !== canonical) processedComboboxes.add(target);
        const id = registerElement(canonical);
        registerElement(target);
        const innerInputs = [
          ...(canonical.matches("input, textarea") ? [canonical] : []),
          ...(canonical.querySelectorAll?.("input:not([type='hidden']), textarea, [role='combobox']") || []),
        ];
        const input = findComboboxInput(target, canonical);
        const labelCandidates = [canonical, target, input, ...innerInputs]
          .filter((candidate, index, list) => candidate && list.indexOf(candidate) === index);
        let label = "";
        for (const candidate of labelCandidates) {
          const candidateLabel = resolveFieldLabel(candidate);
          if (candidateLabel && !/^unlabelled field$/i.test(candidateLabel)) {
            label = candidateLabel;
            break;
          }
        }
        if (!label) label = "Unlabelled field";
        markDescendantsGrouped(canonical, groupedControls, true);
        const required = isRequiredField(canonical, label) ||
          innerInputs.some((item) => isRequiredField(item, label));
        const selectedText = cleanLabel(
          canonical.querySelector?.(
            ".select__single-value, .select__multi-value__label, " +
            "[data-automation-id='selectedItem'], [data-automation-id='selectedValue'], " +
            "[data-automation-id='selectedValueText'], [data-automation-id='promptOption']"
          )?.innerText ||
          (canonical.matches("input, textarea") ? canonical.value : "")
        );
        const placeholder = cleanLabel(
          input?.getAttribute("placeholder") ||
          canonical.querySelector?.("[class*='placeholder' i]")?.innerText || ""
        );
        const options = [];
        const controlsId = (canonical.getAttribute?.("aria-controls") ||
          canonical.getAttribute?.("aria-owns") ||
          input?.getAttribute("aria-controls") || input?.getAttribute("aria-owns") || "").split(/\s+/)[0];
        if (controlsId) {
          const listbox = resolveById(getRootNodeSafe(canonical), controlsId) ||
            resolveById(document, controlsId);
          if (listbox) {
            for (const option of listbox.querySelectorAll("[role='option'], [data-automation-id='promptOption']")) {
              const text = dropdownOptionLabel(option);
              if (text && !options.includes(text)) options.push(text);
            }
          }
        }
        const alreadyFilled = Boolean(
          selectedText &&
          !/^(select|choose|search|start typing|type to search)/i.test(normalizeOption(selectedText))
        );
        pushField({
          id,
          label,
          type: "select",
          required,
          options,
          already_filled: alreadyFilled,
          multiple: canonical.getAttribute?.("aria-multiselectable") === "true" ||
            canonical.querySelector?.(".select__multi-value, [data-automation-id='multiSelect']") !== null,
          placeholder: placeholder || null,
          description: fieldDescription(canonical),
          section_context: resolveSectionContext(canonical, label),
        });
      }
    }

    // Standalone listboxes still expose a visible option collection.
    for (const root of roots) {
      for (const listbox of root.querySelectorAll("[role='listbox']")) {
        if (!visible(listbox) || groupedControls.has(listbox)) continue;
        if (listbox.closest("[role='combobox'], [data-automation-id='selectWidget'], .select__control")) continue;
        const id = registerElement(listbox);
        const label = resolveFieldLabel(listbox);
        let options = [...listbox.querySelectorAll("[role='option'], [data-automation-id='promptOption']")]
          .filter(visible)
          .map(dropdownOptionLabel)
          .filter((option) => option && !normalizeOption(option).startsWith("choose"));
        if (!options.length) {
          listbox.scrollIntoView?.({ block: "center", inline: "nearest" });
          dispatchMouseClick(listbox);
          await wait(200);
          options = visibleDropdownOptions(collectRoots(document))
            .map(({ label: optionText }) => optionText);
          pressEscape(listbox);
          await wait(50);
        }
        if (!options.length) continue;
        markDescendantsGrouped(listbox, groupedControls, true);
        pushField({
          id,
          label,
          type: "select",
          required: isRequiredField(listbox, label),
          options: [...new Set(options)],
          already_filled: isFilled(listbox),
          multiple: listbox.getAttribute("aria-multiselectable") === "true",
          placeholder: null,
          description: fieldDescription(listbox),
          section_context: resolveSectionContext(listbox, label),
        });
      }
    }

    // Upload buttons (Google Drive picker / manual attachment controls)
    for (const root of roots) {
      for (const button of root.querySelectorAll("button, [role='button']")) {
        const buttonLabel = normalizeOption(
          button.getAttribute("aria-label") || button.innerText || ""
        );
        if (!/\b(add file|upload resume|upload cv|add attachment|upload file)\b/.test(buttonLabel)) continue;
        const container = closestComposed(button, "[role='listitem'], fieldset, [data-automation-id^='formField']") ||
          button.parentElement;
        if (!container || uploadContainers.has(container) ||
            container.querySelector("input[type='file']")) continue;
        uploadContainers.add(container);
        const id = registerElement(container);
        registerElement(button);
        const label = resolveFieldLabel(container);
        pushField({
          id,
          label,
          type: "manual_upload",
          required: isRequiredField(container, label),
          options: [],
          already_filled: false,
          multiple: false,
          placeholder: null,
          description: fieldDescription(container),
          section_context: resolveSectionContext(container, label),
        });
      }
    }

    // Workday split date widgets (MM / DD / YYYY or MM / YYYY)
    const dateGroups = new Map();
    for (const { part, node, control } of findDateControls(roots)) {
      if (!control || !visible(control)) continue;
      const group = dateGroupContainer(control, node);
      if (!group) continue;
      if (!dateGroups.has(group)) dateGroups.set(group, {});
      if (!dateGroups.get(group)[part]) dateGroups.get(group)[part] = control;
    }
    for (const [group, parts] of dateGroups.entries()) {
      const controls = Object.values(parts);
      if (!controls.length) continue;
      const host = dateFieldHost(group);
      let label = resolveFieldLabel(host);
      if (!label || /^(month|day|year|date|mm|dd|yyyy|mm dd yyyy)$/i.test(label)) {
        label = resolveFieldLabel(group);
      }
      if (!label || /^(month|day|year|date|mm|dd|yyyy|mm dd yyyy)$/i.test(label)) {
        label = "Date";
      }
      const id = registerElement(group);
      for (const control of controls) {
        groupedControls.add(control);
        dateControls.add(control);
        registerElement(control);
      }
      const alreadyFilled = controls.every((control) => {
        if (control.tagName === "SELECT") return Boolean(control.value);
        return Boolean(String(control.value || "").trim());
      });
      pushField({
        id,
        label,
        type: "date",
        required: isRequiredField(host, label) || controls.some((control) => isRequiredField(control, label)),
        options: [],
        already_filled: alreadyFilled,
        multiple: false,
        placeholder: null,
        description: fieldDescription(host),
        section_context: resolveSectionContext(host, label),
      });
    }

    // Native and ARIA inputs/selects/textareas/contenteditable controls
    for (const root of roots) {
      const elements = root.querySelectorAll(
        "input, textarea, select, [contenteditable='true'], [contenteditable=''], " +
        "[role='textbox'], [role='combobox'], [role='radio'], [role='checkbox']"
      );
      for (const element of elements) {
        if (groupedControls.has(element) || dateControls.has(element)) continue;
        if (processedComboboxes.has(element)) continue;
        if (element.closest?.("[role='listbox']")) continue;
        if (element.closest?.("[data-formix-ignore]")) continue;
        const tag = element.tagName.toLowerCase();
        const type = (element.getAttribute("type") || tag).toLowerCase();
        if (type !== "file" && !visible(element)) continue;
        if (element.disabled || element.readOnly) continue;
        const role = (element.getAttribute("role") || "").toLowerCase();
        if (isComboboxElement(element) &&
            !element.matches("[role='combobox'], [data-automation-id='selectWidget'], input[aria-autocomplete='list']")) {
          continue;
        }
        let fieldType = type;
        if (role === "radio") fieldType = "radio";
        else if (role === "checkbox") fieldType = "checkbox";
        else if (role === "combobox" || role === "listbox") fieldType = "select";
        else if (tag === "select") fieldType = "select";
        else if (element.isContentEditable || role === "textbox") fieldType = "contenteditable";
        if (["hidden", "submit", "button", "reset", "password", "image"].includes(fieldType)) continue;
        if (["button", "submit", "reset"].includes(tag)) continue;
        if (["checkbox", "radio"].includes(fieldType) &&
            element.matches("input[type='checkbox'], input[type='radio']") &&
            !element.closest("label") &&
            !element.getAttribute("aria-label") &&
            !element.getAttribute("aria-labelledby") &&
            !element.id &&
            !element.name) {
          // Still supported, just falls back to nearby container label below.
        }
        if (fieldType === "radio" && element.name) {
          const key = `radio:${element.name}`;
          if (seenRadioGroups.has(key)) continue;
          seenRadioGroups.add(key);
        }
        if (element.matches("[role='radio'], input[type='radio']")) {
          markRadioPeers(element, groupedControls);
          groupedControls.add(element);
        }
        const id = registerElement(element);
        const peers = fieldType === "radio" ? getRadioPeers(element) : [];
        let options = [];
        if (tag === "select") {
          options = [...element.options].map((option) => cleanLabel(option.label || option.value)).filter(Boolean);
        } else if (fieldType === "radio") {
          options = peers.map(optionLabel).filter(Boolean);
        } else if (fieldType === "select") {
          options = visibleDropdownOptions(roots).map(({ label: optionText }) => optionText);
        }
        const label = resolveFieldLabel(element);
        const description = fieldDescription(element);
        const limits = fieldLimits(element, label, description);
        pushField({
          id,
          label,
          type: fieldType,
          required: isRequiredField(element, label),
          options: [...new Set(options)],
          already_filled: fieldType === "radio" ? peers.some(isFilled) : isFilled(element),
          multiple: Boolean(element.multiple || (tag === "select" && element.multiple)),
          placeholder: cleanLabel(element.getAttribute("placeholder")) || null,
          max_length: Number(element.maxLength) > 0 ? Number(element.maxLength) : null,
          description,
          section_context: resolveSectionContext(element, label),
          ...limits,
        });
      }
    }

    // Workday repeatable Education / Experience sections prompt
    const emptyRepeatableSections = detectEmptyRepeatableSections(roots);
    if (emptyRepeatableSections.length) {
      showRepeatableSectionBanner();
    }

    return fields.map((field) => ({
      multiple: false,
      placeholder: null,
      description: "",
      section_context: "",
      max_length: null,
      max_chars: null,
      max_words: null,
      ...field,
    }));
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

  function checkboxElements(element) {
    if (!element) return [];
    const scoped = element.querySelectorAll?.("[role='checkbox'], input[type='checkbox']") || [];
    if (scoped.length) return [...new Set(scoped)];
    if (element.matches?.("[role='checkbox'], input[type='checkbox']")) return [element];
    return [];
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

  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const monthLookup = new Map();
  for (const [index, name] of monthNames.entries()) {
    const number = String(index + 1).padStart(2, "0");
    monthLookup.set(name.toLowerCase(), { number, name });
    monthLookup.set(name.slice(0, 3).toLowerCase(), { number, name });
    monthLookup.set(number, { number, name });
    monthLookup.set(String(index + 1), { number, name });
  }

  function parseDateParts(value) {
    const text = cleanLabel(value);
    if (!text) return null;
    const make = (monthValue, dayValue, yearValue) => {
      const monthInfo = monthValue ? monthLookup.get(String(monthValue).toLowerCase()) : null;
      return {
        month: monthInfo?.number || (monthValue ? String(monthValue).padStart(2, "0") : null),
        monthName: monthInfo?.name || null,
        day: dayValue ? String(dayValue).padStart(2, "0") : null,
        year: yearValue ? String(yearValue) : null,
      };
    };
    let match = text.match(/\b(\d{4})-(\d{1,2})(?:-(\d{1,2}))?\b/);
    if (match) return make(match[2], match[3], match[1]);
    match = text.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
    if (match) {
      let year = match[3];
      if (year.length === 2) year = `20${year}`;
      return make(match[1], match[2], year);
    }
    match = text.match(/\b(\d{1,2})[\/.\-](\d{4})\b/);
    if (match) return make(match[1], null, match[2]);
    match = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b/);
    if (match && monthLookup.has(match[1].toLowerCase())) {
      return make(match[1].toLowerCase(), match[2], match[3]);
    }
    match = text.match(/\b([A-Za-z]{3,9})\.?,?\s+(\d{4})\b/);
    if (match && monthLookup.has(match[1].toLowerCase())) {
      return make(match[1].toLowerCase(), null, match[2]);
    }
    match = text.match(/\b(19|20)\d{2}\b/);
    if (match) return make(null, null, match[0]);
    return null;
  }

  function getDateSegments(target) {
    if (!target) return {};
    const segments = {};
    const nodes = [];
    const segmentSelector = "[data-automation-id*='dateSectionMonth' i], " +
      "[data-automation-id*='dateSectionDay' i], [data-automation-id*='dateSectionYear' i]";
    if (target.matches?.(segmentSelector)) nodes.push(target);
    nodes.push(...(target.querySelectorAll?.(segmentSelector) || []));
    for (const node of nodes) {
      const automationId = node.getAttribute?.("data-automation-id") || "";
      const part = /month/i.test(automationId) ? "month" :
        /day/i.test(automationId) ? "day" :
        /year/i.test(automationId) ? "year" : null;
      if (!part || segments[part]) continue;
      const control = node.matches?.("input, select, textarea")
        ? node
        : node.querySelector?.("input:not([type='hidden']), select, textarea");
      if (control && !control.disabled && !control.readOnly) segments[part] = control;
    }
    if (!segments.month && !segments.day && !segments.year) {
      for (const control of target.querySelectorAll?.("input, select") || []) {
        if (control.disabled || control.readOnly) continue;
        const hint = `${control.getAttribute("placeholder") || ""} ${control.getAttribute("aria-label") || ""}`;
        if (!segments.month && /\bmm\b|month/i.test(hint)) segments.month = control;
        else if (!segments.day && /\bdd\b|day/i.test(hint)) segments.day = control;
        else if (!segments.year && /\byyyy\b|\byear\b/i.test(hint)) segments.year = control;
      }
    }
    return segments;
  }

  function setDateSegmentControl(control, part, parsed) {
    if (!control) return false;
    if (part === "month" && !parsed.month) return false;
    if (part === "day" && !parsed.day) return false;
    if (part === "year" && !parsed.year) return false;
    if (control.tagName === "SELECT") {
      const candidates = part === "month" && parsed.monthName
        ? [parsed.month, parsed.monthName]
        : [parsed[part]];
      const options = [...control.options].filter((option) => option.value !== "");
      let chosen = null;
      for (const desired of candidates) {
        const normalizedDesired = normalizeOption(desired);
        chosen = options.find((option) =>
          normalizeOption(option.value) === normalizedDesired ||
          normalizeOption(option.text) === normalizedDesired
        );
        if (chosen) break;
        chosen = bestMatchingOption(
          options.map((option) => ({ element: option, label: option.text || option.value })),
          desired
        )?.element || null;
        if (chosen) break;
      }
      if (!chosen) return false;
      setNativeValue(control, chosen.value);
      return true;
    }
    const desired = part === "month"
      ? (/mmm|month\s*name/i.test(`${control.getAttribute("placeholder") || ""} ${control.getAttribute("aria-label") || ""}`) && parsed.monthName
        ? parsed.monthName
        : parsed.month)
      : parsed[part];
    setNativeValue(control, desired);
    return true;
  }

  function fillDateSegments(target, value) {
    const segments = getDateSegments(target);
    if (!Object.keys(segments).length) return null;
    const parsed = parseDateParts(value);
    if (!parsed) return false;
    let handled = false;
    let allOk = true;
    for (const part of ["month", "day", "year"]) {
      const control = segments[part];
      if (!control) continue;
      const partValue = part === "month" ? parsed.month : parsed[part];
      if (!partValue) continue;
      handled = true;
      if (!setDateSegmentControl(control, part, parsed)) allOk = false;
    }
    if (!handled) return false;
    return allOk;
  }

  function pressEscape(element) {
    pressKey(element || document.activeElement || document.body, "Escape");
  }

  async function applyCombobox(element, desiredValue) {
    const desired = String(desiredValue || "").trim();
    if (!desired) return false;
    const trigger = findComboboxTrigger(element) || element;
    trigger.scrollIntoView?.({ block: "center", inline: "nearest" });
    dispatchMouseClick(trigger);
    await wait(120);

    let input = findComboboxInput(trigger, element);
    if (!input || !input.isConnected) {
      const overlayInputs = collectRoots(document)
        .flatMap((root) => [...root.querySelectorAll(
          "input:not([type='hidden']):not([type='file']):not([type='checkbox']):not([type='radio']), textarea, [contenteditable='true']"
        )])
        .filter((candidate) =>
          candidate.isConnected && !candidate.disabled && !candidate.readOnly &&
          (visible(candidate) || candidate.closest(".select__control, [data-automation-id='selectWidget']"))
        );
      input = overlayInputs.find((candidate) =>
        candidate === trigger ||
        candidate.getAttribute("role") === "combobox" ||
        candidate.getAttribute("aria-autocomplete") === "list" ||
        /search|type here|start typing/i.test(
          `${candidate.getAttribute("data-automation-id") || ""} ${candidate.getAttribute("placeholder") || ""} ${candidate.getAttribute("aria-label") || ""}`
        )
      ) || overlayInputs[0] || null;
    }

    if (input) {
      if (input.matches("input, textarea")) {
        input.focus?.({ preventScroll: true });
        input.dispatchEvent(new FocusEvent("focus", { bubbles: true, composed: true }));
        setNativeValue(input, desired, { blur: false, change: false });
      } else if (input.isContentEditable) {
        input.textContent = desired;
        input.dispatchEvent(new InputEvent("input", {
          bubbles: true, composed: true, inputType: "insertText", data: desired,
        }));
      }
    }

    await wait(420);
    let options = visibleDropdownOptions(collectRoots(document));
    if (!options.length) {
      await wait(120);
      options = visibleDropdownOptions(collectRoots(document));
    }
    const match = bestMatchingOption(options, desired);
    if (!match) {
      pressEscape(input || trigger);
      await wait(50);
      return false;
    }
    match.element.scrollIntoView?.({ block: "center", inline: "nearest" });
    dispatchMouseClick(match.element);
    await wait(80);
    if (match.element.isConnected && visible(match.element)) {
      pressKey(input || trigger, "Enter");
      await wait(80);
    }
    input?.dispatchEvent?.(new FocusEvent("blur", { bubbles: true, composed: true }));
    return true;
  }

  function selectNativeOption(element, value, values) {
    const desiredValues = choiceValues(value, values);
    if (!desiredValues.length) return false;
    const available = [...element.options].filter((option) => !option.disabled);
    const optionEntries = available.map((option) => ({
      element: option,
      label: cleanLabel(option.label || option.text || option.value),
      value: option.value,
    }));
    const matches = [];
    for (const desired of desiredValues) {
      const best = bestMatchingOption(optionEntries, desired)?.element ||
        available.find((option) =>
          normalizedOptionMatches(option.value, desired) ||
          normalizedOptionMatches(option.label || option.text || "", desired)
        );
      if (best && !matches.includes(best)) matches.push(best);
    }
    if (!matches.length) return false;
    if (element.multiple) {
      for (const option of available) option.selected = matches.includes(option);
      element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
    } else {
      setNativeValue(element, matches[0].value);
    }
    return true;
  }

  async function setCheckboxState(option, checked) {
    if (!option) return false;
    const isAria = option.getAttribute("role") === "checkbox";
    const readState = () => isAria
      ? option.getAttribute("aria-checked") === "true"
      : Boolean(option.checked);
    if (readState() === checked) return true;
    option.scrollIntoView?.({ block: "center", inline: "nearest" });
    option.dispatchEvent(new MouseEvent("mousedown", {
      bubbles: true, cancelable: true, composed: true, view: window, button: 0,
    }));
    option.click();
    await wait(40);
    let updated = readState();
    if (updated !== checked) {
      option.dispatchEvent(new MouseEvent("click", {
        bubbles: true, cancelable: true, composed: true, view: window,
      }));
      await wait(40);
      updated = readState();
    }
    if (updated !== checked && option.matches("input[type='checkbox']")) {
      option.checked = checked;
      option.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
      option.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      updated = option.checked;
    }
    return updated === checked;
  }

  async function applyValue(element, field, value, values) {
    const multipleValues = choiceValues(value, values);
    const segments = getDateSegments(element);
    if (field.type === "date" || Object.keys(segments).length) {
      const dateResult = fillDateSegments(element, Array.isArray(value) ? value[0] : value);
      if (dateResult !== null) return dateResult;
    }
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
        allChecked = (await setCheckboxState(option, true)) && allChecked;
      }
      return allChecked;
    }
    if (field.type === "checkbox") {
      const checked = typeof value === "boolean"
        ? value
        : /^(yes|true|1|agree|accept|checked)$/i.test(String(value).trim());
      const isDirectControl = element.matches?.(
        "input[type='checkbox'], [role='checkbox']"
      );
      if (isDirectControl) {
        return setCheckboxState(element, checked);
      }
      const nestedOptions = [...element.querySelectorAll?.(
        "[role='checkbox'], input[type='checkbox']"
      ) || []];
      if (nestedOptions.length === 1) {
        return setCheckboxState(nestedOptions[0], checked);
      }
      if (nestedOptions.length > 1) {
        if (checked) return false;
        let allUnchecked = true;
        for (const option of nestedOptions) {
          allUnchecked = (await setCheckboxState(option, false)) && allUnchecked;
        }
        return allUnchecked;
      }
      return false;
    }
    if (field.type === "radio") {
      const desired = normalizeOption(value);
      const radios = getRadioPeers(element);
      const match = radios.find((radio) => optionMatches(radio, desired)) ||
        bestMatchingOption(
          radios.map((radio) => ({ element: radio, label: optionLabel(radio) })),
          value
        )?.element;
      if (!match) return false;
      match.scrollIntoView?.({ block: "center", inline: "nearest" });
      dispatchMouseClick(match);
      await wait(40);
      if (match.getAttribute("role") === "radio" && match.getAttribute("aria-checked") !== "true") {
        match.dispatchEvent(new MouseEvent("click", {
          bubbles: true, cancelable: true, composed: true, view: window,
        }));
        await wait(30);
        if (match.getAttribute("aria-checked") !== "true") return false;
      } else if (match.type === "radio" && !match.checked) {
        match.checked = true;
        match.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
        match.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      }
      return true;
    }
    if (isComboboxElement(element)) {
      return applyCombobox(element, Array.isArray(value) ? value[0] : value);
    }
    if (element.getAttribute("role") === "listbox") {
      const desired = choiceValues(value, values)[0];
      if (!desired) return false;
      let options = visibleDropdownOptions(collectRoots(document));
      if (!options.length) {
        dispatchMouseClick(element);
        await wait(200);
        options = visibleDropdownOptions(collectRoots(document));
      }
      const match = bestMatchingOption(options, desired);
      if (!match) {
        pressEscape(element);
        return false;
      }
      dispatchMouseClick(match.element);
      await wait(50);
      return true;
    }
    if (element.tagName === "SELECT") {
      const selected = selectNativeOption(element, value, values);
      if (!selected) return false;
    } else if (element.isContentEditable || element.getAttribute("role") === "textbox") {
      element.focus?.({ preventScroll: true });
      element.textContent = String(value);
      element.dispatchEvent(new InputEvent("input", {
        bubbles: true, composed: true, inputType: "insertText", data: String(value),
      }));
      element.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
      element.dispatchEvent(new FocusEvent("blur", { bubbles: true, composed: true }));
    } else {
      setNativeValue(element, String(value));
    }
    element.scrollIntoView?.({ block: "center", inline: "nearest" });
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
    const manualSelectionIds = [];
    const fieldDefs = new Map((context.fields || []).map((field) => [field.id, field]));

    for (const action of actions || []) {
      const element = lookupElement(action.field_id);
      if (!element) continue;
      const fieldDef = fieldDefs.get(action.field_id);

      if (action.action_type === "manual_upload") {
        highlightManualUpload(element, `Manual upload required: ${action.reason}`);
        manualUploadIds.push(action.field_id);
        await wait(actionPacingMs);
        continue;
      }
      if (action.action_type === "needs_user_input") {
        highlightForReview(element, action);
        needsUserInputIds.push(action.field_id);
        await wait(actionPacingMs);
        continue;
      }
      if (action.action_type === "file") {
        if (attachResumeFile(element, action.resumeFile)) fieldIds.push(action.field_id);
        await wait(actionPacingMs);
        continue;
      }

      const role = (element.getAttribute("role") || "").toLowerCase();
      const tag = element.tagName.toLowerCase();
      const hasCheckboxOptions = Boolean(element.querySelector?.(
        "[role='checkbox'], input[type='checkbox']"
      ));
      let fieldType = fieldDef?.type;
      if (!fieldType) {
        fieldType = role === "radiogroup" ? "radio" :
          ["group", "list", "listitem"].includes(role) ||
            (element.matches("fieldset") && hasCheckboxOptions) ? "checkbox_group" :
            role === "listbox" || role === "combobox" ? "select" :
            role === "radio" || role === "checkbox" ? role :
              tag === "select" ? "select" :
              element.isContentEditable || role === "textbox" ? "contenteditable" :
                element.type || tag;
      }
      if (fieldDef?.already_filled) continue;

      const hasActionValue = (action.value !== null && action.value !== undefined &&
        action.value !== "" && !(Array.isArray(action.value) && !action.value.length)) ||
        (Array.isArray(action.values) && action.values.length > 0);
      if (!hasActionValue) continue;

      const multipleChoice = ["checkbox", "radio"].includes(fieldType) ||
        fieldType === "checkbox_group";
      if (fieldType === "checkbox" && !Array.isArray(action.values) &&
          !Array.isArray(action.value) && element.type === "checkbox" && element.checked) {
        continue;
      }
      if (fieldType === "radio" && getRadioPeers(element).some(isFilled)) continue;
      if (role === "radio" && element.getAttribute("aria-checked") === "true") continue;
      if (role === "checkbox" && element.getAttribute("aria-checked") === "true") continue;
      if (!multipleChoice && !isComboboxElement(element) && fieldType !== "date" &&
          element.tagName === "SELECT" && !element.multiple &&
          element.selectedIndex >= 0 && element.options[element.selectedIndex].value !== "") continue;
      if (!multipleChoice && fieldType !== "date" && !isComboboxElement(element) &&
          (element.isContentEditable || role === "textbox") &&
          String(element.textContent || "").trim()) continue;
      if (!multipleChoice && fieldType !== "date" && !isComboboxElement(element) &&
          element.tagName !== "SELECT" && !element.isContentEditable && role !== "textbox" &&
          String(element.value || "").trim()) continue;

      const applied = await applyValue(element, { type: fieldType }, action.value, action.values);
      if (applied) {
        fieldIds.push(action.field_id);
        if (action.needs_review) highlightForReview(element, action);
        const field = fieldDef || context.fields?.find((item) => item.id === action.field_id);
        if (element.tagName === "TEXTAREA" &&
            String(action.source || "").toLowerCase().includes("gemini") && field) {
          addRegenerateButton(element, action, field, context);
        }
      } else if (fieldType === "select" || isComboboxElement(element) ||
          element.getAttribute("role") === "listbox") {
        const reason = `Could not automatically match "${action.value}". Please select it manually.`;
        highlightForReview(element, {
          ...action,
          action_type: "needs_user_input",
          highlight: "amber",
          reason,
        });
        manualSelectionIds.push(action.field_id);
      }
      await wait(actionPacingMs);
    }
    return {
      filled: fieldIds.length,
      fieldIds,
      manualUploadIds,
      needsUserInputIds,
      manualSelectionIds,
    };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === "EXTRACT_FORM") {
      extractFields().then((fields) => {
        const metadata = extractApplicationMetadata();
        sendResponse({
          fields,
          jobDescription: extractJobDescription(),
          pageTitle: document.title,
          frameUrl: location.href,
          isTopFrame: window.top === window,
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
