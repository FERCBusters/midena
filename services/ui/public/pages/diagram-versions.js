// The diagram page's versions: saving the editor's content as a new version,
// the version list in the inspector, viewing an earlier version read-only
// (its stored drawing, or for text types a line diff against the current
// version) and restoring it as a new version, a save refused because a newer
// version landed meanwhile, and saving the diagram as a template.
//
// Viewing a version leaves the editor and its work as they are; only
// restoring puts the version in the editor, asking first when that would
// replace unsaved work, and saves it through the normal save. Version
// content is shown as a drawing through the viewport or as text.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_VERSIONS.create(page) returns the functions the page
// and the other modules call.
(() => {
  // The types whose source is text worth comparing line by line.
  const TEXT_TYPES = new Set(["sequence", "flowchart"]);

  function create(page) {
    const {
      $,
      CANVAS,
      DRAFTS,
      RENDER,
      api,
      applyDiagramThemeToSvgMarkup,
      canManageTemplates,
      editorSource,
      formatDate,
      hideDraftBanner,
      id,
      isCanvas,
      isFlowchart,
      isSequence,
      knownType,
      loadDiagram,
      makeElement: node,
      offerDraft,
      parseTimestamp,
      placeSvg,
      refreshEditorPreviewLayout,
      refuseWhileLockedOut,
      replaceEditorContent,
      toast,
      writeDraft,
    } = page;

    // A save the API refused because a newer version landed meanwhile.
    let pendingConflict = null;

    // The version shown read-only in place of the editor, if any.
    let viewing = null;
    let versions = [];
    // Counts the versions asked for, so only the last one asked is shown.
    let viewAsked = 0;

    function isCurrent(v) {
      return (
        Number(v.version_number) ===
        Number(page.diagram?.current_version_number)
      );
    }

    // A version in the list; choosing it shows it in place of the editor.
    function versionRow(v) {
      const row = node("button", "list-group-item list-group-item-action");
      row.type = "button";
      row.dataset.version = String(v.id);
      const top = node("div", "d-flex justify-content-between gap-2");
      const title = node("strong", "", `Version ${v.version_number}`);
      if (isCurrent(v))
        title.append(" ", node("span", "badge text-bg-primary", "Current"));
      top.append(
        title,
        node("small", "text-body-secondary", formatDate(v.created_at)),
      );
      row.append(top);
      if (v.created_by_username)
        row.append(
          node(
            "div",
            "small text-body-secondary",
            String(v.created_by_username),
          ),
        );
      if (v.change_summary)
        row.append(node("div", "small text-break", String(v.change_summary)));
      if (viewing && String(viewing.id) === String(v.id))
        row.setAttribute("aria-current", "true");
      row.addEventListener("click", () =>
        viewVersion(v).catch((err) => toast(err.message, "error")),
      );
      return row;
    }

    function renderVersions(items = versions) {
      versions = items || [];
      const rows = versions.map(versionRow);
      if (!rows.length) {
        const none = node(
          "div",
          "list-group-item text-body-secondary",
          "No versions.",
        );
        rows.push(none);
      }
      $("#versions").replaceChildren(...rows);
      page.setBadge(
        "#versionCount",
        versions.length,
        `${versions.length} version${versions.length === 1 ? "" : "s"}`,
      );
    }

    // --- Viewing an earlier version --------------------------------------------

    function versionSource(version) {
      return String(version.source_text || version.bpmn_xml || "");
    }

    function currentSource() {
      const d = page.diagram || {};
      return String(
        d.source_text ||
          d.sequence_text ||
          d.flowchart_text ||
          d.bpmn_xml ||
          "",
      );
    }

    function canCompare(version) {
      return (
        TEXT_TYPES.has(version.diagram_type) &&
        TEXT_TYPES.has(page.diagram?.diagram_type)
      );
    }

    function describe(version) {
      const parts = [formatDate(version.created_at)];
      if (version.created_by_username)
        parts.push(String(version.created_by_username));
      if (version.change_summary) parts.push(`“${version.change_summary}”`);
      return `Viewing version ${version.version_number} (${parts.join(", ")})`;
    }

    // The version's stored drawing, zoomable as the editor's previews are;
    // its source as text when no drawing was stored.
    function showDrawing(version) {
      const host = $("#versionViewDrawing");
      const type = knownType(version.diagram_type || "bpmn");
      const svg = String(version.svg_xml || "");
      host.replaceChildren();
      window.MIDENA_VIEWPORT.attach(host);
      const placed = !svg.includes("<svg")
        ? null
        : TEXT_TYPES.has(type)
          ? RENDER.placeSavedSvg(host, svg, type, page.theme)
          : placeSvg(host, svg);
      if (placed) return;
      const note = node(
        "p",
        "small text-body-secondary p-3 mb-0",
        "This version has no stored drawing. Its source follows.",
      );
      const source = node(
        "pre",
        "version-source small p-3 mb-0",
        versionSource(version),
      );
      host.replaceChildren(note, source);
    }

    async function viewVersion(v) {
      if (isCurrent(v)) {
        closeVersionView();
        return;
      }
      const asked = ++viewAsked;
      const version = await api(
        `/api/v1/diagram-versions/${encodeURIComponent(v.id)}`,
      );
      if (asked !== viewAsked) return;
      viewing = {
        ...version,
        created_by_username:
          version.created_by_username ?? v.created_by_username,
      };
      $("#versionViewTitle").textContent = describe(viewing);
      const compare = $("#compareVersionBtn");
      compare.classList.toggle("d-none", !canCompare(viewing));
      setComparing(false);
      const restore = $("#restoreVersionBtn");
      restore.disabled = !page.diagram?.can_write;
      restore.title = page.diagram?.can_write
        ? `Save version ${viewing.version_number}'s content as a new version`
        : "You can view this diagram but not change it.";
      showDrawing(viewing);
      $(".diagram-card").classList.add("version-viewing");
      $("#diagramWorkspace").classList.add("version-viewing");
      $("#versionView").classList.remove("d-none");
      renderVersions();
      $("#backToCurrentBtn").focus();
    }

    function closeVersionView() {
      viewAsked += 1;
      if (!viewing && $("#versionView").classList.contains("d-none")) return;
      viewing = null;
      $("#versionView").classList.add("d-none");
      $(".diagram-card").classList.remove("version-viewing");
      $("#diagramWorkspace").classList.remove("version-viewing");
      $("#versionViewDrawing").replaceChildren();
      $("#versionDiffLines").replaceChildren();
      renderVersions();
      refreshEditorPreviewLayout();
    }

    function diffLine(line) {
      if (line.kind === "fold")
        return node(
          "div",
          "diff-line diff-fold",
          `⋯ ${line.count} unchanged line${line.count === 1 ? "" : "s"}`,
        );
      const row = node("div", `diff-line diff-${line.kind}`);
      const sign = node(
        "span",
        "diff-sign",
        { add: "+", del: "−", same: " " }[line.kind],
      );
      sign.setAttribute("aria-hidden", "true");
      row.append(sign);
      if (line.kind !== "same")
        row.append(
          node(
            "span",
            "visually-hidden",
            line.kind === "add" ? "Added: " : "Removed: ",
          ),
        );
      row.append(node("span", "diff-text", line.text));
      return row;
    }

    // Version N's source against the current version's, line by line.
    function renderDiff(version) {
      const DIFF = window.MIDENA_LINE_DIFF;
      const result = DIFF.diffLines(versionSource(version), currentSource());
      const summary = $("#versionDiffSummary");
      const lines = $("#versionDiffLines");
      const current = page.diagram?.current_version_number ?? "?";
      if (result.tooLarge) {
        summary.textContent = `These versions are too long to compare here (over ${DIFF.MAX_LINES.toLocaleString("en-GB")} lines).`;
        lines.replaceChildren();
        return;
      }
      if (!result.added && !result.removed) {
        summary.textContent = `Version ${version.version_number} and the current version (${current}) have the same source.`;
        lines.replaceChildren();
        return;
      }
      summary.textContent = `From version ${version.version_number} to the current version (${current}): ${result.added} line${result.added === 1 ? "" : "s"} added, ${result.removed} removed.`;
      lines.replaceChildren(...DIFF.folded(result.lines).map(diffLine));
    }

    function setComparing(on) {
      const button = $("#compareVersionBtn");
      button.setAttribute("aria-pressed", on ? "true" : "false");
      button.classList.toggle("active", on);
      $("#versionDiff").classList.toggle("d-none", !on);
      $("#versionViewDrawing").classList.toggle("d-none", on);
      if (on && viewing) renderDiff(viewing);
    }

    // The viewed version's content into the editor (asking first when that
    // replaces unsaved work), then saved as a new version of the one the
    // editor started from; a newer version saved meanwhile asks as any save.
    async function restoreVersion() {
      const version = viewing;
      if (!version) return;
      if (!page.diagram?.can_write) {
        toast("You can view this diagram but not change it.", "warning");
        return;
      }
      if (refuseWhileLockedOut()) return;
      const n = version.version_number;
      const replaced = await replaceEditorContent({
        type: knownType(version.diagram_type || "bpmn"),
        source: versionSource(version),
        what: `Restoring version ${n}`,
        name: `restoring version ${n}`,
        done: `Version ${n} is back in the editor.`,
      });
      if (!replaced) return;
      closeVersionView();
      await saveVersion(`Restored version ${n}`);
    }

    // --- A save refused for a newer version ----------------------------------

    function showConflict(detail, changeSummary) {
      const theirs = Number(detail?.current_version_number) || null;
      pendingConflict = { theirs, changeSummary };
      const who = detail?.updated_by || "Someone";
      const at = DRAFTS.clock(parseTimestamp(detail?.updated_at));
      $("#conflictText").textContent =
        `${who} saved version ${theirs ?? "?"}${at ? ` at ${at}` : ""} while you were editing.`;
      const text = isSequence() || isFlowchart();
      $("#conflictHelp").textContent = text
        ? `Your changes started from version ${page.baseVersion ?? "?"} and are still in the editor. Reload their version (your work stays in your draft), save yours as a new version after theirs, or compare the two.`
        : `Your changes started from version ${page.baseVersion ?? "?"} and are still in the editor. Reload their version (your work stays in your draft), or save yours as a new version after theirs.`;
      $("#conflictCompareBtn").classList.toggle("d-none", !text);
      $("#conflictCompare").classList.add("d-none");
      bootstrap.Modal.getOrCreateInstance($("#conflictModal")).show();
    }

    function hideConflict() {
      bootstrap.Modal.getOrCreateInstance($("#conflictModal")).hide();
    }

    // Their source beside the editor's, as text.
    async function compareConflict() {
      const current = await api(`/api/v1/diagrams/${encodeURIComponent(id)}`);
      $("#conflictTheirsLabel").textContent =
        `Their version (${current.current_version_number ?? "?"})`;
      $("#conflictTheirs").textContent = current.source_text || "";
      $("#conflictMine").textContent = await editorSource();
      for (const pane of [$("#conflictTheirs"), $("#conflictMine")])
        pane.style.maxHeight = "50vh";
      $("#conflictCompare").classList.remove("d-none");
    }

    // Their version into the editor; the editor's work is kept as the draft
    // first, and the draft banner then offers it.
    async function reloadTheirVersion() {
      hideConflict();
      if (page.draftAutosave) {
        page.draftAutosave.cancelPending();
        await page.draftAutosave.idle();
        try {
          await writeDraft();
        } catch (err) {
          toast(
            `Your work could not be kept as a draft, so it stays in the editor: ${err.message || err}`,
            "error",
          );
          return;
        }
      }
      pendingConflict = null;
      await loadDiagram();
      page.draftAutosave?.reset(page.diagram.current_version_number);
      await loadVersions();
      if (page.draftAutosave) await offerDraft();
      toast(
        `Loaded version ${page.diagram.current_version_number}. Your work is in your draft.`,
        "info",
      );
    }

    async function overwriteConflict() {
      const conflict = pendingConflict;
      if (!conflict) return;
      hideConflict();
      pendingConflict = null;
      await saveVersion(conflict.changeSummary, { base: conflict.theirs });
    }

    async function loadVersions() {
      const data = await api(
        `/api/v1/diagrams/${encodeURIComponent(id)}/versions`,
      );
      renderVersions(data.items || []);
    }

    // Saves the editor's content as a new version of the one it started from
    // (`base`, by default the version the editor loaded), or asks what to do
    // when another version was saved meanwhile.
    async function saveVersion(
      changeSummary,
      { base = page.baseVersion } = {},
    ) {
      let payload;
      if (isSequence()) {
        const svg = await page.validateSequenceSource();
        if (!svg) return;
        payload = {
          diagram_type: "sequence",
          sequence_text: $("#sequenceSource").value,
          source_text: $("#sequenceSource").value,
          svg_xml: svg,
        };
      } else if (isFlowchart()) {
        const svg = await page.validateFlowchartSource();
        if (!svg) return;
        payload = {
          diagram_type: "flowchart",
          flowchart_text: $("#flowchartSource").value,
          source_text: $("#flowchartSource").value,
          svg_xml: svg,
        };
      } else if (isCanvas()) {
        // The picture is drawn here, as the editor shows it; the API checks
        // the model and rebuilds the picture from its allowlist.
        const source = CANVAS.source();
        payload = {
          diagram_type: "canvas",
          source_text: source,
          svg_xml: CANVAS.exportSvg(),
        };
      } else {
        const { xml } = await page.modeler.saveXML({ format: true });
        const { svg } = await page.modeler.saveSVG();
        payload = {
          diagram_type: "bpmn",
          bpmn_xml: xml,
          source_text: xml,
          svg_xml: applyDiagramThemeToSvgMarkup(svg, "bpmn"),
        };
      }
      payload.change_summary = changeSummary;
      payload.base_version_number =
        Number(base) || page.diagram.current_version_number || 1;
      // The save takes over from any draft write still waiting; the save
      // removes the draft on the server.
      const unsaved = page.draftAutosave?.unsafe();
      page.draftAutosave?.cancelPending();
      await page.draftAutosave?.idle();
      let ver;
      try {
        const response = await api(
          `/api/v1/diagrams/${encodeURIComponent(id)}/save`,
          {
            method: "POST",
            body: payload,
            allowErrorStatuses: [409],
            responseType: "raw",
          },
        );
        ver = await response.json();
        if (response.status === 409) {
          // Nothing was saved: the work stays in the editor and its draft.
          if (unsaved) page.draftAutosave?.changed();
          showConflict(ver?.detail, changeSummary);
          return;
        }
      } catch (err) {
        if (err.status === 423) page.editLock?.blocked();
        if (unsaved) page.draftAutosave?.changed();
        throw err;
      }
      page.draftAutosave?.saved(ver.version_number);
      hideDraftBanner();
      toast(`Saved version ${ver.version_number}`, "success");
      await loadDiagram();
      await loadVersions();
    }

    // The change summary is asked in a dialog; Cancel saves nothing.
    function openSaveVersionDialog() {
      if (page.diagram && !page.diagram.can_write) {
        toast("You can view this diagram but not change it.", "warning");
        return;
      }
      if (refuseWhileLockedOut()) return;
      const modalEl = $("#saveVersionModal");
      if (modalEl.classList.contains("show")) return;
      $("#changeSummaryInput").value = "Updated diagram";
      bootstrap.Modal.getOrCreateInstance(modalEl).show();
      $("#changeSummaryInput").focus();
    }

    function closeSaveVersionDialog() {
      bootstrap.Modal.getOrCreateInstance($("#saveVersionModal")).hide();
    }

    function openTemplateDialog() {
      $("#templateNameInput").value = String(page.diagram?.name || "").slice(
        0,
        120,
      );
      $("#templateDescriptionInput").value = page.diagram?.description || "";
      $("#templateUnsavedNote").classList.toggle(
        "d-none",
        !page.draftAutosave ||
          ["clean", "version"].includes(page.draftAutosave.state().name),
      );
      bootstrap.Modal.getOrCreateInstance($("#templateModal")).show();
    }

    async function saveAsTemplate() {
      const template = await api("/api/v1/templates", {
        method: "POST",
        body: {
          diagram_ref: id,
          name: $("#templateNameInput").value,
          description: $("#templateDescriptionInput").value || null,
        },
      });
      bootstrap.Modal.getOrCreateInstance($("#templateModal")).hide();
      toast(`Template “${template.name}” saved.`, "success");
    }

    // Saving versions and templates, and a save refused for a newer version.
    function bindVersions() {
      $("#saveBtn").addEventListener("click", () => openSaveVersionDialog());
      $("#saveVersionForm").addEventListener("submit", (ev) => {
        ev.preventDefault();
        const summary = $("#changeSummaryInput").value.trim();
        closeSaveVersionDialog();
        saveVersion(summary).catch((err) => toast(err.message, "error"));
      });
      $("#cancelSaveVersionBtn").addEventListener(
        "click",
        closeSaveVersionDialog,
      );
      // Ctrl+S (Cmd+S) saves a version, not the browser's copy of the page.
      document.addEventListener("keydown", (ev) => {
        if (!(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
        if (String(ev.key || "").toLowerCase() !== "s") return;
        ev.preventDefault();
        openSaveVersionDialog();
      });
      $("#saveTemplateBtn").classList.toggle("d-none", !canManageTemplates);
      $("#saveTemplateBtn").addEventListener("click", openTemplateDialog);
      $("#templateForm").addEventListener("submit", (ev) => {
        ev.preventDefault();
        saveAsTemplate().catch((err) => toast(err.message, "error"));
      });
      $("#cancelTemplateBtn").addEventListener("click", () =>
        bootstrap.Modal.getOrCreateInstance($("#templateModal")).hide(),
      );
      $("#conflictCompareBtn").addEventListener("click", () =>
        compareConflict().catch((err) => toast(err.message, "error")),
      );
      $("#conflictReloadBtn").addEventListener("click", () =>
        reloadTheirVersion().catch((err) => toast(err.message, "error")),
      );
      $("#conflictOverwriteBtn").addEventListener("click", () =>
        overwriteConflict().catch((err) => toast(err.message, "error")),
      );
      $("#backToCurrentBtn").addEventListener("click", closeVersionView);
      $("#compareVersionBtn").addEventListener("click", () =>
        setComparing(
          $("#compareVersionBtn").getAttribute("aria-pressed") !== "true",
        ),
      );
      $("#restoreVersionBtn").addEventListener("click", () =>
        restoreVersion().catch((err) => toast(err.message, "error")),
      );
      // Escape leaves the version view, unless a dialog or a field has it.
      document.addEventListener("keydown", (ev) => {
        if (ev.key !== "Escape" || !viewing) return;
        if (document.querySelector(".modal.show")) return;
        if (ev.target.closest?.("input, textarea, select, [contenteditable]"))
          return;
        closeVersionView();
      });
    }

    // Whether an earlier version is shown in place of the editor.
    function viewingVersion() {
      return viewing !== null;
    }

    return Object.freeze({
      bindVersions,
      closeVersionView,
      loadVersions,
      openSaveVersionDialog,
      viewingVersion,
    });
  }

  window.MIDENA_DIAGRAM_VERSIONS = Object.freeze({ create });
})();
