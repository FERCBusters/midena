// The diagram page's flowchart editing, on the rendered drawing itself. The
// Mermaid source stays the only source of truth: every edit is a change to
// the spans of the source it names (pages/flowchart-source.js), made in the
// source editor as one undoable step, and the drawing follows through the
// live preview. Nothing else in the source is rewritten.
//
// Click a node or a connection to select it (its line is selected in the
// source); Escape clears the selection. Double-click it, or press Enter or
// F2, to rename it in a plain input beside the drawing. A small toolbar
// beside the selection adds a connected node, connects to another node,
// changes the shape, labels, reverses or deletes, and undoes. With the
// drawing focused, Tab and Shift+Tab move through the nodes in source
// order, Delete removes the selection, Ctrl/Cmd+Enter adds a connected
// node and Ctrl/Cmd+Z undoes. "Add node" adds one at the end of the source.
//
// Edits are refused, saying why, for those who may not change the diagram,
// while someone else holds the edit lock, while a version is shown, while
// the drawing is not the current source, and where the source writes what
// they would touch in a way the model does not change.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_FLOWCHART_EDIT.create(page) returns the functions
// the page and the other modules call.
(() => {
  function create(page) {
    const { $, FLOWCHART, makeElement, toast } = page;

    // What is selected ({ kind: "node" | "edge", id }), what to select and
    // rename once an edit is drawn, and a connection being made.
    let selection = null;
    let pending = null;
    let connecting = null;
    let applying = false;
    let marked = [];

    const preview = () => $("#flowchartPreview");
    const toolbar = () => $("#flowchartEditToolbar");

    function say(text) {
      const status = $("#flowchartEditStatus");
      if (status) status.textContent = text;
    }

    function shortLabel(text) {
      const value = String(text ?? "");
      return value.length > 40 ? `${value.slice(0, 39)}…` : value;
    }

    function nodeName(id, model = page.flowchartModel()) {
      const node = model.nodeMap.get(id);
      return node && node.label !== id
        ? `“${shortLabel(node.label)}” (${id})`
        : id;
    }

    function edgeOf(id, model = page.flowchartModel()) {
      return model.edges.find((edge) => edge.id === id) || null;
    }

    function edgeName(edge, model) {
      return `the connection from ${nodeName(edge.from, model)} to ${nodeName(edge.to, model)}`;
    }

    // -- Who may edit ----------------------------------------------------------

    // Why an edit cannot be made now, or null.
    function refusal() {
      if (!page.isFlowchart()) return "";
      if (!page.diagram?.can_write)
        return "You can view this diagram but not change it.";
      if (page.lockedOut) {
        page.refuseWhileLockedOut();
        return `${page.diagram?.locked_by || "Someone else"} is editing this diagram.`;
      }
      if (page.editorCollapsed)
        return "Expand the editor to change the diagram.";
      if (page.viewingVersion())
        return "Go back to the current version to change the diagram.";
      if (page.previewStale("flowchart"))
        return "Fix the source first: the drawing shows the last version Mermaid could draw.";
      return null;
    }

    function mayEdit() {
      return (
        page.isFlowchart() &&
        Boolean(page.diagram?.can_write) &&
        !page.lockedOut &&
        !page.editorCollapsed &&
        !page.viewingVersion()
      );
    }

    // Why the selection itself cannot be changed here, or null.
    function lockedReason(item, model = page.flowchartModel()) {
      if (!item) return null;
      if (item.kind === "node") {
        const reason =
          model.nodeMap.get(item.id)?.locked || model.locked.get(item.id);
        return reason
          ? `${item.id} cannot be changed here: ${reason}. Edit it in the source.`
          : null;
      }
      const edge = edgeOf(item.id, model);
      if (!edge) return null;
      for (const end of [edge.from, edge.to]) {
        const reason = lockedReason({ kind: "node", id: end }, model);
        if (reason) return reason;
      }
      return edge.shared
        ? "This connection is written together with others (with &): edit it in the source."
        : null;
    }

    // -- Making an edit --------------------------------------------------------

    // Makes an edit's changes in the source editor as one undoable step,
    // then draws it; `then` says what to select and whether to rename it.
    function apply(result, announce, { rename = false } = {}) {
      const reason = refusal();
      if (reason !== null) {
        refreshToolbar();
        if (reason) say(reason);
        if (reason && page.diagram?.can_write && !page.lockedOut)
          toast(reason, "warning");
        return false;
      }
      if (result.error) {
        say(result.error);
        toast(result.error, "warning");
        return false;
      }
      if (!result.changes.length) return true;
      pending = { select: result.select, rename };
      applying = true;
      try {
        page.editSource(result.changes, { type: "flowchart" });
      } finally {
        applying = false;
      }
      say(typeof announce === "function" ? announce(result) : announce);
      page.validateFlowchartSource();
      return true;
    }

    const text = () => page.sourceText("flowchart");

    function addConnected() {
      if (selection?.kind !== "node") return;
      const from = selection.id;
      apply(
        FLOWCHART.addConnectedNode(text(), from),
        (result) =>
          `Added ${result.select.id}, connected from ${nodeName(from)}.`,
        { rename: true },
      );
    }

    function addNode() {
      apply(
        FLOWCHART.addNode(text()),
        (result) => `Added ${result.select.id}.`,
        { rename: true },
      );
    }

    function setShape(name) {
      closeShapeMenu();
      if (selection?.kind !== "node") return;
      const spec = FLOWCHART.SHAPES.find((shape) => shape.name === name);
      apply(
        FLOWCHART.setNodeShape(text(), selection.id, name),
        `${nodeName(selection.id)} is now a ${spec?.label.toLowerCase() || name}.`,
      );
    }

    function deleteSelection() {
      if (!selection) return;
      const model = page.flowchartModel();
      if (selection.kind === "node") {
        const name = nodeName(selection.id, model);
        if (
          apply(FLOWCHART.deleteNode(text(), selection.id), `Deleted ${name}.`)
        )
          select(null, { quiet: true });
        return;
      }
      const edge = edgeOf(selection.id, model);
      if (!edge) return;
      const name = edgeName(edge, model);
      if (apply(FLOWCHART.deleteEdge(text(), edge.id), `Deleted ${name}.`))
        select(null, { quiet: true });
    }

    function reverseSelection() {
      if (selection?.kind !== "edge") return;
      const edge = edgeOf(selection.id);
      if (!edge) return;
      apply(
        FLOWCHART.reverseEdge(text(), edge.id),
        `The connection now runs from ${nodeName(edge.to)} to ${nodeName(edge.from)}.`,
      );
    }

    function undo() {
      if (refusal() !== null) return;
      page.undoSource("flowchart");
      say("Undone.");
      page.validateFlowchartSource();
    }

    // -- Connecting --------------------------------------------------------------

    function startConnect() {
      if (selection?.kind !== "node" || refusal() !== null) return;
      if (lockedReason(selection)) return;
      connecting = { from: selection.id };
      preview()?.classList.add("flowchart-connecting");
      refreshToolbar();
      say(
        `Connect ${nodeName(connecting.from)} to: click a node, or press Tab and Enter. Escape cancels.`,
      );
    }

    function stopConnect() {
      connecting = null;
      preview()?.classList.remove("flowchart-connecting");
      refreshToolbar();
    }

    function finishConnect(toId) {
      const from = connecting.from;
      stopConnect();
      apply(
        FLOWCHART.connect(text(), from, toId),
        `Connected ${nodeName(from)} to ${nodeName(toId)}.`,
      );
    }

    // -- Renaming in place -------------------------------------------------------

    function labelAnchor(item) {
      const drawn = page.drawnFlowchartItem(item.kind, item.id);
      if (item.kind === "node") return drawn[0] || null;
      return (
        drawn
          .find((node) => node.closest(".edgeLabel"))
          ?.closest(".edgeLabel") ||
        drawn[0] ||
        null
      );
    }

    function startRename(item = selection) {
      if (!item) return;
      const reason = refusal() ?? lockedReason(item);
      if (reason !== null) {
        if (reason) say(reason);
        return;
      }
      const model = page.flowchartModel();
      const target =
        item.kind === "node"
          ? model.nodeMap.get(item.id)
          : edgeOf(item.id, model);
      if (!target) return;
      const value = target.label;
      page.openLabelEditor({
        type: "flowchart",
        anchor: labelAnchor(item),
        value,
        label: item.kind === "node" ? "Node label" : "Connection label",
        commit(next) {
          if (next === value) return;
          const written = shortLabel(FLOWCHART.normaliseLabel(next));
          if (item.kind === "node")
            apply(
              FLOWCHART.renameNode(text(), item.id, next),
              `Renamed ${item.id} to “${written}”.`,
            );
          else
            apply(
              FLOWCHART.setEdgeLabel(text(), item.id, next),
              written
                ? `Labelled the connection “${written}”.`
                : "Removed the connection's label.",
            );
        },
        closed(how) {
          if (how !== "blur") preview()?.focus({ preventScroll: true });
        },
      });
    }

    // -- The selection -------------------------------------------------------------

    function markSelection() {
      for (const node of marked)
        node.classList.remove("flowchart-edit-selected");
      marked = selection
        ? page.drawnFlowchartItem(selection.kind, selection.id)
        : [];
      for (const node of marked) node.classList.add("flowchart-edit-selected");
    }

    function select(item, { showLine = true, quiet = false } = {}) {
      selection = item;
      markSelection();
      if (selection && !marked.length) selection = null;
      refreshToolbar();
      if (!selection) {
        if (!quiet && !connecting) say("");
        return;
      }
      if (showLine)
        page.showSourceLine("flowchart", page.flowchartLine(selection));
      if (quiet) return;
      const model = page.flowchartModel();
      const reason = mayEdit() ? lockedReason(selection, model) : null;
      const edge =
        selection.kind === "edge" ? edgeOf(selection.id, model) : null;
      const name =
        selection.kind === "node"
          ? nodeName(selection.id, model)
          : edge
            ? edgeName(edge, model)
            : "a connection";
      say(reason ? `Selected ${name}. ${reason}` : `Selected ${name}.`);
    }

    function nodeOrder() {
      return page.flowchartModel().nodes.map((node) => node.id);
    }

    // Moves the selection to the next (or previous) node in source order;
    // false past either end, where the selection clears.
    function cycle(step) {
      const order = nodeOrder();
      const at = selection?.kind === "node" ? order.indexOf(selection.id) : -1;
      const next = at < 0 ? (step > 0 ? 0 : order.length - 1) : at + step;
      if (next < 0 || next >= order.length) {
        select(null);
        return false;
      }
      select({ kind: "node", id: order[next] });
      return Boolean(selection);
    }

    // -- The toolbar -----------------------------------------------------------------

    function closeShapeMenu() {
      $("#flowchartShapeMenu")?.classList.remove("show");
      $("#flowchartShapeBtn")?.setAttribute("aria-expanded", "false");
    }

    function toggleShapeMenu() {
      const menu = $("#flowchartShapeMenu");
      const open = !menu.classList.contains("show");
      menu.classList.toggle("show", open);
      $("#flowchartShapeBtn").setAttribute(
        "aria-expanded",
        open ? "true" : "false",
      );
      if (!open) return;
      const shape =
        selection?.kind === "node"
          ? page.flowchartModel().nodeMap.get(selection.id)?.shape
          : null;
      for (const item of menu.querySelectorAll("[data-flowchart-shape]")) {
        const current = item.dataset.flowchartShape === shape;
        item.classList.toggle("active", current);
        if (current) item.setAttribute("aria-current", "true");
        else item.removeAttribute("aria-current");
      }
      menu.querySelector("[data-flowchart-shape]")?.focus();
    }

    function fillShapeMenu() {
      const menu = $("#flowchartShapeMenu");
      if (!menu) return;
      menu.replaceChildren(
        ...FLOWCHART.SHAPES.map((shape) => {
          const item = makeElement("li");
          const button = makeElement("button", "dropdown-item", shape.label);
          button.type = "button";
          button.dataset.flowchartShape = shape.name;
          item.append(button);
          return item;
        }),
      );
    }

    // The toolbar beside the selection, with what applies to it.
    function refreshToolbar() {
      const bar = toolbar();
      if (!bar) return;
      const shown = Boolean(selection) && mayEdit() && !connecting;
      bar.classList.toggle("d-none", !shown);
      if (!shown) {
        closeShapeMenu();
        return;
      }
      const locked = Boolean(lockedReason(selection));
      for (const part of bar.querySelectorAll("[data-for]"))
        part.classList.toggle("d-none", part.dataset.for !== selection.kind);
      for (const button of bar.querySelectorAll("button")) {
        if (button.dataset.flowchartEdit === "undo") continue;
        button.disabled = locked;
      }
      placeToolbar();
    }

    // Beside the selection, above it where there is room.
    function placeToolbar() {
      const bar = toolbar();
      const anchor = marked[0];
      if (!bar || !anchor) return;
      const column = bar.parentElement.getBoundingClientRect();
      const box = anchor.getBoundingClientRect();
      const width = bar.offsetWidth || 0;
      const height = bar.offsetHeight || 0;
      const left = Math.max(
        0,
        Math.min(box.left - column.left, column.width - width),
      );
      let top = box.top - column.top - height - 8;
      if (top < 40) top = box.bottom - column.top + 8;
      bar.style.left = `${Math.round(left)}px`;
      bar.style.top = `${Math.round(Math.max(0, top))}px`;
    }

    // -- What the page calls -----------------------------------------------------------

    // After each drawing: what an edit asked for, else the selection again.
    function flowchartDrawn() {
      if (pending) {
        const then = pending;
        pending = null;
        if (then.select) select(then.select, { quiet: true });
        else markSelection();
        if (then.rename && selection) startRename(selection);
        return;
      }
      if (selection) {
        const item = selection;
        select(item, { showLine: false, quiet: true });
      }
    }

    // Typing in the source: what an edit waited for no longer applies.
    function flowchartSourceEdited() {
      if (!applying) pending = null;
    }

    function resetFlowchartEdit() {
      pending = null;
      if (connecting) stopConnect();
      page.closeLabelEditor();
      select(null, { quiet: true });
      say("");
    }

    // The editing controls follow who may edit, the lock and the editor's
    // collapse.
    function applyFlowchartEditAccess() {
      const add = $("#flowchartAddNodeBtn");
      if (add) {
        add.classList.toggle("d-none", !page.diagram?.can_write);
        add.disabled = Boolean(page.lockedOut);
      }
      if (!mayEdit() && connecting) stopConnect();
      refreshToolbar();
    }

    const ACTIONS = {
      rename: () => startRename(),
      add: addConnected,
      connect: startConnect,
      shape: toggleShapeMenu,
      label: () => startRename(),
      reverse: reverseSelection,
      delete: deleteSelection,
      undo,
    };

    function onKey(event) {
      const target = event.target;
      if (target?.closest?.(".midena-viewport-tools, input, textarea")) return;
      const mod = event.ctrlKey || event.metaKey;
      if (event.key === "Escape") {
        if (connecting) {
          stopConnect();
          say("Connecting cancelled.");
        } else if (selection) select(null);
        else return;
        event.preventDefault();
        return;
      }
      if (event.key === "Tab" && !mod && !event.altKey) {
        // Past either end the browser moves on: the drawing keeps no one.
        if (target !== preview()) return;
        if (cycle(event.shiftKey ? -1 : 1)) event.preventDefault();
        return;
      }
      if (mod && !event.altKey && (event.key === "z" || event.key === "Z")) {
        if (event.shiftKey) return;
        event.preventDefault();
        undo();
        return;
      }
      if (!selection) return;
      if (event.key === "Enter" && mod) {
        event.preventDefault();
        addConnected();
      } else if ((event.key === "Enter" || event.key === "F2") && !mod) {
        event.preventDefault();
        if (connecting) {
          if (selection.kind === "node" && selection.id !== connecting.from)
            finishConnect(selection.id);
        } else startRename();
      } else if (
        (event.key === "Delete" || event.key === "Backspace") &&
        !mod
      ) {
        event.preventDefault();
        deleteSelection();
      }
    }

    function bindFlowchartEdit() {
      const frame = preview();
      const bar = toolbar();
      if (!frame) return;
      fillShapeMenu();
      frame.addEventListener(
        "click",
        (event) => {
          if (event.defaultPrevented || page.editorCollapsed) return;
          if (event.target.closest?.(".midena-viewport-tools")) return;
          const item = page.flowchartItemAt(event.target);
          if (connecting) {
            if (item?.kind === "node" && item.id !== connecting.from)
              finishConnect(item.id);
            else if (!item) {
              stopConnect();
              say("Connecting cancelled.");
            }
            return;
          }
          // The source module selects the line on this click.
          select(item, { showLine: false });
          // Keys reach the drawing after a click on it, unless the click
          // opened a field.
          queueMicrotask(() => {
            if (!document.activeElement?.closest?.("input, textarea"))
              frame.focus({ preventScroll: true });
          });
        },
        true,
      );
      frame.addEventListener("dblclick", (event) => {
        const item = page.flowchartItemAt(event.target);
        if (!item) return;
        event.preventDefault();
        select(item, { showLine: false, quiet: true });
        startRename(item);
      });
      frame.addEventListener("focusin", (event) => {
        // A node's own target, reached with the keyboard, selects it.
        if (!event.target.closest?.("[data-midena-rendered-target]")) return;
        const item = page.flowchartItemAt(event.target);
        if (
          item &&
          (item.kind !== selection?.kind || item.id !== selection?.id)
        )
          select(item);
      });
      frame.addEventListener("keydown", onKey);
      for (const type of ["wheel", "pointerup"])
        frame.addEventListener(type, () =>
          window.requestAnimationFrame(placeToolbar),
        );
      bar?.addEventListener("click", (event) => {
        const shape = event.target.closest?.("[data-flowchart-shape]");
        if (shape) {
          setShape(shape.dataset.flowchartShape);
          return;
        }
        const button = event.target.closest?.("[data-flowchart-edit]");
        if (button && !button.disabled)
          ACTIONS[button.dataset.flowchartEdit]?.();
      });
      // Escape closes the shape menu, back to its button; with the menu
      // closed it leaves the toolbar for the drawing, keeping the selection.
      bar?.addEventListener("keydown", (event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        if ($("#flowchartShapeMenu")?.classList.contains("show")) {
          closeShapeMenu();
          $("#flowchartShapeBtn")?.focus();
        } else frame.focus({ preventScroll: true });
      });
      $("#flowchartAddNodeBtn")?.addEventListener("click", addNode);
    }

    return Object.freeze({
      applyFlowchartEditAccess,
      bindFlowchartEdit,
      flowchartDrawn,
      flowchartSourceEdited,
      resetFlowchartEdit,
    });
  }

  window.MIDENA_DIAGRAM_FLOWCHART_EDIT = Object.freeze({ create });
})();
