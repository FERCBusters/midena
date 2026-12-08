// The diagram page's AI dialog: a chat that asks the configured provider,
// through the API, for flowchart or sequence source and puts the answer in
// the editor. The API decides who may use it and checks what comes back as
// it checks typed source.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_AI.create(page) returns the functions the page and the
// other modules call.
(() => {
  function create(page) {
    const { $, api, id, refuseWhileLockedOut, replaceEditorContent, toast } =
      page;

    let aiStatus = null;
    let activeAiType = null;

    const aiChatByType = {
      sequence: { messages: [], lastCode: "" },
      flowchart: { messages: [], lastCode: "" },
    };

    function aiState(type = activeAiType) {
      return aiChatByType[type] || null;
    }

    function aiTypeLabel(type = activeAiType) {
      return type === "flowchart" ? "flowchart" : "web sequence diagram";
    }

    function currentSourceForType(type) {
      return page.sourceText(type);
    }

    async function applyAiCodeToEditor(type, code) {
      const source = String(code || "").trim();
      if (!source || (type !== "flowchart" && type !== "sequence")) return;
      if (refuseWhileLockedOut()) return;
      await replaceEditorContent({
        type,
        source,
        what: "Using the AI code",
        name: "the AI code",
        done: "AI code inserted into the editor. Save a new version to persist it.",
        from: $("#aiModal"),
        reopen: true,
      });
    }

    // One turn of the chat: the person's words, or the code the AI answered.
    function chatMessage(msg) {
      const assistant = msg.role === "assistant";
      const item = document.createElement("div");
      item.className = `ai-chat-message ai-chat-${assistant ? "assistant" : "user"} mb-2`;
      const who = document.createElement("div");
      who.className = "small fw-semibold text-body-secondary mb-1";
      who.textContent = assistant ? "AI code" : "You";
      const body = document.createElement(assistant ? "pre" : "div");
      if (assistant) {
        body.className = "ai-code-block mb-0";
        const code = document.createElement("code");
        code.textContent = msg.content;
        body.append(code);
      } else body.textContent = msg.content;
      item.append(who, body);
      return item;
    }

    function renderAiChat() {
      const log = $("#aiChatMessages");
      if (!log) return;
      const state = aiState();
      const items = state?.messages || [];
      if (!items.length) {
        const hint = document.createElement("div");
        hint.className = "text-body-secondary small p-2";
        hint.textContent = `Describe the ${aiTypeLabel()} you want. Follow up after each response to refine the code.`;
        log.replaceChildren(hint);
      } else {
        log.replaceChildren(...items.map(chatMessage));
        log.scrollTop = log.scrollHeight;
      }
      $("#useAiCodeBtn").disabled = !state?.lastCode;
    }

    async function loadAiStatus() {
      if (aiStatus) return aiStatus;
      try {
        aiStatus = await api("/api/v1/diagram-ai/status");
      } catch (err) {
        aiStatus = { enabled: false, error: err.message || String(err) };
      }
      return aiStatus;
    }

    async function openAiDialog(type) {
      if (!["sequence", "flowchart"].includes(type)) {
        toast(
          "AI generation is available for web sequence diagrams and flowcharts.",
          "warning",
        );
        return;
      }
      activeAiType = type;
      $("#aiModalTitle").textContent = `Ask AI for ${aiTypeLabel(type)} code`;
      $("#aiModalHelp").textContent =
        `Describe the ${aiTypeLabel(type)} in plain language. MIDENA sends your prompt and current source to the configured OpenAI-compatible provider, then inserts the returned code into the editor for preview. Save a new version when you are happy with it.`;
      $("#aiPrompt").value = "";
      $("#aiPrompt").placeholder =
        type === "flowchart"
          ? "Example: Create an onboarding flow with account creation, email verification, payment setup, and an exception path."
          : "Example: Show a user, MIDENA, API, and database sequence for creating and previewing a diagram.";
      const status = await loadAiStatus();
      const warning = $("#aiConfigWarning");
      const canUse = Boolean(status?.allowed);
      warning.classList.toggle("d-none", canUse);
      warning.textContent = canUse
        ? ""
        : window.MIDENA.aiUnavailableMessage(status);
      $("#sendAiPromptBtn").disabled = !canUse;
      renderAiChat();
      bootstrap.Modal.getOrCreateInstance($("#aiModal")).show();
      window.setTimeout(() => $("#aiPrompt")?.focus(), 180);
    }

    async function sendAiPrompt() {
      const type = activeAiType;
      const state = aiState(type);
      if (!state) return;
      const promptText = String($("#aiPrompt")?.value || "").trim();
      if (!promptText) {
        toast("Describe what you want the diagram to show.", "warning");
        return;
      }
      state.messages.push({ role: "user", content: promptText });
      $("#aiPrompt").value = "";
      renderAiChat();
      const sendBtn = $("#sendAiPromptBtn");
      const useBtn = $("#useAiCodeBtn");
      sendBtn.disabled = true;
      useBtn.disabled = true;
      const sendLabel = [...sendBtn.childNodes];
      const spinner = document.createElement("span");
      spinner.className = "spinner-border spinner-border-sm me-1";
      spinner.setAttribute("aria-hidden", "true");
      sendBtn.replaceChildren(spinner, "Asking…");
      try {
        const data = await api(
          `/api/v1/diagrams/${encodeURIComponent(id)}/ai/generate`,
          {
            method: "POST",
            body: {
              diagram_type: type,
              messages: state.messages,
              current_source: currentSourceForType(type),
            },
          },
        );
        const code = String(data?.code || "").trim();
        if (!code)
          throw new Error("The AI provider returned empty diagram code.");
        state.lastCode = code;
        state.messages.push({ role: "assistant", content: code });
        renderAiChat();
        // The editor's notice says what happened, with Undo.
        await applyAiCodeToEditor(type, code);
      } catch (err) {
        // Keep the user's prompt in the chat so they can adjust and retry.
        toast(err.message || String(err), "error");
      } finally {
        const status = await loadAiStatus();
        sendBtn.disabled = !status?.allowed;
        sendBtn.replaceChildren(...sendLabel);
        $("#useAiCodeBtn").disabled = !state.lastCode;
      }
    }

    function clearAiChat() {
      const state = aiState();
      if (!state) return;
      state.messages = [];
      state.lastCode = "";
      renderAiChat();
      $("#aiPrompt")?.focus();
    }

    async function useLatestAiCode() {
      const state = aiState();
      if (!state?.lastCode || !activeAiType) return;
      await applyAiCodeToEditor(activeAiType, state.lastCode);
    }

    // The AI dialog, offered only to accounts that may use it.
    function bindAi() {
      $("#askAiSequenceBtn")?.addEventListener("click", () =>
        openAiDialog("sequence"),
      );
      $("#askAiFlowchartBtn")?.addEventListener("click", () =>
        openAiDialog("flowchart"),
      );
      // AI is offered only to accounts that may use it; the API checks again.
      loadAiStatus().then((status) => {
        ["#askAiSequenceBtn", "#askAiFlowchartBtn"].forEach((selector) =>
          $(selector)?.classList.toggle("d-none", !status?.allowed),
        );
      });
      $("#sendAiPromptBtn")?.addEventListener("click", () => sendAiPrompt());
      $("#aiPromptForm")?.addEventListener("submit", (ev) => {
        ev.preventDefault();
        sendAiPrompt();
      });
      $("#aiPrompt")?.addEventListener("keydown", (ev) => {
        if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
          ev.preventDefault();
          sendAiPrompt();
        }
      });
      $("#clearAiChatBtn")?.addEventListener("click", clearAiChat);
      $("#useAiCodeBtn")?.addEventListener("click", () =>
        useLatestAiCode().catch((err) => toast(err.message, "error")),
      );
    }

    return Object.freeze({ bindAi });
  }

  window.MIDENA_DIAGRAM_AI = Object.freeze({ create });
})();
