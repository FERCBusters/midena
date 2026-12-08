// The diagram page's header: the title, which accounts that may change the
// diagram rename in place (click it, or press Enter or F2 on it; Enter saves,
// Escape cancels), the overflow menu's Delete, and the keyboard shortcuts
// sheet, opened from the menu or with "?" wherever a key is not someone
// else's to read (a field, an editable area, the source editor or the BPMN
// canvas).
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_HEADER.create(page) returns the functions the page
// and the other modules call.
(() => {
  const MAC = /Mac|iPhone|iPad|iPod/.test(
    navigator.platform || navigator.userAgent || "",
  );

  // Keys as the sheet lists them: "Mod" is ⌘ on Apple devices and Ctrl
  // elsewhere. Each entry's keys are alternatives.
  const DIAGRAM_KEYS = [
    { keys: ["Mod+S"], label: "Save a version" },
    { keys: ["?"], label: "Show these shortcuts" },
    {
      keys: ["Escape"],
      label: "Close a dialog or menu, or leave the version view",
    },
    { keys: ["Enter", "F2"], label: "Rename the diagram, from its title" },
  ];

  // diagram-viewport.js, with the drawing focused.
  const VIEW_KEYS = [
    { keys: ["Wheel"], label: "Zoom around the pointer" },
    { keys: ["Drag"], label: "Move the drawing" },
    { keys: ["+", "-"], label: "Zoom in or out" },
    { keys: ["0"], label: "Show at 100%" },
    { keys: ["F"], label: "Fit to the frame" },
  ];

  // The source editor's keys, until pages/diagram-source.js lists its own
  // in window.MIDENA_DIAGRAM_SOURCE_SHORTCUTS.
  const SOURCE_KEYS = [
    { keys: ["Mod+Enter"], label: "Validate" },
    { keys: ["Mod+F"], label: "Find" },
    { keys: ["Mod+H"], label: "Replace" },
    { keys: ["Mod+Z"], label: "Undo" },
    { keys: ["Mod+Shift+Z", "Ctrl+Y"], label: "Redo" },
    { keys: ["Alt+ArrowUp", "Alt+ArrowDown"], label: "Move the line" },
    {
      keys: ["Shift+Alt+ArrowUp", "Shift+Alt+ArrowDown"],
      label: "Copy the line",
    },
    { keys: ["Mod+/"], label: "Comment or uncomment" },
    { keys: ["Mod+Space"], label: "Insert a snippet" },
  ];

  // pages/diagram-flowchart-edit.js, with the flowchart's drawing focused.
  const FLOWCHART_KEYS = [
    { keys: ["Click"], label: "Select a node or connection" },
    { keys: ["Tab", "Shift+Tab"], label: "Select the next or previous node" },
    { keys: ["Enter", "F2", "Double-click"], label: "Rename the selection" },
    { keys: ["Mod+Enter"], label: "Add a node connected to the selection" },
    { keys: ["Delete", "Backspace"], label: "Delete the selection" },
    { keys: ["Mod+Z"], label: "Undo" },
    { keys: ["Escape"], label: "Clear the selection, or stop connecting" },
  ];

  // pages/canvas-editor.js, with the canvas focused.
  const CANVAS_KEYS = [
    { keys: ["Mod+Z"], label: "Undo" },
    { keys: ["Mod+Shift+Z", "Mod+Y"], label: "Redo" },
    { keys: ["Delete", "Backspace"], label: "Delete the selection" },
    { keys: ["F2", "Double-click"], label: "Edit the label" },
    {
      keys: ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"],
      label: "Nudge the selection",
    },
    { keys: ["Mod+A"], label: "Select everything" },
    { keys: ["Shift+Drag"], label: "Select an area" },
    { keys: ["Mod+C", "Mod+X", "Mod+V"], label: "Copy, cut and paste" },
    { keys: ["Mod+D"], label: "Duplicate" },
  ];

  // bpmn-js 18's own keys (KeyboardBindings and BpmnKeyboardBindings),
  // with the canvas focused.
  const BPMN_KEYS = [
    { keys: ["Mod+Z"], label: "Undo" },
    { keys: ["Mod+Y", "Mod+Shift+Z"], label: "Redo" },
    { keys: ["Delete", "Backspace"], label: "Delete the selection" },
    { keys: ["Mod+A"], label: "Select everything" },
    { keys: ["Mod+F"], label: "Find an element" },
    { keys: ["Mod+C", "Mod+X", "Mod+V"], label: "Copy, cut and paste" },
    { keys: ["Mod+D"], label: "Duplicate" },
    { keys: ["E"], label: "Edit the label" },
    { keys: ["R"], label: "Replace the element" },
    { keys: ["H"], label: "Hand tool" },
    { keys: ["L"], label: "Lasso tool" },
    { keys: ["S"], label: "Space tool" },
    { keys: ["C"], label: "Connect tool" },
    { keys: ["Mod+=", "Mod+-"], label: "Zoom in or out" },
    { keys: ["Mod+0"], label: "Reset the zoom" },
  ];

  const KEY_NAMES = {
    Mod: MAC ? "⌘" : "Ctrl",
    Cmd: MAC ? "⌘" : "Ctrl",
    "Ctrl/Cmd": MAC ? "⌘" : "Ctrl",
    "Cmd/Ctrl": MAC ? "⌘" : "Ctrl",
    Ctrl: MAC ? "⌃" : "Ctrl",
    Alt: MAC ? "⌥" : "Alt",
    Shift: MAC ? "⇧" : "Shift",
    ArrowUp: "↑",
    ArrowDown: "↓",
    ArrowLeft: "←",
    ArrowRight: "→",
    Escape: "Esc",
    Wheel: "Mouse wheel",
  };

  // A combination ("Mod+S", or CodeMirror's "Mod-Enter") as the keys to
  // press, named for this device.
  function keyParts(combo) {
    const text = String(combo ?? "").trim();
    let parts;
    if (text.length > 1 && text.includes("+")) parts = text.split(/\+(?=.)/);
    else if (/^(?:Mod|Ctrl|Cmd|Alt|Shift|Meta)-./.test(text))
      parts = text.split(/-(?=.)/);
    else parts = [text];
    return parts.filter(Boolean).map((part) => KEY_NAMES[part] || part);
  }

  function create(page) {
    const {
      $,
      api,
      id,
      makeElement: node,
      me,
      refuseWhileLockedOut,
      showDetails,
      toast,
    } = page;

    let renaming = false;
    let saving = false;

    // --- Renaming in place ------------------------------------------------------

    function canRename() {
      return Boolean(page.diagram?.can_write);
    }

    function refreshTitle() {
      const title = $("#diagramTitle");
      const on = canRename();
      title.classList.toggle("editor-title-editable", on);
      if (on) {
        title.tabIndex = 0;
        title.setAttribute("aria-describedby", "diagramTitleHint");
        title.title = "Rename";
      } else {
        title.removeAttribute("tabindex");
        title.removeAttribute("aria-describedby");
        title.removeAttribute("title");
      }
    }

    function startRename() {
      if (!canRename() || renaming) return;
      if (refuseWhileLockedOut()) return;
      renaming = true;
      const input = $("#diagramTitleInput");
      input.value = page.diagram?.name || "";
      $("#diagramTitle").classList.add("d-none");
      input.classList.remove("d-none");
      input.focus();
      input.select();
    }

    function stopRename({ focus = false } = {}) {
      renaming = false;
      $("#diagramTitleInput").classList.add("d-none");
      $("#diagramTitle").classList.remove("d-none");
      if (focus) $("#diagramTitle").focus();
    }

    async function finishRename({ focus = false } = {}) {
      if (!renaming || saving) return;
      const input = $("#diagramTitleInput");
      const name = input.value.trim();
      if (!name || name === page.diagram?.name) {
        if (!name) toast("A diagram needs a name; the old one stays.", "info");
        stopRename({ focus });
        return;
      }
      saving = true;
      input.readOnly = true;
      try {
        const updated = await api(
          `/api/v1/diagrams/${encodeURIComponent(id)}`,
          { method: "PATCH", body: { name } },
        );
        stopRename({ focus });
        showDetails(updated);
        toast("Diagram renamed.", "success");
      } catch (err) {
        toast(`The diagram was not renamed: ${err.message}`, "error");
        if (err.status === 423) page.editLock?.blocked();
        input.focus();
      } finally {
        saving = false;
        input.readOnly = false;
      }
    }

    // --- Details shown -----------------------------------------------------------

    function canDeleteDiagram() {
      if (page.diagram?.can_delete !== undefined)
        return Boolean(page.diagram.can_delete);
      return (
        me?.effective_role === "admin" ||
        String(page.diagram?.created_by_user_id ?? "") === String(me?.id ?? "-")
      );
    }

    // Everything that follows the diagram's details: the title, the
    // inspector's form, the Share dialog and the overflow menu.
    function detailsShown() {
      const name = page.diagram?.name || "Diagram";
      document.title = `MIDENA · ${name}`;
      refreshTitle();
      const deletable = canDeleteDiagram();
      $("#deleteDiagramBtn").classList.toggle("d-none", !deletable);
      $("#deleteDiagramItem").classList.toggle("d-none", !deletable);
      page.renderDetailsForm();
      page.renderShare();
    }

    async function deleteDiagram() {
      if (!canDeleteDiagram()) {
        toast(
          "Only the diagram owner or an admin can delete this diagram.",
          "warning",
        );
        return;
      }
      const name = page.diagram?.name || "this diagram";
      if (!window.confirm(`Delete ${name}? This cannot be undone.`)) return;
      await api(`/api/v1/diagrams/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      toast("Diagram deleted.", "success");
      window.location.href = "/index.html";
    }

    // --- Keyboard shortcuts ----------------------------------------------------

    // The source editor's keys as it lists them, when it does.
    function sourceKeys() {
      const listed = window.MIDENA_DIAGRAM_SOURCE_SHORTCUTS;
      if (!Array.isArray(listed) || !listed.length) return SOURCE_KEYS;
      return listed
        .filter((entry) => entry && entry.keys && entry.label)
        .map((entry) => ({
          keys: [entry.keys].flat().map(String),
          label: String(entry.label),
        }));
    }

    function editorGroups() {
      const type = page.diagramType;
      if (type === "bpmn")
        return [["BPMN editor (with the drawing focused)", BPMN_KEYS]];
      if (type === "canvas")
        return [["Canvas (with the drawing focused)", CANVAS_KEYS]];
      if (type === "flowchart")
        return [
          ["Source editor", sourceKeys()],
          ["Flowchart (with the drawing focused)", FLOWCHART_KEYS],
        ];
      return [["Source editor", sourceKeys()]];
    }

    function keysCell(keys) {
      const cell = node("td", "shortcut-keys");
      keys.forEach((combo, at) => {
        if (at) cell.append(node("span", "text-body-secondary mx-1", "or"));
        keyParts(combo).forEach((part, index) => {
          if (index) cell.append(node("span", "shortcut-plus", "+"));
          cell.append(node("kbd", "", part));
        });
      });
      return cell;
    }

    function shortcutGroup(title, entries) {
      const section = node("section", "shortcut-group");
      section.dataset.shortcutGroup = title;
      const table = node("table", "table table-sm align-middle mb-3");
      const caption = node("caption", "caption-top h6 text-body", title);
      const body = node("tbody");
      for (const entry of entries) {
        const row = node("tr");
        row.append(keysCell(entry.keys), node("td", "", entry.label));
        body.append(row);
      }
      table.append(caption, body);
      section.append(table);
      return section;
    }

    function renderShortcuts() {
      const groups = [
        ["Diagram", DIAGRAM_KEYS],
        ["View (with the drawing focused)", VIEW_KEYS],
        ...editorGroups(),
      ];
      $("#shortcutSheet").replaceChildren(
        ...groups.map(([title, entries]) => shortcutGroup(title, entries)),
      );
    }

    function openShortcuts() {
      renderShortcuts();
      bootstrap.Modal.getOrCreateInstance($("#shortcutsModal")).show();
    }

    // Keys a field, an editable area, the source editor or the BPMN canvas
    // reads for itself.
    function keyBelongsElsewhere(target) {
      return Boolean(
        target?.closest?.(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .cm-editor, #canvas',
        ),
      );
    }

    function bindHeader() {
      const title = $("#diagramTitle");
      const input = $("#diagramTitleInput");
      title.addEventListener("click", startRename);
      title.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter" && ev.key !== "F2") return;
        ev.preventDefault();
        startRename();
      });
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          finishRename({ focus: true });
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          stopRename({ focus: true });
        }
      });
      input.addEventListener("blur", () => finishRename());

      $("#saveBtn").title =
        `Save a new version (${keyParts("Mod+S").join("+")})`;
      $("#deleteDiagramBtn").addEventListener("click", () =>
        deleteDiagram().catch((err) => toast(err.message, "error")),
      );
      $("#shortcutsBtn").addEventListener("click", openShortcuts);
      document.addEventListener("keydown", (ev) => {
        if (ev.key !== "?" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
        if (ev.defaultPrevented || keyBelongsElsewhere(ev.target)) return;
        if (document.querySelector(".modal.show")) return;
        ev.preventDefault();
        openShortcuts();
      });
    }

    return Object.freeze({
      bindHeader,
      canDeleteDiagram,
      detailsShown,
      openShortcuts,
    });
  }

  window.MIDENA_DIAGRAM_HEADER = Object.freeze({ create });
})();
