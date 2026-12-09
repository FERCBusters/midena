// The diagram page's controller: it opens a diagram in the editor for its
// type (BPMN, flowchart, sequence or canvas), keeps the editor's session
// (personal drafts, the edit lock, replacing the editor's content with Undo,
// imports and clones), and makes the page's modules.
//
// The page is classic scripts that diagram.html loads in order: the shared
// rendering (rendered-diagram-interactions.js, diagram-viewport.js,
// pages/mermaid-source.js, diagram-render.js), the editors' models
// (flowchart-source, diagram-drafts, diagram-lock, canvas-model,
// canvas-editor, source-editor), then one script per area of the page,
// each defining a factory and nothing else:
//
//   pages/diagram-bpmn.js             MIDENA_DIAGRAM_BPMN
//   pages/diagram-source.js           MIDENA_DIAGRAM_SOURCE
//   pages/diagram-flowchart-edit.js   MIDENA_DIAGRAM_FLOWCHART_EDIT
//   pages/diagram-export.js           MIDENA_DIAGRAM_EXPORT
//   pages/diagram-sidebar.js          MIDENA_DIAGRAM_SIDEBAR
//   pages/diagram-versions.js         MIDENA_DIAGRAM_VERSIONS
//   pages/diagram-ai.js               MIDENA_DIAGRAM_AI
//
// and this script last. Each window.MIDENA_DIAGRAM_* is a frozen
// { create(page) }. This script builds `page`, the page's context, once:
// the page's state as properties read and written through it (diagram,
// diagramType, modeler, the selection, links, comments, the theme and the
// editor's session), the helpers the modules share, and, as each module is
// made, that module's functions. `page` is then frozen. A module takes the
// helpers it needs from `page` when it is made and reads state and other
// modules' functions through `page` when it runs: scripts share nothing but
// their frozen window.MIDENA_* namespaces and `page`, and every name a
// module uses is the browser's, its own or taken from `page`.
(async () => {
  const {
    api,
    requireAuth,
    toast,
    escapeHtml,
    formatDate,
    downloadText,
    safeHref,
    fillFolderSelect,
    parseTimestamp,
    isAdmin,
    featureOn,
  } = window.MIDENA;

  const FLOWCHART = window.MIDENA_FLOWCHART;

  // The canvas editor (pages/canvas-editor.js) and its stored form
  // (pages/canvas-model.js); maxGraph itself loads when a canvas opens.
  const CANVAS = window.MIDENA_CANVAS;
  const CANVAS_MODEL = window.MIDENA_CANVAS_MODEL;
  const MERMAID_SOURCE = window.MIDENA_MERMAID_SOURCE;

  // How every view draws a diagram (diagram-render.js) and turns markup
  // into nodes (rendered-diagram-interactions.js).
  const RENDER = window.MIDENA_DIAGRAM_RENDER;

  const {
    loadScriptOnce,
    parseSvgLength,
    svgDimensions,
    ensureWhiteSvgBackground,
  } = RENDER;

  const { readSvgMarkup } = window.MIDENA_RENDERED;
  const me = await requireAuth();
  const id = new URLSearchParams(window.location.search).get("id");

  if (!id) {
    window.location.href = "/index.html";
    return;
  }

  let diagram = null;
  let diagramType = "bpmn";
  let modeler = null;
  let selectedElement = null;
  let selectedElementId = null;
  let links = [];
  let comments = [];
  let metadataLinks = [];
  let lastSequenceSvg = "";
  let lastFlowchartSvg = "";
  let renderedDiagramTargets = new Map();
  let editorCollapsed = false;
  const prefs = me.preferences || {};
  const DRAFTS = window.MIDENA_DRAFTS;

  // The saved version's source as the editor last loaded it, and the
  // version the editor's content descends from.
  let savedSource = "";
  let baseVersion = null;
  let draftAutosave = null;
  let pendingDraft = null;
  let loadingEditor = false;

  // The diagram's edit lock (pages/diagram-lock.js), and whether someone
  // else holds it, which makes the editor read-only here.
  const EDIT_LOCK = window.MIDENA_EDIT_LOCK;
  let editLock = null;
  let lockedOut = false;

  // How long a modal takes to close before another opens in its place.
  const MODAL_SETTLE_MS = 400;

  // Bootstrap's md breakpoint: narrower screens get the reading layout.
  const COMPACT_QUERY = "(max-width: 767.98px)";

  // Who may add templates; the API decides, this only chooses what is offered.
  const canManageTemplates =
    isAdmin() || new Set(me?.permissions || []).has("template.manage");

  // The administrator's diagram theme, from the diagram's details.
  let theme = RENDER.diagramTheme(null);
  const $ = (selector) => document.querySelector(selector);

  // An element with a class and text: how the page's modules build what
  // they show, so stored text is never read as markup.
  function makeElement(tag, className = "", text = "") {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  }

  // A button's Bootstrap icon and label, as nodes.
  function iconLabel(button, icon, label) {
    const glyph = document.createElement("i");
    glyph.className = `bi ${icon} me-1`;
    glyph.setAttribute("aria-hidden", "true");
    button.replaceChildren(glyph, label);
  }

  async function ensureCanvasLibrary() {
    if (!window.MaxGraph)
      await loadScriptOnce("/vendor/maxgraph/maxgraph.min.js");
    if (!window.MaxGraph)
      throw new Error("Canvas editor library is unavailable");
  }

  function isSequence() {
    return diagramType === "sequence";
  }

  function isFlowchart() {
    return diagramType === "flowchart";
  }

  function isCanvas() {
    return diagramType === "canvas";
  }

  function isBpmn() {
    return diagramType === "bpmn";
  }

  // Each type as the page names it.
  const TYPE_NAMES = {
    bpmn: "BPMN diagram",
    sequence: "Web sequence diagram",
    flowchart: "Flowchart",
    canvas: "Canvas",
  };

  function knownType(type) {
    return Object.hasOwn(TYPE_NAMES, type) ? type : "bpmn";
  }

  // A canvas is drawn on only by those who may change the diagram, not
  // while the editor is collapsed, and not while someone else edits it.
  function canvasReadOnly() {
    return !diagram?.can_write || editorCollapsed || lockedOut;
  }

  function filename(ext) {
    const base =
      (diagram?.name || "diagram")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "diagram";
    return `${base}.${ext}`;
  }

  function sourceExtension() {
    if (isSequence()) return "wsd";
    if (isFlowchart()) return "mmd";
    if (isCanvas()) return "drawio";
    return "bpmn";
  }

  // Parsed as XML and filtered, never assigned as HTML; keeps the zoom.
  const placeSvg = window.MIDENA_VIEWPORT.place;

  function applyDiagramThemeToSvgMarkup(svgMarkup, type = diagramType) {
    return (
      readSvgMarkup(svgMarkup, (svg) => {
        theme.applyToSvg(svg, type);
        return serialiseSvg(svg);
      }) ?? String(svgMarkup || "")
    );
  }

  function setEditorMode(type) {
    diagramType = knownType(type);
    $("#bpmnToolbar")?.classList.toggle("d-none", !isBpmn());
    $("#canvas")?.classList.toggle("d-none", !isBpmn());
    $("#sequencePane")?.classList.toggle("d-none", !isSequence());
    $("#flowchartPane")?.classList.toggle("d-none", !isFlowchart());
    $("#canvasPane")?.classList.toggle("d-none", !isCanvas());
    if (!isCanvas()) CANVAS.close();
    if (!isFlowchart()) resetFlowchartEdit();
    // Links attach to BPMN elements and rendered items; a canvas's comments
    // belong to the whole diagram.
    $("#entityLinkCard")?.classList.toggle("d-none", isCanvas());
    $("#entityLinkCardTitle").textContent = isFlowchart()
      ? "Flowchart item links"
      : isSequence()
        ? "Sequence item links"
        : "BPMN element links";
    $("#commentHelp").textContent = isCanvas()
      ? "Comments on a canvas belong to the whole diagram."
      : isFlowchart()
        ? "Click a flowchart box in the preview to attach comments to that item."
        : isSequence()
          ? "Click a participant or message label in the preview to attach comments to that item."
          : "Comments can be attached to the selected BPMN element.";
    $(".diagram-card")?.classList.toggle("sequence-diagram-card", isSequence());
    $(".diagram-card")?.classList.toggle(
      "flowchart-diagram-card",
      isFlowchart(),
    );
    if (!isSequence() && !isFlowchart())
      $("#selectionInfo").textContent = "Select an element to link it.";
    theme.applyCss(diagramType);
    refreshSourcePanels();
    refreshEditorPreviewLayout();
  }

  const visibilityLabel = window.MIDENA.visibilityLabel;

  function refreshEditorCollapseButton() {
    const button = $("#toggleEditorBtn");
    if (!button) return;
    if (editorCollapsed) iconLabel(button, "bi-pencil-square", "Expand editor");
    else iconLabel(button, "bi-eye", "Collapse editor");
    button.setAttribute("aria-pressed", editorCollapsed ? "true" : "false");
    button.setAttribute(
      "title",
      editorCollapsed
        ? "Show editing controls again"
        : "Hide editing controls and focus on the diagram preview",
    );
  }

  // The previews size themselves as they are drawn (diagram-viewport.js);
  // BPMN's and the canvas's frames follow the layout.
  function refreshEditorPreviewLayout() {
    window.setTimeout(() => {
      if (!isSequence() && !isFlowchart()) resizeCanvas();
    }, 60);
  }

  function setEditorCollapsed(collapsed) {
    editorCollapsed = Boolean(collapsed);
    const workspace = $("#diagramWorkspace");
    workspace?.classList.toggle("editor-collapsed", editorCollapsed);
    if (editorCollapsed) {
      resetModelerInteraction();
      setSidebarExpanded(false);
    }
    if (isCanvas()) CANVAS.setReadOnly(canvasReadOnly());
    applyFlowchartEditAccess();
    refreshEditorCollapseButton();
    applyAllDecorations();
    refreshEditorPreviewLayout();
  }

  // --- Narrow screens -----------------------------------------------------
  // Below the md breakpoint the page reads first: the drawing takes the
  // width with its zoom and pan, the editing controls are collapsed and a
  // note offers them. Asking for them, or collapsing or expanding the editor
  // from the menu, is the person's choice for this visit.

  const compactMedia = window.matchMedia?.(COMPACT_QUERY) || null;
  let compactEditing = false;
  let collapsedForCompact = false;

  function applyCompactLayout() {
    const compact = Boolean(compactMedia?.matches);
    $("#diagramWorkspace")?.classList.toggle("compact-view", compact);
    const reading = compact && !compactEditing;
    if (reading && !editorCollapsed && diagram) {
      collapsedForCompact = true;
      setEditorCollapsed(true);
    } else if (!compact && collapsedForCompact) {
      collapsedForCompact = false;
      setEditorCollapsed(false);
    }
    const button = $("#compactEditBtn");
    const text = isSequence() || isFlowchart();
    button.textContent = text
      ? "Show the source anyway"
      : "Show the editing tools anyway";
    // Someone who may only read a BPMN or canvas diagram has nothing to show.
    const offered = text || Boolean(diagram?.can_write);
    $("#compactNote").classList.toggle(
      "d-none",
      !(reading && editorCollapsed && diagram && offered),
    );
  }

  function showEditorAnyway() {
    compactEditing = true;
    collapsedForCompact = false;
    setEditorCollapsed(false);
    applyCompactLayout();
    // The note goes; the focus moves to the first of the controls it showed.
    const area = isSequence()
      ? "#sequenceSourcePanel"
      : isFlowchart()
        ? "#flowchartSourcePanel"
        : isBpmn()
          ? "#bpmnToolbar"
          : "#canvasPane";
    $(area)
      ?.querySelector(
        'button:not([disabled]), textarea:not([hidden]), [contenteditable="true"]',
      )
      ?.focus();
  }

  function renderDetails() {
    if (!diagram) return;
    diagramType = knownType(diagram.diagram_type);
    $("#diagramTitle").textContent = diagram.name || "Diagram";
    $("#diagramMeta").textContent =
      `${TYPE_NAMES[diagramType]} · Version ${diagram.current_version_number || 1} · ${visibilityLabel(diagram.visibility)}`;
    $("#diagramHeader").textContent = diagram.header_text || "";
    $("#diagramFooter").textContent = diagram.footer_text || "";
    theme = RENDER.diagramTheme(diagram.diagram_theme);
    theme.applyCss(diagramType);
    // The title, the inspector's details, the Share dialog and the menu.
    detailsShown();
  }

  function publicEmbedUrl() {
    if (diagram?.visibility !== "public" || !diagram?.embed_url) return "";
    return diagram.embed_url.startsWith("http")
      ? diagram.embed_url
      : `${location.origin}${diagram.embed_url}`;
  }

  function publicViewUrl() {
    if (diagram?.visibility !== "public" || !diagram?.public_view_url)
      return "";
    return diagram.public_view_url.startsWith("http")
      ? diagram.public_view_url
      : `${location.origin}${diagram.public_view_url}`;
  }

  const normaliseSequenceSourceForMermaid = MERMAID_SOURCE.sequenceToMermaid;
  const normaliseFlowchartSourceForMermaid = MERMAID_SOURCE.flowchartToMermaid;

  function serialiseSvg(svg) {
    return new XMLSerializer().serializeToString(svg);
  }

  // Put `source` of `type` into the editor, drawing it as the editor does.
  // The saved version (`saved`) shows its stored drawing and keeps the BPMN
  // modeller; anything else (an import, a draft, AI code) is drawn afresh.
  // Failures to draw are shown in the validation panel. An `undoable`
  // replacement of flowchart or sequence source is one step of the source
  // editor's history.
  async function loadSourceIntoEditor(
    type,
    source,
    { saved = false, undoable = false } = {},
  ) {
    if (type === "canvas") {
      destroyModeler();
      setEditorMode("canvas");
      await ensureCanvasLibrary();
      CANVAS.open(source, {
        readOnly: canvasReadOnly(),
        onChange: markEditorChanged,
        fit: !saved,
      });
    } else if (type === "sequence") {
      destroyModeler();
      setEditorMode("sequence");
      setSourceText(source, { type, undoable });
      try {
        await renderSequence({ preferCached: saved, showErrors: true });
      } catch (_) {
        /* shown in the validation panel */
      }
    } else if (type === "flowchart") {
      destroyModeler();
      setEditorMode("flowchart");
      setSourceText(source, { type, undoable });
      resetFlowchartEdit();
      try {
        await renderFlowchart({ preferCached: saved, showErrors: true });
      } catch (_) {
        /* shown in the validation panel */
      }
    } else {
      setEditorMode("bpmn");
      if (!saved) destroyModeler();
      await ensureModeler(source);
    }
    applyLockAccess();
  }

  function savedVersionSource() {
    if (diagram.diagram_type === "sequence")
      return (
        diagram.sequence_text || diagram.source_text || diagram.bpmn_xml || ""
      );
    if (diagram.diagram_type === "flowchart")
      return (
        diagram.flowchart_text || diagram.source_text || diagram.bpmn_xml || ""
      );
    if (diagram.diagram_type === "canvas") return diagram.source_text || "";
    return diagram.bpmn_xml || "";
  }

  async function loadDiagram() {
    diagram = await api(`/api/v1/diagrams/${encodeURIComponent(id)}`);
    renderDetails();
    savedSource = savedVersionSource();
    baseVersion = diagram.current_version_number || 1;
    // Loading the saved version is not an edit.
    loadingEditor = true;
    try {
      await loadSourceIntoEditor(diagram.diagram_type || "bpmn", savedSource, {
        saved: true,
      });
    } finally {
      loadingEditor = false;
    }
    // The editor writes the canvas in its own spelling; what it writes for
    // the saved version is what a draft is compared with.
    if (isCanvas()) savedSource = await editorSource();
    links = diagram.entity_links || [];
    metadataLinks = diagram.metadata_links || [];
    renderSelection();
    renderMetadataLinks();
    applyAllDecorations();
    startDrafts();
    startEditLock();
    applyCompactLayout();
  }

  // The diagram's details again (a lock taken or released, properties
  // saved), leaving the editor and what it holds as they are.
  function showDetails(next) {
    const editorType = diagramType;
    diagram = next;
    renderDetails();
    diagramType = editorType;
  }

  async function refreshDetails() {
    showDetails(await api(`/api/v1/diagrams/${encodeURIComponent(id)}`));
  }

  // --- Personal drafts (pages/diagram-drafts.js) ---------------------------
  // Work is autosaved as the account's own draft, never as a version; a
  // version is saved only when the person asks.

  async function editorSource() {
    if (isSequence() || isFlowchart()) return sourceText(diagramType);
    if (isCanvas()) return CANVAS.source();
    if (!modeler) return "";
    const { xml } = await modeler.saveXML({ format: true });
    return xml;
  }

  function draftUrl() {
    return `/api/v1/diagrams/${encodeURIComponent(id)}/draft`;
  }

  function showDraftState(state) {
    const indicator = $("#draftState");
    if (!indicator) return;
    indicator.textContent = DRAFTS.indicatorText(state);
    indicator.classList.toggle("text-danger", state.name === "failed");
    indicator.classList.toggle("text-body-secondary", state.name !== "failed");
  }

  // Keep the editor's content as the draft, or remove the draft when the
  // editor holds the saved version again.
  async function writeDraft() {
    const source = await editorSource();
    if (!DRAFTS.differs(source, savedSource)) {
      await api(draftUrl(), { method: "DELETE" });
      return null;
    }
    // The API refuses a draft while someone else holds the lock; the page
    // does not ask.
    if (lockedOut) throw new Error("Someone else is editing this diagram");
    const kept = await api(draftUrl(), {
      method: "PUT",
      body: {
        diagram_type: diagramType,
        source_text: source,
        base_version_number: baseVersion || 1,
      },
    }).catch((err) => {
      if (err.status === 423) editLock?.blocked();
      throw err;
    });
    return parseTimestamp(kept?.updated_at) || new Date();
  }

  // The one signal of an edit: it takes the edit lock and keeps a draft.
  // While someone else holds the lock nothing is kept or sent.
  function markEditorChanged() {
    if (loadingEditor || lockedOut) return;
    editLock?.touch();
    draftAutosave?.changed();
  }

  // Drafts are kept only for accounts that may change the diagram; the API
  // refuses anyone else.
  function startDrafts() {
    if (draftAutosave || !diagram?.can_write) return;
    draftAutosave = DRAFTS.createAutosave({
      write: writeDraft,
      onState: showDraftState,
      version: diagram.current_version_number,
    });
    offerDraft().catch((err) =>
      toast(`Could not check for a draft: ${err.message || err}`, "warning"),
    );
  }

  function hideDraftBanner() {
    $("#draftBanner")?.classList.add("d-none");
    pendingDraft = null;
  }

  // A draft kept from an earlier visit is offered when it holds anything
  // the current version lacks; one that holds nothing more is removed.
  async function offerDraft() {
    const response = await api(draftUrl(), {
      allowErrorStatuses: [404],
      responseType: "raw",
    });
    if (response.status === 404) return;
    const draft = await response.json();
    if (!DRAFTS.differs(draft.source_text, savedSource)) {
      await api(draftUrl(), { method: "DELETE" });
      return;
    }
    pendingDraft = draft;
    $("#draftBannerText").textContent = DRAFTS.bannerText(
      draft,
      draft.current_version_number || diagram.current_version_number,
      (value) => formatDate(value),
    );
    $("#draftBanner").classList.remove("d-none");
  }

  async function restoreDraft() {
    const draft = pendingDraft;
    if (!draft) return;
    loadingEditor = true;
    try {
      await loadSourceIntoEditor(draft.diagram_type, draft.source_text);
    } finally {
      loadingEditor = false;
    }
    baseVersion = draft.base_version_number;
    draftAutosave?.restored(parseTimestamp(draft.updated_at));
    hideDraftBanner();
    toast("Draft restored. Save a new version when it is ready.", "success");
  }

  async function discardDraft() {
    await api(draftUrl(), { method: "DELETE" });
    hideDraftBanner();
    toast("Draft discarded.", "success");
  }

  // --- Replacing the editor's content --------------------------------------
  // An import, an earlier version or AI code takes the editor's place only
  // after the person agrees to lose unsaved work, and an Undo puts the work
  // back.

  // Whether the editor holds work not yet saved as a version.
  function editorDirty() {
    return (
      Boolean(draftAutosave) &&
      !["clean", "version"].includes(draftAutosave.state().name)
    );
  }

  // Hides an open modal and resolves once it has gone, so another can open.
  function closeModal(modalEl) {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      modalEl.addEventListener("hidden.bs.modal", finish, { once: true });
      bootstrap.Modal.getOrCreateInstance(modalEl).hide();
      window.setTimeout(finish, MODAL_SETTLE_MS);
    });
  }

  let answerReplace = null;

  // Asks, in a dialog, whether `what` may replace unsaved work. Closing the
  // dialog any way but Replace keeps the work.
  function confirmReplace(what, { undoable = true } = {}) {
    const modalEl = $("#replaceModal");
    $("#replaceModalText").textContent =
      `${what} replaces the changes you have not saved as a version.${undoable ? " You can undo it from the notice that follows." : ""}`;
    return new Promise((resolve) => {
      answerReplace = resolve;
      modalEl.addEventListener("hidden.bs.modal", () => settleReplace(false), {
        once: true,
      });
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
    });
  }

  function settleReplace(answer) {
    const resolve = answerReplace;
    answerReplace = null;
    if (!resolve) return;
    bootstrap.Modal.getOrCreateInstance($("#replaceModal")).hide();
    resolve(answer);
  }

  // Puts `source` of `type` in the editor in place of its content, asking
  // first when that holds unsaved work, and offers to undo it. `what` names
  // the replacing in the question ("Importing") and `name` in the undo's
  // ("the import"). `from` is a
  // modal the request came from: it closes while the question is asked and
  // opens again if the person keeps their work (or always, with `reopen`).
  async function replaceEditorContent({
    type,
    source,
    what,
    name,
    done,
    from = null,
    reopen = false,
  }) {
    if (editorDirty()) {
      if (from) await closeModal(from);
      const agreed = await confirmReplace(what);
      if (!agreed) {
        if (from) bootstrap.Modal.getOrCreateInstance(from).show();
        return false;
      }
      if (from && reopen) bootstrap.Modal.getOrCreateInstance(from).show();
    }
    const previous = { type: diagramType, source: await editorSource() };
    await loadSourceIntoEditor(type, source, { undoable: true });
    const placed = await editorSource();
    markEditorChanged();
    // One Undo at a time: an earlier replacement's goes.
    document
      .querySelectorAll("#toastContainer [data-toast-action]")
      .forEach((button) => button.closest(".toast")?.remove());
    toast(done, "info", {
      delay: 12000,
      action: {
        label: "Undo",
        onClick: () =>
          undoReplace(previous, placed, name).catch((err) =>
            toast(err.message, "error"),
          ),
      },
    });
    return true;
  }

  // Puts back what a replacement took the place of, asking first when the
  // editor has changed since.
  async function undoReplace(previous, placed, name) {
    if (refuseWhileLockedOut()) return;
    if (
      DRAFTS.differs(await editorSource(), placed) &&
      !(await confirmReplace(`Undoing ${name}`, { undoable: false }))
    )
      return;
    await loadSourceIntoEditor(previous.type, previous.source, {
      undoable: true,
    });
    markEditorChanged();
    toast("The editor's earlier content is back.", "success");
  }

  // --- The edit lock (pages/diagram-lock.js) -------------------------------
  // The first change takes the diagram's lock and editing renews it; while
  // someone else holds it the editor is read-only here. The API refuses
  // their saves and drafts whatever this page shows.

  function lockUrl() {
    return `/api/v1/diagrams/${encodeURIComponent(id)}/lock`;
  }

  async function acquireLock(ttl) {
    const kept = await api(lockUrl(), {
      method: "POST",
      body: { ttl_seconds: ttl },
    });
    return parseTimestamp(kept?.expires_at);
  }

  async function releaseLock({ keepalive = false } = {}) {
    await api(lockUrl(), { method: "DELETE", keepalive });
  }

  // Locks are taken only by accounts that may change the diagram; the API
  // refuses anyone else.
  function startEditLock() {
    if (editLock || !diagram?.can_write) return;
    editLock = EDIT_LOCK.createEditLock({
      acquire: acquireLock,
      release: releaseLock,
      onState: showLockState,
      dirty: editorDirty,
      visible: () => document.visibilityState !== "hidden",
    });
    if (diagram.lock_held_by_me)
      editLock.adopt(parseTimestamp(diagram.lock_expires_at));
    else if (diagram.locked) editLock.blocked();
  }

  function showLockState(state) {
    const holding = state.name === "held";
    $("#lockState").textContent = holding
      ? "You are editing"
      : state.name === "failed"
        ? "Edit lock not renewed"
        : "";
    $("#lockState").classList.toggle("text-danger", state.name === "failed");
    $("#releaseLockBtn").classList.toggle("d-none", !holding);
    const out = state.name === "others";
    if (out === lockedOut) return;
    lockedOut = out;
    applyLockAccess();
    if (lockedOut) showPresence().catch((err) => toast(err.message, "warning"));
    else $("#lockBanner").classList.add("d-none");
  }

  // Who holds the lock, and until when, from the diagram's details.
  function renderPresence() {
    const who = diagram?.locked_by || "Someone else";
    const until = DRAFTS.clock(parseTimestamp(diagram?.lock_expires_at));
    $("#lockBannerText").textContent =
      `${who} is editing${until ? ` (until ${until})` : ""}. The editor is read only here until they finish.`;
    $("#clearLockBtn").classList.toggle("d-none", !isAdmin());
    $("#lockBanner").classList.remove("d-none");
  }

  async function showPresence() {
    renderPresence();
    await refreshDetails();
    if (lockedOut) renderPresence();
  }

  async function checkLockAgain() {
    await refreshDetails();
    if (diagram.locked && !diagram.lock_held_by_me) {
      renderPresence();
      toast(`${diagram.locked_by || "Someone else"} is still editing.`, "info");
      return;
    }
    editLock?.unblocked();
    toast("No one else is editing now.", "success");
  }

  // Administrators end another account's lock.
  async function clearOthersLock() {
    await api(lockUrl(), { method: "DELETE" });
    toast("Lock cleared.", "success");
    await checkLockAgain();
  }

  async function releaseOwnLock() {
    await editLock?.release();
    toast("Lock released. Someone else can edit now.", "success");
  }

  // Says so, and refuses, when an edit is asked for while someone else
  // holds the lock.
  function refuseWhileLockedOut() {
    if (!lockedOut) return false;
    toast(
      `${diagram?.locked_by || "Someone else"} is editing this diagram. Check again when they finish.`,
      "warning",
    );
    return true;
  }

  // The editor's controls follow the lock: read-only while someone else
  // holds it.
  function applyLockAccess() {
    setSourceReadOnly(lockedOut);
    for (const selector of [
      "#saveBtn",
      "#importBtn",
      "#askAiSequenceBtn",
      "#askAiFlowchartBtn",
      "#restoreDraftBtn",
    ]) {
      const button = $(selector);
      if (button) button.disabled = lockedOut;
    }
    $("#bpmnToolbar")?.classList.toggle("d-none", lockedOut || !isBpmn());
    document
      .querySelectorAll("#canvas .djs-palette, #canvas .djs-context-pad")
      .forEach((element) => {
        element.style.display = lockedOut ? "none" : "";
      });
    if (isCanvas()) CANVAS.setReadOnly(canvasReadOnly());
    applyFlowchartEditAccess();
    // The text alternative in the inspector follows the source it is read
    // from, and the lock.
    page.renderAccessibility();
  }

  async function cloneDiagram() {
    if (
      !window.confirm(
        `Clone ${diagram?.name || "this diagram"} into a new editable diagram?`,
      )
    )
      return;
    const cloned = await api(
      `/api/v1/diagrams/${encodeURIComponent(id)}/clone`,
      {
        method: "POST",
      },
    );
    toast("Diagram cloned.", "success");
    window.location.href = `/diagram.html?id=${encodeURIComponent(cloned.uuid)}`;
  }

  function importLooksLikeBpmn(source) {
    return (
      /<\s*(?:bpmn:)?definitions\b/i.test(source) || /xmlns:bpmn=/i.test(source)
    );
  }

  // The import dialog's draw.io file: its pages, offered when there are
  // several.
  function showImportPages(text) {
    let pages = [];
    if (CANVAS_MODEL.looksLikeDrawio(text)) {
      try {
        pages = CANVAS_MODEL.readPages(text);
      } catch (_) {
        pages = [];
      }
    }
    $("#importPage").replaceChildren(
      ...pages.map((entry, index) => new Option(entry.name, String(index))),
    );
    $("#importPage").classList.toggle("d-none", pages.length < 2);
    $("#importPageLabel").classList.toggle("d-none", pages.length < 2);
  }

  function showCanvasImportReport(text) {
    $("#canvasImportReportText").textContent = text;
    $("#canvasImportReport").classList.toggle("d-none", !text);
  }

  // A draw.io page into the canvas editor, in the stored form, saying what
  // was left out.
  async function importDrawio(source) {
    const pages = CANVAS_MODEL.readPages(source);
    const drawioPage = pages[Number($("#importPage").value) || 0] || pages[0];
    const { xml, report } = CANVAS_MODEL.normaliseModel(
      await drawioPage.load(),
    );
    const replaced = await replaceEditorContent({
      type: "canvas",
      source: xml,
      what: "Importing",
      name: "the import",
      done: `Imported “${drawioPage.name}” from draw.io.`,
      from: $("#importModal"),
    });
    if (!replaced) return;
    const left = CANVAS_MODEL.reportText(report);
    showCanvasImportReport(
      `Imported “${drawioPage.name}” from draw.io.${left ? ` ${left}` : ""} Save a new version to keep it.`,
    );
    bootstrap.Modal.getOrCreateInstance($("#importModal")).hide();
  }

  async function applyImport() {
    const source = $("#importSource").value.trim();
    if (!source) {
      toast(
        "Paste BPMN XML, sequence diagram code, flowchart code or a draw.io diagram first.",
        "warning",
      );
      return;
    }
    if (refuseWhileLockedOut()) return;
    if (CANVAS_MODEL.looksLikeDrawio(source)) {
      await importDrawio(source);
      return;
    }
    const type = importLooksLikeBpmn(source)
      ? "bpmn"
      : /^[ \t]*(?:flowchart|graph)\b/im.test(source)
        ? "flowchart"
        : "sequence";
    const label = {
      bpmn: "BPMN XML imported into the editor",
      flowchart: "Flowchart source imported",
      sequence: "Sequence diagram source imported",
    }[type];
    const replaced = await replaceEditorContent({
      type,
      source,
      what: "Importing",
      name: "the import",
      done: `${label}. Save a new version to persist it.`,
      from: $("#importModal"),
    });
    if (replaced) bootstrap.Modal.getOrCreateInstance($("#importModal")).hide();
  }

  // --- The page's modules --------------------------------------------------
  // Each module (pages/diagram-*.js, loaded before this script) is a
  // factory on window.MIDENA_DIAGRAM_*, made here with `page`, the page's
  // context: its state, which every module reads and writes through `page`
  // (diagram, diagramType, modeler, the selection, links, comments and the
  // editor's session), and the helpers it shares. A module's functions join
  // `page` as it is made, so modules call one another through it, and
  // `page` is frozen once all are made: nothing is added to it later.
  const page = {};
  const accessor = (get, set) => ({ get, set, enumerable: true });
  Object.defineProperties(page, {
    baseVersion: accessor(
      () => baseVersion,
      (value) => (baseVersion = value),
    ),
    comments: accessor(
      () => comments,
      (value) => (comments = value),
    ),
    diagram: accessor(
      () => diagram,
      (value) => (diagram = value),
    ),
    diagramType: accessor(
      () => diagramType,
      (value) => (diagramType = value),
    ),
    draftAutosave: accessor(
      () => draftAutosave,
      (value) => (draftAutosave = value),
    ),
    editLock: accessor(
      () => editLock,
      (value) => (editLock = value),
    ),
    editorCollapsed: accessor(
      () => editorCollapsed,
      (value) => (editorCollapsed = value),
    ),
    lastFlowchartSvg: accessor(
      () => lastFlowchartSvg,
      (value) => (lastFlowchartSvg = value),
    ),
    lastSequenceSvg: accessor(
      () => lastSequenceSvg,
      (value) => (lastSequenceSvg = value),
    ),
    links: accessor(
      () => links,
      (value) => (links = value),
    ),
    lockedOut: accessor(
      () => lockedOut,
      (value) => (lockedOut = value),
    ),
    metadataLinks: accessor(
      () => metadataLinks,
      (value) => (metadataLinks = value),
    ),
    modeler: accessor(
      () => modeler,
      (value) => (modeler = value),
    ),
    // The saved version's source, as drafts are compared with it.
    savedSource: { get: () => savedSource, enumerable: true },
    renderedDiagramTargets: accessor(
      () => renderedDiagramTargets,
      (value) => (renderedDiagramTargets = value),
    ),
    selectedElement: accessor(
      () => selectedElement,
      (value) => (selectedElement = value),
    ),
    selectedElementId: accessor(
      () => selectedElementId,
      (value) => (selectedElementId = value),
    ),
    theme: accessor(
      () => theme,
      (value) => (theme = value),
    ),
  });
  Object.assign(page, {
    $,
    CANVAS,
    CANVAS_MODEL,
    DRAFTS,
    FLOWCHART,
    RENDER,
    api,
    applyDiagramThemeToSvgMarkup,
    canManageTemplates,
    downloadText,
    editorSource,
    ensureWhiteSvgBackground,
    escapeHtml,
    featureOn,
    filename,
    fillFolderSelect,
    iconLabel,
    formatDate,
    hideDraftBanner,
    id,
    isBpmn,
    isCanvas,
    isFlowchart,
    isSequence,
    knownType,
    loadDiagram,
    loadScriptOnce,
    makeElement,
    markEditorChanged,
    me,
    normaliseFlowchartSourceForMermaid,
    normaliseSequenceSourceForMermaid,
    offerDraft,
    parseSvgLength,
    parseTimestamp,
    placeSvg,
    prefs,
    publicEmbedUrl,
    publicViewUrl,
    readSvgMarkup,
    refreshEditorPreviewLayout,
    refuseWhileLockedOut,
    replaceEditorContent,
    safeHref,
    serialiseSvg,
    showDetails,
    sourceExtension,
    svgDimensions,
    toast,
    visibilityLabel,
    writeDraft,
  });
  const bpmnModule = window.MIDENA_DIAGRAM_BPMN.create(page);
  Object.assign(page, bpmnModule);
  const sourceModule = window.MIDENA_DIAGRAM_SOURCE.create(page);
  Object.assign(page, sourceModule);
  const flowchartEditModule = window.MIDENA_DIAGRAM_FLOWCHART_EDIT.create(page);
  Object.assign(page, flowchartEditModule);
  const exportModule = window.MIDENA_DIAGRAM_EXPORT.create(page);
  Object.assign(page, exportModule);
  const sidebarModule = window.MIDENA_DIAGRAM_SIDEBAR.create(page);
  Object.assign(page, sidebarModule);
  const shareModule = window.MIDENA_DIAGRAM_SHARE.create(page);
  Object.assign(page, shareModule);
  const versionsModule = window.MIDENA_DIAGRAM_VERSIONS.create(page);
  Object.assign(page, versionsModule);
  const headerModule = window.MIDENA_DIAGRAM_HEADER.create(page);
  Object.assign(page, headerModule);
  const aiModule = window.MIDENA_DIAGRAM_AI.create(page);
  Object.assign(page, aiModule);
  Object.freeze(page);
  const {
    bindBpmn,
    destroyModeler,
    ensureModeler,
    resetModelerInteraction,
    resizeCanvas,
  } = bpmnModule;
  const { applyFlowchartEditAccess, bindFlowchartEdit, resetFlowchartEdit } =
    flowchartEditModule;
  const {
    bindSource,
    refreshSourcePanels,
    renderFlowchart,
    renderSequence,
    setSourceReadOnly,
    setSourceText,
    sourceText,
  } = sourceModule;
  const { bindExport } = exportModule;
  const {
    applyAllDecorations,
    bindSidebar,
    loadComments,
    loadFolders,
    loadTagCatalog,
    renderMetadataLinks,
    renderSelection,
    setSidebarExpanded,
  } = sidebarModule;
  const { bindShare, loadShares } = shareModule;
  const { bindVersions, loadVersions } = versionsModule;
  const { bindHeader, detailsShown } = headerModule;
  const { bindAi } = aiModule;

  bindVersions();

  // Leaving warns only while a draft write waits, is in flight or failed.
  window.addEventListener("beforeunload", (ev) => {
    if (!draftAutosave?.unsafe()) return;
    ev.preventDefault();
    ev.returnValue = "";
  });

  $("#restoreDraftBtn").addEventListener("click", () =>
    restoreDraft().catch((err) => toast(err.message, "error")),
  );

  $("#discardDraftBtn").addEventListener("click", () =>
    discardDraft().catch((err) => toast(err.message, "error")),
  );

  $("#releaseLockBtn").addEventListener("click", () =>
    releaseOwnLock().catch((err) => toast(err.message, "error")),
  );

  $("#checkLockBtn").addEventListener("click", () =>
    checkLockAgain().catch((err) => toast(err.message, "error")),
  );

  $("#clearLockBtn").addEventListener("click", () =>
    clearOthersLock().catch((err) => toast(err.message, "error")),
  );

  // The lock is given up when the page goes, and after it has been hidden
  // for a while (pages/diagram-lock.js).
  window.addEventListener("pagehide", () => editLock?.leave());

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") editLock?.hidden();
    else editLock?.shown();
  });

  $("#confirmReplaceBtn").addEventListener("click", () => settleReplace(true));

  $("#cancelReplaceBtn").addEventListener("click", () => settleReplace(false));

  bindSidebar();

  bindShare();

  bindHeader();

  bindExport();

  $("#toggleEditorBtn")?.addEventListener("click", () => {
    setEditorCollapsed(!editorCollapsed);
    compactEditing = !editorCollapsed;
    collapsedForCompact = false;
    applyCompactLayout();
  });

  $("#compactEditBtn").addEventListener("click", showEditorAnyway);

  compactMedia?.addEventListener?.("change", applyCompactLayout);

  // Below md the header's buttons wait in its menu: each item there acts for
  // its button, and is offered while the button is.
  const menuItems = [...document.querySelectorAll("[data-click-for]")];
  $("#moreActionsBtn")?.addEventListener("click", () => {
    for (const item of menuItems) {
      const target = document.getElementById(item.dataset.clickFor);
      item.disabled = !target || target.disabled;
    }
  });
  for (const item of menuItems)
    item.addEventListener("click", () =>
      document.getElementById(item.dataset.clickFor)?.click(),
    );

  $("#cloneBtn")?.addEventListener("click", () =>
    cloneDiagram().catch((err) => toast(err.message, "error")),
  );

  $("#importBtn").addEventListener("click", () => {
    $("#importSource").value =
      isSequence() || isFlowchart() ? sourceText(diagramType) : "";
    $("#importFile").value = "";
    showImportPages("");
    bootstrap.Modal.getOrCreateInstance($("#importModal")).show();
  });

  $("#importSource").addEventListener("change", (ev) =>
    showImportPages(ev.target.value),
  );

  $("#importFile").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (file.size > CANVAS_MODEL.MAX_FILE_BYTES) {
      toast("That file is too large to import.", "warning");
      return;
    }
    const text = await file.text();
    $("#importSource").value = text;
    showImportPages(text);
  });

  $("#canvasImportReportClose").addEventListener("click", () =>
    showCanvasImportReport(""),
  );

  $("#applyImportBtn").addEventListener("click", () =>
    applyImport().catch((err) => toast(err.message, "error")),
  );

  bindSource();

  bindAi();

  bindFlowchartEdit();

  bindBpmn();

  refreshEditorCollapseButton();

  function optionalLoad(label, loader) {
    return loader().catch((err) =>
      toast(`${label}: ${err.message || err}`, "warning"),
    );
  }

  try {
    const foldersPromise = optionalLoad("Could not load folders", loadFolders);
    const tagsPromise = optionalLoad("Could not load tags", async () => {
      await loadTagCatalog();
      if (diagram) showDetails(diagram);
    });
    await loadDiagram();
    void Promise.allSettled([foldersPromise, tagsPromise]);
    void Promise.allSettled([
      optionalLoad("Could not load versions", loadVersions),
      optionalLoad("Could not load comments", loadComments),
      optionalLoad("Could not load sharing permissions", loadShares),
    ]);
  } catch (err) {
    toast(err.message, "error");
  }
})();
