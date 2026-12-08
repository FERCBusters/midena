// The diagram page's Mermaid source panels, for flowcharts and sequence
// diagrams: the source editor (pages/source-editor.js) beside a live
// preview drawn through diagram-render.js, with a splitter between them.
// Every change is checked after a pause: problems are marked on the
// person's own lines, and while the source cannot be drawn the last good
// drawing stays, marked as such. Clicking the drawing selects the line it
// comes from, the cursor's line is marked in the drawing, a label is
// edited in place in a plain input beside the drawing (a sequence label
// with a double-click here; a flowchart's from pages/diagram-flowchart-
// edit.js), statements are inserted from a menu, and the drawing's Mermaid
// text is copied as Markdown.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_SOURCE.create(page) returns the functions the page and
// the other modules call. The editor's text is read and written only
// through sourceText(type), setSourceText(text, { type, undoable }) and
// editSource(changes, { type }), one undoable edit of the spans it names.
// window.MIDENA_DIAGRAM_SOURCE_SHORTCUTS lists the editor's keys for the
// page's shortcut sheet.
(() => {
  const SHORTCUTS = Object.freeze(
    [
      ["Ctrl/Cmd+Enter", "Check the source now"],
      ["Ctrl/Cmd+F", "Find in the source"],
      ["Ctrl/Cmd+H", "Replace in the source"],
      ["Ctrl/Cmd+Z", "Undo in the source"],
      ["Ctrl/Cmd+Shift+Z or Ctrl+Y", "Redo in the source"],
      ["Alt+Up / Alt+Down", "Move the line up or down"],
      ["Shift+Alt+Up / Shift+Alt+Down", "Copy the line up or down"],
      ["Ctrl/Cmd+/", "Comment or uncomment the line"],
      ["Ctrl/Cmd+Space", "Insert a sequence statement"],
    ].map(([keys, label]) => Object.freeze({ keys, label })),
  );

  // How long the source rests before it is checked and drawn.
  const CHECK_DELAY_MS = 300;
  // The splitter's range and steps, as the source's share of the width.
  const SPLIT = Object.freeze({ min: 20, max: 80, initial: 40, step: 5 });
  // The most problems the status lists; the editor marks them all.
  const LISTED_PROBLEMS = 3;
  const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 };
  const TYPES = ["sequence", "flowchart"];

  function create(page) {
    const {
      $,
      FLOWCHART,
      iconLabel,
      isFlowchart,
      isSequence,
      markEditorChanged,
      me,
      prefs,
      refreshEditorPreviewLayout,
      RENDER,
      serialiseSvg,
      toast,
    } = page;
    const MERMAID_SOURCE = window.MIDENA_MERMAID_SOURCE;
    const EDITOR = window.MIDENA_SOURCE_EDITOR;

    // The page's parts for each type, by id.
    const PART = {
      sequence: {
        pane: "#sequencePane",
        source: "#sequenceSource",
        preview: "#sequencePreview",
        status: "#sequenceValidation",
        toggle: "#toggleSequenceSourceBtn",
        validate: "#validateSequenceBtn",
        copy: "#copySequenceMarkdownBtn",
        stale: "#sequenceStaleBadge",
        splitter: "#sequenceSplitter",
      },
      flowchart: {
        pane: "#flowchartPane",
        source: "#flowchartSource",
        preview: "#flowchartPreview",
        status: "#flowchartValidation",
        toggle: "#toggleFlowchartSourceBtn",
        validate: "#validateFlowchartBtn",
        copy: "#copyFlowchartMarkdownBtn",
        stale: "#flowchartStaleBadge",
        splitter: "#flowchartSplitter",
      },
    };
    const el = (type, name) => $(PART[type][name]);

    const editors = {};
    // The conversion each preview was last drawn from, which maps what it
    // shows to the source.
    const drawnFrom = { sequence: null, flowchart: null };
    const stale = { sequence: false, flowchart: false };
    const timers = {};
    // Whether each panel's source is hidden; decided when the diagram is
    // known.
    const sourceHidden = { sequence: null, flowchart: null };
    let markedInDrawing = [];
    let renders = Promise.resolve();

    function activeType() {
      if (isSequence()) return "sequence";
      if (isFlowchart()) return "flowchart";
      return null;
    }

    // -- The editor's text ----------------------------------------------------

    function sourceText(type = page.diagramType) {
      if (editors[type]) return editors[type].text();
      return PART[type] ? el(type, "source")?.value || "" : "";
    }

    // Puts `text` in the editor for `type`; an undoable replacement is one
    // step of its history, anything else starts a fresh history.
    function setSourceText(
      text,
      { type = page.diagramType, undoable = false } = {},
    ) {
      if (!PART[type]) return;
      if (editors[type]) editors[type].setText(text, { undoable });
      else el(type, "source").value = String(text ?? "");
    }

    // One undoable edit: `changes` ({ from, to, insert } each, offsets into
    // the current text) made together, as typing would.
    function editSource(changes, { type = page.diagramType } = {}) {
      editors[type]?.changes(changes);
    }

    function undoSource(type = page.diagramType) {
      editors[type]?.undo();
    }

    function setSourceReadOnly(readOnly) {
      for (const type of TYPES) {
        const field = el(type, "source");
        if (field) field.readOnly = Boolean(readOnly);
        editors[type]?.setReadOnly(readOnly);
      }
    }

    function convert(type, source) {
      return type === "sequence"
        ? MERMAID_SOURCE.sequenceToMermaidWithMap(source)
        : MERMAID_SOURCE.flowchartToMermaidWithMap(source);
    }

    // -- Previews ---------------------------------------------------------------

    function activeRenderedPreview() {
      const type = activeType();
      return type ? el(type, "preview") : null;
    }

    function activeRenderedSvg() {
      return activeRenderedPreview()?.querySelector("svg") || null;
    }

    function setLastSvg(type, svg) {
      if (type === "sequence") page.lastSequenceSvg = svg;
      else page.lastFlowchartSvg = svg;
    }

    function lastSvg(type) {
      return type === "sequence" ? page.lastSequenceSvg : page.lastFlowchartSvg;
    }

    // While the source cannot be drawn, the last drawing stays, dimmed and
    // marked.
    function setStale(type, flag) {
      stale[type] = Boolean(flag);
      el(type, "pane")?.classList.toggle("source-preview-stale", stale[type]);
      el(type, "stale")?.classList.toggle("d-none", !stale[type]);
    }

    function cachedRenderedSvgIsUsable(type) {
      return (
        (page.diagram?.diagram_type || "bpmn") === type &&
        String(page.diagram?.svg_xml || "").includes("<svg")
      );
    }

    function showCachedSvg(type) {
      const preview = el(type, "preview");
      if (!preview || !cachedRenderedSvgIsUsable(type)) return false;
      const svg = RENDER.placeSavedSvg(
        preview,
        page.diagram.svg_xml,
        type,
        page.theme,
      );
      if (!svg) return false;
      setLastSvg(type, serialiseSvg(svg));
      return true;
    }

    // Mermaid is one per page, so drawings are made one after another.
    function inTurn(task) {
      const run = renders.then(task, task);
      renders = run.catch(() => {});
      return run;
    }

    // What follows a drawing placed in the preview.
    function drawn(type, converted, source, confirm) {
      drawnFrom[type] = converted;
      setStale(type, false);
      page.applyRenderedDiagramDecorations();
      reportProblems(type, converted, null, source, confirm);
      markCursorInDrawing(type);
      if (type === "flowchart") page.flowchartDrawn();
    }

    // Draws the editor's source for `type` in its preview and says what is
    // wrong with it. Resolves to the drawing's markup; rejects, keeping the
    // last drawing, when Mermaid refuses the source.
    async function draw(type, { preferCached = false, confirm = false } = {}) {
      const source = sourceText(type);
      const converted = convert(type, source);
      const preview = el(type, "preview");
      if (!preview) return "";
      if (preferCached && showCachedSvg(type)) {
        drawn(type, converted, source, confirm);
        return lastSvg(type);
      }
      try {
        const { svg, markup } = await RENDER.renderMermaid(
          preview,
          converted.text,
          type,
          page.theme,
          `midena-${type}`,
        );
        setLastSvg(type, svg ? serialiseSvg(svg) : markup);
        drawn(type, converted, source, confirm);
        return lastSvg(type);
      } catch (err) {
        setLastSvg(type, "");
        page.renderedDiagramTargets = new Map();
        setStale(type, Boolean(preview.querySelector("svg")));
        reportProblems(type, converted, err, source, false);
        throw err;
      }
    }

    function renderSequence(options = {}) {
      return inTurn(() => draw("sequence", options));
    }

    function renderFlowchart(options = {}) {
      return inTurn(() => draw("flowchart", options));
    }

    // Draws the source now; resolves to the drawing, or null when Mermaid
    // refuses it (the editor says why).
    function validate(type, { showSuccess = false } = {}) {
      window.clearTimeout(timers[type]);
      return inTurn(() => draw(type, { confirm: showSuccess })).catch(
        () => null,
      );
    }

    function validateSequenceSource(options = {}) {
      return validate("sequence", options);
    }

    function validateFlowchartSource(options = {}) {
      return validate("flowchart", options);
    }

    function scheduleCheck(type) {
      window.clearTimeout(timers[type]);
      timers[type] = window.setTimeout(() => {
        if (activeType() === type)
          inTurn(() => draw(type)).catch(() => {
            /* the editor shows why */
          });
      }, CHECK_DELAY_MS);
    }

    // -- Problems -------------------------------------------------------------

    // The source's problems: Mermaid's refusal on the person's own line, and
    // what the conversion approximates, leaves out or MIDENA will not save.
    function problemsOf(type, converted, err, source) {
      const problems = [];
      if (err) {
        const described = MERMAID_SOURCE.describeMermaidError(
          err,
          converted,
          source,
        );
        problems.push({
          line: described.line,
          severity: "error",
          message: described.message.replace(/^Line \d+: /, ""),
        });
      }
      for (const notice of converted.notices || [])
        problems.push({
          line: notice.line,
          severity: notice.severity,
          message: notice.message,
          fix: notice.code === "markup" ? stereotypeFix(type, source) : null,
        });
      return problems.sort(
        (a, b) =>
          SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
          (a.line || 0) - (b.line || 0),
      );
    }

    // Writes «x» for each <<x>>, when the source has one.
    function stereotypeFix(type, source) {
      const fixed = MERMAID_SOURCE.replaceStereotypes(source);
      if (fixed === source) return null;
      return {
        label: "Write «…» instead",
        apply() {
          if (page.refuseWhileLockedOut()) return;
          const now = sourceText(type);
          const next = MERMAID_SOURCE.replaceStereotypes(now);
          if (next !== now) editors[type]?.change(0, now.length, next);
        },
      };
    }

    function reportProblems(type, converted, err, source, confirm) {
      const problems = problemsOf(type, converted, err, source);
      editors[type]?.setProblems(problems);
      showStatus(type, problems, confirm);
    }

    // The status under the editor: the first errors and warnings, each
    // naming its line (a click goes there), or that all is well when asked.
    function showStatus(type, problems, confirm) {
      const status = el(type, "status");
      if (!status) return;
      const listed = problems.filter((p) => p.severity !== "info");
      // The same problems again are not announced again.
      const said = JSON.stringify([
        confirm,
        listed.map((p) => [p.line, p.severity, p.message]),
      ]);
      if (status.dataset.said === said) return;
      status.dataset.said = said;
      status.replaceChildren();
      status.classList.remove("text-success", "text-danger", "text-warning");
      if (!listed.length) {
        status.classList.toggle("d-none", !confirm);
        if (confirm) {
          status.classList.add("text-success");
          const icon = document.createElement("i");
          icon.className = "bi bi-check2-circle me-1";
          icon.setAttribute("aria-hidden", "true");
          status.append(icon, "No problems found.");
        }
        return;
      }
      status.classList.remove("d-none");
      status.classList.add(
        listed[0].severity === "error" ? "text-danger" : "text-warning",
      );
      for (const problem of listed.slice(0, LISTED_PROBLEMS)) {
        const row = document.createElement("div");
        row.className = "source-status-row";
        const icon = document.createElement("i");
        icon.className = `bi ${problem.severity === "error" ? "bi-x-circle" : "bi-exclamation-triangle"} me-1`;
        icon.setAttribute("aria-hidden", "true");
        row.append(icon);
        if (problem.line) {
          const go = document.createElement("button");
          go.type = "button";
          go.className =
            "btn btn-link btn-sm p-0 align-baseline source-status-line";
          go.dataset.sourceLine = String(problem.line);
          go.textContent = `Line ${problem.line}`;
          go.title = `Go to line ${problem.line}`;
          row.append(go, `: ${problem.message}`);
        } else row.append(problem.message);
        if (problem.fix) {
          const fix = document.createElement("button");
          fix.type = "button";
          fix.className = "btn btn-outline-secondary btn-sm py-0 ms-2";
          fix.textContent = problem.fix.label;
          fix.addEventListener("click", () => problem.fix.apply());
          row.append(fix);
        }
        status.append(row);
      }
      if (listed.length > LISTED_PROBLEMS) {
        const more = document.createElement("div");
        more.className = "small text-body-secondary";
        more.textContent = `${listed.length - LISTED_PROBLEMS} more marked in the editor.`;
        status.append(more);
      }
    }

    // -- The drawing and the source, each pointing at the other ---------------

    // The drawn element behind what was clicked: an overlay's target stands
    // for the element it was found from.
    function drawnElement(type, target) {
      const hit = target?.closest?.("[data-midena-rendered-target]");
      if (!hit) return target;
      return (
        page.renderedDiagramTargets.get(
          hit.getAttribute("data-midena-rendered-target"),
        )?.node || null
      );
    }

    function flowchartNodeId(domId) {
      const id = String(domId || "");
      const at = id.lastIndexOf("flowchart-");
      return at < 0 ? null : id.slice(at + 10).replace(/-\d+$/, "");
    }

    // The flowchart the editor holds, read once for each text
    // (pages/flowchart-source.js).
    let modelFor = { source: null, model: null };
    function flowchartModel() {
      const source = sourceText("flowchart");
      if (modelFor.source !== source)
        modelFor = { source, model: FLOWCHART.parseFlowchart(source) };
      return modelFor.model;
    }

    // The flowchart node or connection a drawn element (or an overlay's
    // target) belongs to: { kind: "node" | "edge", id }, or null.
    function flowchartItemAt(target) {
      const node = drawnElement("flowchart", target);
      if (!node?.closest) return null;
      const group = node.closest("g.node");
      if (group) {
        const id = flowchartNodeId(group.getAttribute("id"));
        return id ? { kind: "node", id } : null;
      }
      const edge = node.closest("[data-id]");
      if (
        edge &&
        (edge.getAttribute("data-et") === "edge" || edge.closest(".edgeLabel"))
      )
        return { kind: "edge", id: edge.getAttribute("data-id") };
      return null;
    }

    // The drawn elements of a flowchart node or connection: a node's group;
    // a connection's line and its label. Identifiers from the drawing are
    // compared as strings, never put into a selector.
    function drawnFlowchartItem(kind, id) {
      const svg = el("flowchart", "preview")?.querySelector("svg");
      if (!svg) return [];
      if (kind === "node")
        return [...svg.querySelectorAll("g.node")].filter(
          (group) => flowchartNodeId(group.getAttribute("id")) === id,
        );
      return [...svg.querySelectorAll("[data-id]")].filter(
        (node) =>
          node.getAttribute("data-id") === id &&
          (node.getAttribute("data-et") === "edge" ||
            node.closest(".edgeLabel")),
      );
    }

    // The source line a flowchart node or connection is written on: a
    // node's shape or label, else where it is first named.
    function flowchartLine(item) {
      const model = flowchartModel();
      if (item?.kind === "node")
        return model.nodeMap.get(item.id)?.lines[0] || null;
      if (item?.kind === "edge")
        return model.edges.find((e) => e.id === item.id)?.line || null;
      return null;
    }

    // The sequence statement or participant a drawn element comes from.
    function sequenceStatement(node) {
      if (!node || !drawnFrom.sequence) return null;
      return MERMAID_SOURCE.statementForRenderedElement(
        node,
        drawnFrom.sequence,
      );
    }

    // The source line a drawn element comes from, or null.
    function lineOfDrawn(type, node) {
      if (!node?.closest || stale[type]) return null;
      if (type === "sequence")
        return sequenceStatement(node)?.sourceLine || null;
      return flowchartLine(flowchartItemAt(node));
    }

    // The drawn elements for source line `line`.
    function drawnForLine(type, line) {
      const svg = el(type, "preview")?.querySelector("svg");
      if (!svg || !line || stale[type]) return [];
      const found = [];
      if (type === "sequence") {
        const map = drawnFrom.sequence;
        if (!map) return [];
        const keys = new Set();
        for (const statement of map.statements) {
          if (statement.sourceLine !== line) continue;
          if (statement.kind === "participant")
            keys.add(`participant|${statement.participant}`);
          else if (statement.kind === "fragment") {
            const opener =
              statement.opener === undefined
                ? statement.index
                : statement.opener;
            const end = map.statements.find(
              (s) => s.opener === opener && s.part === "end",
            );
            if (end) keys.add(`control-structure|i${end.firstRecord}`);
          } else if (statement.recordCount > 0)
            keys.add(
              `${statement.kind === "note" || statement.kind === "divider" ? "note" : "message"}|i${statement.firstRecord}`,
            );
        }
        if (!keys.size) return [];
        for (const node of svg.querySelectorAll("[data-et]")) {
          const key = `${node.getAttribute("data-et")}|${node.getAttribute("data-id")}`;
          if (!keys.has(key)) continue;
          found.push(node);
          // A message's text is drawn just before its arrow.
          let text = node.previousElementSibling;
          while (
            text &&
            !text.hasAttribute("data-et") &&
            /(?:^|\s)messageText(?:\s|$)/.test(text.getAttribute("class") || "")
          ) {
            found.push(text);
            text = text.previousElementSibling;
          }
        }
        return found;
      }
      const model = flowchartModel();
      for (const node of model.nodes)
        if (node.refs.some((ref) => ref.line === line))
          found.push(...drawnFlowchartItem("node", node.id));
      for (const edge of model.edges)
        if (edge.line === line)
          found.push(...drawnFlowchartItem("edge", edge.id));
      return found;
    }

    // Marks the drawn elements of the cursor's line.
    function markCursorInDrawing(type) {
      for (const node of markedInDrawing)
        node.classList.remove("source-cursor-target");
      markedInDrawing = [];
      const editor = editors[type];
      if (!editor || activeType() !== type) return;
      markedInDrawing = drawnForLine(type, editor.cursorLine());
      for (const node of markedInDrawing)
        node.classList.add("source-cursor-target");
    }

    // Selects source line `line` in the editor, when the source shows.
    function showSourceLine(type, line) {
      if (line && !sourceHidden[type]) editors[type]?.selectLine(line);
    }

    // A click on the drawing selects its line in the source (a drag that
    // moves the view is no click: the viewport cancels it first).
    function bindDrawingToSource(type) {
      const preview = el(type, "preview");
      if (!preview) return;
      preview.addEventListener(
        "click",
        (event) => {
          if (event.defaultPrevented || page.editorCollapsed) return;
          showSourceLine(
            type,
            lineOfDrawn(type, drawnElement(type, event.target)),
          );
        },
        true,
      );
      if (type === "sequence")
        preview.addEventListener("dblclick", (event) =>
          editLabelInPlace(event),
        );
    }

    // -- Editing a label in place -----------------------------------------------

    let labelEdit = null;

    function closeLabelEditor() {
      const open = labelEdit;
      labelEdit = null;
      open?.input.remove();
      return open;
    }

    // A plain input over `anchor` (a drawn element), in the preview's
    // column and never inside the drawing, holding `value`. Enter or leaving
    // it calls commit(value); Escape closes it unchanged. Either way
    // closed(how) follows, `how` being "enter", "escape" or "blur".
    function openLabelEditor({ type, anchor, value, label, commit, closed }) {
      closeLabelEditor();
      const column = el(type, "preview").parentElement;
      const input = document.createElement("input");
      input.type = "text";
      input.className = "form-control form-control-sm source-label-editor";
      input.setAttribute("aria-label", label);
      input.maxLength = FLOWCHART.MAX_LABEL;
      input.value = value;
      const box = anchor?.getBoundingClientRect?.();
      const frame = column.getBoundingClientRect();
      if (box) {
        input.style.left = `${Math.max(0, box.left - frame.left)}px`;
        input.style.top = `${Math.max(0, box.top - frame.top)}px`;
        input.style.width = `${Math.max(160, box.width + 32)}px`;
      }
      const finish = (how) => {
        if (labelEdit?.input !== input) return;
        closeLabelEditor();
        if (how !== "escape") commit(input.value);
        closed?.(how);
      };
      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          finish("enter");
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          finish("escape");
        }
      });
      input.addEventListener("blur", () => finish("blur"));
      labelEdit = { input };
      column.append(input);
      input.focus();
      input.select();
      return input;
    }

    function commitSequenceLabel(target, label, source, value) {
      const now = sourceText("sequence");
      if (now !== source) {
        toast(
          "The source changed meanwhile: double-click the label again.",
          "warning",
        );
        return;
      }
      if (value === label) return;
      if (page.refuseWhileLockedOut()) return;
      const edit = MERMAID_SOURCE.sequenceLabelEdit(now, target, value);
      if (edit.error) {
        toast(edit.error, "warning");
        editors.sequence?.selectLine(target.sourceLine);
        return;
      }
      if (now.slice(edit.from, edit.to) === edit.insert) return;
      editors.sequence?.change(edit.from, edit.to, edit.insert);
    }

    function editLabelInPlace(event) {
      if (page.editorCollapsed || stale.sequence || !page.diagram?.can_write)
        return;
      const node = drawnElement("sequence", event.target);
      const target = sequenceStatement(node);
      if (!target) return;
      event.preventDefault();
      if (page.refuseWhileLockedOut()) return;
      const source = sourceText("sequence");
      const label = MERMAID_SOURCE.sequenceLabel(source, target);
      if (label === null) {
        toast(
          "This label is written another way: edit it in the source.",
          "info",
        );
        editors.sequence?.selectLine(target.sourceLine);
        return;
      }
      openLabelEditor({
        type: "sequence",
        anchor: event.target.closest?.("[data-midena-rendered-target]") || node,
        value: label,
        label: "Label",
        commit: (value) => commitSequenceLabel(target, label, source, value),
      });
    }

    // -- Statements, help and Markdown ----------------------------------------

    function insertSnippet(id) {
      const snippet = MERMAID_SOURCE.SEQUENCE_SNIPPETS.find((s) => s.id === id);
      if (!snippet || page.refuseWhileLockedOut()) return;
      const { text, cursor } = MERMAID_SOURCE.expandSnippet(snippet);
      editors.sequence?.insertStatement(text, cursor);
    }

    function fillSnippetMenu() {
      const menu = $("#sequenceSnippetMenu");
      if (!menu) return;
      menu.replaceChildren(
        ...MERMAID_SOURCE.SEQUENCE_SNIPPETS.map((snippet) => {
          const item = document.createElement("li");
          const button = document.createElement("button");
          button.type = "button";
          button.className = "dropdown-item";
          button.dataset.snippet = snippet.id;
          const name = document.createElement("span");
          name.className = "d-block";
          name.textContent = snippet.label;
          const about = document.createElement("span");
          about.className = "d-block small text-body-secondary text-wrap";
          about.textContent = snippet.description;
          button.append(name, about);
          item.append(button);
          return item;
        }),
      );
    }

    // The Insert menu opened or closed by the page: through Bootstrap's
    // dropdown, which keeps its toggle's state, where the page has it.
    function showSnippetMenu(open) {
      const toggle = $("#sequenceInsertBtn");
      const menu = $("#sequenceSnippetMenu");
      if (!toggle || !menu) return null;
      const Dropdown = window.bootstrap?.Dropdown;
      if (Dropdown) {
        const dropdown = Dropdown.getOrCreateInstance(toggle);
        if (open) dropdown.show();
        else dropdown.hide();
      } else menu.classList.toggle("show", open);
      return menu;
    }

    // The Insert menu, open, from the keyboard (Ctrl/Cmd+Space).
    function openSnippetMenu() {
      showSnippetMenu(true)?.querySelector("button")?.focus();
    }

    function fillHelp() {
      const help = $("#sequenceHelp");
      if (!help) return;
      const { title, sections } = MERMAID_SOURCE.SEQUENCE_HELP;
      const heading = document.createElement("h2");
      heading.className = "h6";
      heading.textContent = title;
      help.replaceChildren(heading);
      for (const section of sections) {
        const name = document.createElement("h3");
        name.className = "small fw-semibold mt-2 mb-1";
        name.textContent = section.heading;
        const list = document.createElement("ul");
        list.className = "small mb-1 ps-3";
        for (const text of section.items) {
          const item = document.createElement("li");
          item.textContent = text;
          list.append(item);
        }
        help.append(name, list);
      }
    }

    function toggleHelp() {
      const help = $("#sequenceHelp");
      const button = $("#sequenceHelpBtn");
      if (!help || !button) return;
      const open = help.classList.contains("d-none");
      help.classList.toggle("d-none", !open);
      button.setAttribute("aria-expanded", open ? "true" : "false");
      button.classList.toggle("active", open);
    }

    // A fenced Markdown block of `text`: the fence is longer than any run
    // of backticks inside it.
    function markdownBlock(text) {
      let longest = 0;
      let run = 0;
      for (const ch of text) {
        run = ch === "`" ? run + 1 : 0;
        if (run > longest) longest = run;
      }
      const fence = "`".repeat(Math.max(3, longest + 1));
      return `${fence}mermaid\n${text}\n${fence}\n`;
    }

    // Copies the Mermaid text MIDENA draws for the source, as Markdown.
    async function copyMarkdown(type) {
      const markdown = markdownBlock(convert(type, sourceText(type)).text);
      const field = document.createElement("textarea");
      field.className = "visually-hidden";
      field.readOnly = true;
      field.value = markdown;
      document.body.append(field);
      try {
        await page.copyText(markdown, field);
        toast("Copied as a Mermaid block for Markdown.", "success");
      } catch (_) {
        toast("The browser did not allow copying.", "warning");
      } finally {
        field.remove();
      }
    }

    // -- Layout: the splitter and hiding the source -------------------------------

    const splitKey = `midena.diagram.sourceSplit.${me?.id || "anonymous"}`;

    function clampSplit(value) {
      return Math.min(SPLIT.max, Math.max(SPLIT.min, Math.round(value)));
    }

    function storedSplit() {
      try {
        const value = Number(window.localStorage.getItem(splitKey));
        return Number.isFinite(value) &&
          value >= SPLIT.min &&
          value <= SPLIT.max
          ? value
          : SPLIT.initial;
      } catch (_) {
        return SPLIT.initial;
      }
    }

    let split = SPLIT.initial;

    function applySplit(value, { save = false } = {}) {
      split = clampSplit(value);
      for (const type of TYPES) {
        el(type, "pane")?.style.setProperty("--source-split", `${split}%`);
        const splitter = el(type, "splitter");
        if (!splitter) continue;
        splitter.setAttribute("aria-valuenow", String(split));
        splitter.setAttribute(
          "aria-valuetext",
          `Source ${split}% of the width`,
        );
      }
      if (!save) return;
      try {
        window.localStorage.setItem(splitKey, String(split));
      } catch (_) {
        /* the layout is kept for this visit only */
      }
    }

    function bindSplitter(type) {
      const splitter = el(type, "splitter");
      const pane = el(type, "pane");
      if (!splitter || !pane) return;
      let dragging = false;
      splitter.addEventListener("pointerdown", (event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        dragging = true;
        splitter.setPointerCapture?.(event.pointerId);
        pane.classList.add("source-resizing");
      });
      splitter.addEventListener("pointermove", (event) => {
        if (!dragging) return;
        const box = pane.getBoundingClientRect();
        if (!box.width) return;
        applySplit(((event.clientX - box.left) / box.width) * 100);
      });
      const end = () => {
        if (!dragging) return;
        dragging = false;
        pane.classList.remove("source-resizing");
        applySplit(split, { save: true });
        refreshEditorPreviewLayout();
      };
      splitter.addEventListener("pointerup", end);
      splitter.addEventListener("pointercancel", end);
      splitter.addEventListener("keydown", (event) => {
        const moves = {
          ArrowLeft: split - SPLIT.step,
          ArrowDown: split - SPLIT.step,
          ArrowRight: split + SPLIT.step,
          ArrowUp: split + SPLIT.step,
          PageDown: split - 2 * SPLIT.step,
          PageUp: split + 2 * SPLIT.step,
          Home: SPLIT.min,
          End: SPLIT.max,
        };
        if (!(event.key in moves)) return;
        event.preventDefault();
        applySplit(moves[event.key], { save: true });
        refreshEditorPreviewLayout();
      });
    }

    // Writers see the source beside the preview unless they chose
    // otherwise; readers see the preview, and the source when they ask.
    function hiddenByDefault() {
      if (!page.diagram?.can_write) return true;
      return prefs.diagram_source_collapsed_by_default === true;
    }

    function setSourcePanelCollapsed(type, hidden) {
      sourceHidden[type] = Boolean(hidden);
      el(type, "pane")?.classList.toggle("source-hidden", sourceHidden[type]);
      const button = el(type, "toggle");
      if (button) {
        if (sourceHidden[type])
          iconLabel(button, "bi-code-slash", "Show source");
        else iconLabel(button, "bi-layout-sidebar-inset", "Hide source");
        button.setAttribute(
          "aria-expanded",
          sourceHidden[type] ? "false" : "true",
        );
      }
      refreshEditorPreviewLayout();
    }

    // Both source panels as the person last left them.
    function refreshSourcePanels() {
      for (const type of TYPES) {
        if (sourceHidden[type] === null && page.diagram)
          sourceHidden[type] = hiddenByDefault();
        setSourcePanelCollapsed(type, Boolean(sourceHidden[type]));
      }
    }

    // -- Binding ----------------------------------------------------------------

    function sourceChanged(type) {
      markEditorChanged();
      if (type === "flowchart") page.flowchartSourceEdited();
      page.renderAccessibility();
      scheduleCheck(type);
    }

    function makeEditor(type) {
      const textarea = el(type, "source");
      if (!textarea) return;
      editors[type] = EDITOR.create(textarea, {
        language: type,
        label:
          type === "sequence" ? "Sequence diagram source" : "Flowchart source",
        onChange: () => sourceChanged(type),
        onCursorLine: () => markCursorInDrawing(type),
        commands: {
          validate: () => validate(type, { showSuccess: true }),
          insert: type === "sequence" ? openSnippetMenu : null,
        },
      });
      el(type, "pane")?.classList.toggle(
        "source-plain-editor",
        !editors[type].codeMirror,
      );
    }

    // The Mermaid source panels and their previews.
    function bindSource() {
      for (const type of TYPES) {
        makeEditor(type);
        const preview = el(type, "preview");
        if (preview) window.MIDENA_VIEWPORT.attach(preview);
        bindDrawingToSource(type);
        bindSplitter(type);
        el(type, "validate")?.addEventListener("click", () =>
          validate(type, { showSuccess: true }),
        );
        el(type, "toggle")?.addEventListener("click", () =>
          setSourcePanelCollapsed(type, !sourceHidden[type]),
        );
        el(type, "copy")?.addEventListener("click", () => copyMarkdown(type));
        el(type, "status")?.addEventListener("click", (event) => {
          const go = event.target.closest?.("[data-source-line]");
          if (!go) return;
          editors[type]?.selectLine(Number(go.dataset.sourceLine));
          editors[type]?.focus();
        });
      }
      applySplit(storedSplit());
      fillSnippetMenu();
      fillHelp();
      $("#sequenceSnippetMenu")?.addEventListener("click", (event) => {
        const button = event.target.closest?.("[data-snippet]");
        if (!button) return;
        showSnippetMenu(false);
        insertSnippet(button.dataset.snippet);
      });
      $("#sequenceHelpBtn")?.addEventListener("click", toggleHelp);
    }

    // Whether the preview shows the last drawing Mermaid could make rather
    // than the source as it is.
    function previewStale(type) {
      return Boolean(stale[type]);
    }

    return Object.freeze({
      activeRenderedSvg,
      bindSource,
      closeLabelEditor,
      drawnFlowchartItem,
      editSource,
      flowchartItemAt,
      flowchartLine,
      flowchartModel,
      openLabelEditor,
      previewStale,
      refreshSourcePanels,
      renderFlowchart,
      renderSequence,
      setSourceReadOnly,
      setSourceText,
      showSourceLine,
      sourceText,
      undoSource,
      validateFlowchartSource,
      validateSequenceSource,
    });
  }

  window.MIDENA_DIAGRAM_SOURCE_SHORTCUTS = SHORTCUTS;
  window.MIDENA_DIAGRAM_SOURCE = Object.freeze({ create });
})();
