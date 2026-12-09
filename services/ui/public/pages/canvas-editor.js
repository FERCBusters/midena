// The canvas editor: free-layout drawing with maxGraph (window.MaxGraph,
// public/vendor/maxgraph/maxgraph.min.js, which the diagram page loads only
// when a canvas diagram opens). The page (pages/diagram.js) opens it with a
// canvas's stored model and asks it for the model and a picture when it
// saves; pages/canvas-model.js reads and writes the stored form.
//
// Labels are plain text everywhere: every graph is made by `createGraph`,
// which switches HTML labels and tooltips off for good, so a label such as
// <img onerror=…> is drawn as those characters; the in-place editor takes
// plain text only. Only the stored, server-checked form is ever loaded into
// a graph. The editor draws nothing from outside the model: maxGraph's
// tooltips, pop-up menus and image bundles are not part of it.
//
// Mouse and keys: drag a shape from the palette, or click it to add it in
// the middle of the view. Holding the left button down on empty canvas and
// dragging moves the view; the wheel zooms around the pointer; Shift or Alt
// with a drag selects an area. Drag from the middle of a shape to another to
// connect them. Double-click (or F2) edits a label. Delete removes, Ctrl+Z
// undoes, Ctrl+Shift+Z or Ctrl+Y redoes, Ctrl+C, Ctrl+X and Ctrl+V copy, cut
// and paste, Ctrl+D duplicates, Ctrl+A selects everything and the arrow keys
// nudge the selection.
(() => {
  const GRID = 10;
  const SVG_NS = "http://www.w3.org/2000/svg";
  const MODEL = window.MIDENA_CANVAS_MODEL;

  // The built-in shapes the palette offers, as maxGraph style objects.
  const PALETTE = [
    ["rectangle", "Rectangle", "bi-square", {}, 120, 60],
    [
      "rounded",
      "Rounded rectangle",
      "bi-app",
      { rounded: 1, whiteSpace: "wrap" },
      120,
      60,
    ],
    [
      "ellipse",
      "Ellipse",
      "bi-circle",
      { shape: "ellipse", perimeter: "ellipsePerimeter", whiteSpace: "wrap" },
      110,
      70,
    ],
    [
      "decision",
      "Decision",
      "bi-diamond",
      { shape: "rhombus", perimeter: "rhombusPerimeter", whiteSpace: "wrap" },
      110,
      80,
    ],
    ["cylinder", "Cylinder", "bi-database", { shape: "cylinder" }, 70, 90],
    [
      "hexagon",
      "Hexagon",
      "bi-hexagon",
      { shape: "hexagon", perimeter: "hexagonPerimeter" },
      110,
      70,
    ],
    [
      "triangle",
      "Triangle",
      "bi-triangle",
      { shape: "triangle", perimeter: "trianglePerimeter" },
      70,
      80,
    ],
    ["cloud", "Cloud", "bi-cloud", { shape: "cloud" }, 120, 80],
    ["actor", "Actor", "bi-person", { shape: "actor" }, 40, 70],
    [
      "text",
      "Text",
      "bi-fonts",
      {
        fillColor: "none",
        strokeColor: "none",
        align: "left",
        verticalAlign: "top",
        whiteSpace: "wrap",
      },
      120,
      40,
      "Text",
    ],
    [
      "container",
      "Container",
      "bi-window",
      { shape: "swimlane", startSize: 26, fontStyle: 1 },
      240,
      160,
      "Container",
    ],
  ].map(([id, label, icon, style, width, height, value = ""]) => ({
    id,
    label,
    icon,
    style,
    width,
    height,
    value,
  }));

  // Labels as plain text, and nothing evaluated: the settings every graph
  // gets, and the one place they are made.
  function configureGraph(graph) {
    graph.setHtmlLabels(false);
    graph.isHtmlLabel = () => false;
    graph.setTooltips(false);
    graph.getView().setAllowEval(false);
    // Folding would fetch maxGraph's expand and collapse pictures.
    graph.foldingEnabled = false;
    keepIdsValid(graph.getDataModel());
    return graph;
  }

  // Every cell in the model has an id the server accepts. maxGraph makes an
  // id only for a cell whose id is null, so a cell added with any other id it
  // cannot store keeps it: its ConnectionHandler adds each connector drawn by
  // dragging with the id "" (ConnectionHandler.insertEdge), which the server
  // then refuses on save. Such a cell gets a fresh id as it is added.
  function keepIdsValid(model) {
    const cellAdded = model.cellAdded.bind(model);
    model.cellAdded = (cell) => {
      if (cell && cell.getId() != null && !MODEL.validId(cell.getId()))
        cell.setId(null);
      return cellAdded(cell);
    };
  }

  const editorClasses = new WeakMap();

  // The in-place label editor: plain text only, whatever is pasted or
  // dropped into it.
  function plainTextEditor(mg) {
    if (editorClasses.has(mg)) return editorClasses.get(mg);
    class PlainTextCellEditor extends mg.CellEditorHandler {
      init() {
        super.init();
        const field = this.textarea;
        try {
          field.contentEditable = "plaintext-only";
        } catch (_) {
          /* engines without it keep "true"; paste and drop are filtered */
        }
        field.addEventListener("paste", (event) => {
          event.preventDefault();
          const text = event.clipboardData?.getData("text/plain") || "";
          const selection = field.ownerDocument.getSelection();
          if (!selection?.rangeCount || !field.contains(selection.anchorNode))
            return;
          const range = selection.getRangeAt(0);
          range.deleteContents();
          const node = field.ownerDocument.createTextNode(text);
          range.insertNode(node);
          range.setStartAfter(node);
          range.collapse(true);
          selection.removeAllRanges();
          selection.addRange(range);
        });
        field.addEventListener("drop", (event) => event.preventDefault());
      }
    }
    editorClasses.set(mg, PlainTextCellEditor);
    return PlainTextCellEditor;
  }

  // Every maxGraph graph the application makes.
  function createGraph(mg, container, plugins) {
    return configureGraph(new mg.Graph(container, undefined, plugins));
  }

  function library() {
    const mg = window.MaxGraph;
    if (!mg?.Graph) throw new Error("The canvas library is unavailable.");
    return mg;
  }

  // A picture of the drawing for the saved version: plain SVG, labels as
  // <text>, never foreignObject or a style sheet.
  function exportSvg(mg, graph, border = 10) {
    const view = graph.getView();
    const scale = view.scale;
    const bounds = graph.getGraphBounds();
    const doc = document.implementation.createDocument(SVG_NS, "svg", null);
    const root = doc.documentElement;
    const width = Math.max(1, Math.ceil(bounds.width / scale + 2 * border));
    const height = Math.max(1, Math.ceil(bounds.height / scale + 2 * border));
    root.setAttribute("width", String(width));
    root.setAttribute("height", String(height));
    root.setAttribute("viewBox", `0 0 ${width} ${height}`);
    const background = doc.createElementNS(SVG_NS, "rect");
    for (const [name, value] of [
      ["width", width],
      ["height", height],
      ["fill", "#ffffff"],
    ])
      background.setAttribute(name, String(value));
    root.appendChild(background);
    const group = doc.createElementNS(SVG_NS, "g");
    root.appendChild(group);
    const canvas = new mg.SvgCanvas2D(group, false);
    canvas.foEnabled = false;
    canvas.pointerEvents = false;
    canvas.translate(
      Math.floor(border - bounds.x / scale),
      Math.floor(border - bounds.y / scale),
    );
    canvas.scale(1 / scale);
    new mg.ImageExport().drawState(
      view.getState(graph.getDataModel().getRoot()),
      canvas,
    );
    return new XMLSerializer().serializeToString(root);
  }

  const $ = (id) => document.getElementById(id);
  const isFormField = (node) =>
    Boolean(
      node?.closest?.("input, textarea, select, [contenteditable]") &&
      !node.closest(".mxCellEditor"),
    );

  let current = null;
  let viewport = null;
  let controlsBound = false;

  function selected() {
    return current ? current.graph.getSelectionCells() : [];
  }

  function setStyle(key, value) {
    const cells = selected();
    if (!current || !cells.length) return;
    current.graph.setCellStyles(key, value, cells);
  }

  // The properties panel shows the first selected cell's label and style.
  function showProperties() {
    const panel = $("canvasProperties");
    if (!panel || !current) return;
    const cells = selected();
    const cell = cells[0];
    panel.classList.toggle("d-none", !cell || current.readOnly);
    $("canvasPropertiesEmpty")?.classList.toggle(
      "d-none",
      Boolean(cell) || current.readOnly,
    );
    if (!cell) return;
    const style = cell.getStyle() || {};
    const value = cell.getValue();
    $("canvasLabelInput").value =
      typeof value === "string" || typeof value === "number"
        ? String(value)
        : "";
    $("canvasLabelInput").disabled = cells.length !== 1;
    const colour = (key, fallback) => {
      const v = String(style[key] ?? "");
      return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : fallback;
    };
    $("canvasFillInput").value = colour("fillColor", "#ffffff");
    $("canvasFillNoneInput").checked = style.fillColor === "none";
    $("canvasStrokeInput").value = colour("strokeColor", "#000000");
    $("canvasFontColourInput").value = colour("fontColor", "#000000");
    $("canvasFontSizeInput").value = String(
      Number(style.fontSize) || (cell.isEdge() ? 11 : 12),
    );
    $("canvasRoundedInput").checked = Boolean(Number(style.rounded));
    $("canvasDashedInput").checked = Boolean(Number(style.dashed));
    $("canvasEdgeStyleInput").value =
      style.edgeStyle === "orthogonalEdgeStyle" ? "orthogonal" : "straight";
    $("canvasEdgeProperties")?.classList.toggle("d-none", !cell.isEdge());
  }

  function insertShape(item, x, y, target) {
    const { graph } = current;
    let cell;
    graph.batchUpdate(() => {
      cell = graph.insertVertex({
        parent: graph.getDefaultParent(),
        value: item.value,
        position: [graph.snap(x), graph.snap(y)],
        size: [item.width, item.height],
        style: { ...item.style },
      });
      if (target && target !== cell && graph.isValidDropTarget(target, [cell]))
        graph.moveCells([cell], 0, 0, false, target);
    });
    graph.setSelectionCell(cell);
    return cell;
  }

  // The middle of what the view shows, in drawing units.
  function viewCentre(item) {
    const { graph, container } = current;
    const view = graph.getView();
    const rect = container.getBoundingClientRect();
    const width = rect.width || container.clientWidth || 800;
    const height = rect.height || container.clientHeight || 500;
    return [
      width / 2 / view.scale - view.translate.x - item.width / 2,
      height / 2 / view.scale - view.translate.y - item.height / 2,
    ];
  }

  function runAction(action) {
    if (!current) return;
    const { graph, undoManager, mg } = current;
    const editing = !current.readOnly;
    const actions = {
      undo: () => undoManager.undo(),
      redo: () => undoManager.redo(),
      delete: () =>
        graph.removeCells(graph.getDeletableCells(selected()), true),
      duplicate: () => {
        const clones = graph.moveCells(selected(), GRID * 2, GRID * 2, true);
        if (clones?.length) graph.setSelectionCells(clones);
      },
      copy: () => mg.Clipboard.copy(graph),
      cut: () => mg.Clipboard.cut(graph, selected()),
      paste: () => mg.Clipboard.paste(graph),
      selectAll: () => graph.selectAll(),
      edit: () => {
        const cell = graph.getSelectionCell();
        if (cell) graph.startEditingAtCell(cell);
      },
    };
    if (editing || action === "selectAll") actions[action]?.();
  }

  function nudge(dx, dy) {
    if (!current || current.readOnly) return;
    const cells = current.graph.getMovableCells(selected());
    if (cells.length) current.graph.moveCells(cells, dx, dy);
  }

  // The palette and the panel are the page's own markup, bound once; each
  // acts on the editor open now.
  function bindControls() {
    if (controlsBound) return;
    controlsBound = true;
    const palette = $("canvasPalette");
    if (palette && !palette.children.length) {
      for (const item of PALETTE) {
        const control = document.createElement("button");
        control.type = "button";
        control.className =
          "btn btn-sm btn-outline-secondary canvas-palette-item";
        control.dataset.canvasShape = item.id;
        control.title = `${item.label}: click to add, or drag onto the canvas`;
        control.setAttribute("aria-label", `Add ${item.label.toLowerCase()}`);
        const glyph = document.createElement("i");
        glyph.className = `bi ${item.icon}`;
        glyph.setAttribute("aria-hidden", "true");
        const text = document.createElement("span");
        text.textContent = item.label;
        control.append(glyph, text);
        control.addEventListener("click", () => {
          if (!current || current.readOnly) return;
          const [x, y] = viewCentre(item);
          insertShape(item, x, y, null);
        });
        palette.append(control);
      }
    }
    document
      .querySelectorAll("[data-canvas-action]")
      .forEach((control) =>
        control.addEventListener("click", () =>
          runAction(control.dataset.canvasAction),
        ),
      );
    $("canvasLabelInput")?.addEventListener("change", (event) => {
      const cells = selected();
      if (!current || cells.length !== 1) return;
      current.graph.cellLabelChanged(cells[0], event.target.value, false);
    });
    const colourControl = (id, key) =>
      $(id)?.addEventListener("change", (event) =>
        setStyle(key, event.target.value),
      );
    colourControl("canvasFillInput", "fillColor");
    colourControl("canvasStrokeInput", "strokeColor");
    colourControl("canvasFontColourInput", "fontColor");
    $("canvasFillNoneInput")?.addEventListener("change", (event) =>
      setStyle(
        "fillColor",
        event.target.checked ? "none" : $("canvasFillInput").value,
      ),
    );
    $("canvasFontSizeInput")?.addEventListener("change", (event) => {
      const size = Math.round(Number(event.target.value));
      if (Number.isFinite(size))
        setStyle("fontSize", Math.min(96, Math.max(6, size)));
    });
    $("canvasRoundedInput")?.addEventListener("change", (event) =>
      setStyle("rounded", event.target.checked ? 1 : 0),
    );
    $("canvasDashedInput")?.addEventListener("change", (event) =>
      setStyle("dashed", event.target.checked ? 1 : 0),
    );
    $("canvasEdgeStyleInput")?.addEventListener("change", (event) =>
      setStyle(
        "edgeStyle",
        event.target.value === "orthogonal" ? "orthogonalEdgeStyle" : null,
      ),
    );
  }

  // The view: the wheel, the zoom buttons and the keys of the frame, as the
  // other diagrams have them (diagram-viewport.js).
  function zoomTo(graph, scale, px, py) {
    const view = graph.getView();
    const s = view.scale;
    const gx = px / s - view.translate.x;
    const gy = py / s - view.translate.y;
    view.scaleAndTranslate(scale, px / scale - gx, py / scale - gy);
  }

  function attachViewport(frame) {
    if (viewport) return;
    viewport = window.MIDENA_VIEWPORT.attachView(frame, () => {
      if (!current) return null;
      const { graph } = current;
      return {
        scale: () => graph.getView().scale,
        zoomTo: (scale, px, py) => zoomTo(graph, scale, px, py),
        fit: () => {
          if (!graph.container.offsetWidth) return;
          if (graph.getDefaultParent().getChildCount())
            graph.getPlugin("fit").fit({ border: 2 * GRID });
          else graph.getView().scaleAndTranslate(1, GRID * 2, GRID * 2);
        },
        actual: () => {
          const rect = frame.getBoundingClientRect();
          zoomTo(graph, 1, (rect.width || 0) / 2, (rect.height || 0) / 2);
        },
      };
    });
  }

  // The grid drawn behind the drawing follows its scale and position.
  function showGrid(graph, container) {
    const view = graph.getView();
    const step = GRID * view.scale;
    container.style.backgroundSize = `${step}px ${step}px`;
    container.style.backgroundPosition = `${view.translate.x * view.scale}px ${view.translate.y * view.scale}px`;
  }

  function build(frame, container, { readOnly, onChange }) {
    const mg = library();
    const graph = createGraph(mg, container, [
      plainTextEditor(mg),
      mg.SelectionCellsHandler,
      mg.ConnectionHandler,
      mg.SelectionHandler,
      mg.PanningHandler,
      mg.RubberBandHandler,
      mg.FitPlugin,
    ]);
    graph.setGridEnabled(true);
    graph.setGridSize(GRID);
    graph.setPanning(true);
    graph.setConnectable(true);
    graph.setAllowDanglingEdges(false);
    graph.setDisconnectOnMove(false);
    graph.setDropEnabled(true);
    graph.setSplitEnabled(false);
    graph.centerZoom = false;
    mg.InternalEvent.disableContextMenu(container);
    Object.assign(graph.getStylesheet().getDefaultVertexStyle(), {
      fillColor: "#ffffff",
      strokeColor: "#000000",
      fontColor: "#000000",
      fontFamily: "Helvetica",
      fontSize: 12,
    });
    Object.assign(graph.getStylesheet().getDefaultEdgeStyle(), {
      strokeColor: "#000000",
      fontColor: "#000000",
      endArrow: "classic",
      labelBackgroundColor: "#ffffff",
      fontSize: 11,
    });
    graph.getPlugin("fit").maxFitScale = 2;
    graph.getPlugin("SelectionHandler").guidesEnabled = true;
    const connections = graph.getPlugin("ConnectionHandler");
    connections.createTarget = false;
    // New connectors take the style chosen in the toolbar.
    const insertEdge = connections.insertEdge.bind(connections);
    connections.insertEdge = (parent, id, value, source, target, style) =>
      insertEdge(parent, id, value, source, target, {
        ...style,
        ...($("canvasOrthogonalInput")?.checked
          ? { edgeStyle: "orthogonalEdgeStyle" }
          : {}),
      });
    // Holding the left button down on empty canvas and dragging moves the
    // view; with Shift or Alt the drag selects an area instead.
    const panning = graph.getPlugin("PanningHandler");
    panning.useLeftButtonForPanning = true;
    panning.isPanningTrigger = (me) => {
      const event = me.getEvent();
      if (event.button === 2) return true;
      return (
        !me.getState() && event.button === 0 && !event.shiftKey && !event.altKey
      );
    };

    const undoManager = new mg.UndoManager();
    const remember = (_sender, event) =>
      undoManager.undoableEditHappened(event.getProperty("edit"));
    graph.getDataModel().addListener(mg.InternalEvent.UNDO, remember);
    graph.getView().addListener(mg.InternalEvent.UNDO, remember);
    graph.getDataModel().addListener(mg.InternalEvent.CHANGE, () => onChange());
    graph
      .getSelectionModel()
      .addListener(mg.InternalEvent.CHANGE, () => showProperties());
    const viewChanged = () => {
      showGrid(graph, container);
      viewport?.refresh();
    };
    for (const name of ["SCALE", "TRANSLATE", "SCALE_AND_TRANSLATE"])
      graph.getView().addListener(mg.InternalEvent[name], viewChanged);

    const keys = new mg.KeyHandler(graph);
    keys.isControlDown = (event) => event.ctrlKey || event.metaKey;
    // Keys reach the editor from anywhere in its frame (which takes the
    // focus when clicked) apart from form fields.
    const isGraphEvent = keys.isGraphEvent.bind(keys);
    keys.isGraphEvent = (event) => {
      const source = event.target;
      if (isFormField(source)) return isGraphEvent(event);
      return isGraphEvent(event) || frame.contains(source);
    };
    const act = (name) => () => runAction(name);
    keys.bindKey(46, act("delete"));
    keys.bindKey(8, act("delete"));
    keys.bindKey(113, act("edit"));
    keys.bindKey(37, () => nudge(-GRID, 0));
    keys.bindKey(38, () => nudge(0, -GRID));
    keys.bindKey(39, () => nudge(GRID, 0));
    keys.bindKey(40, () => nudge(0, GRID));
    keys.bindControlKey(90, act("undo"));
    keys.bindControlShiftKey(90, act("redo"));
    keys.bindControlKey(89, act("redo"));
    keys.bindControlKey(65, act("selectAll"));
    keys.bindControlKey(67, act("copy"));
    keys.bindControlKey(88, act("cut"));
    keys.bindControlKey(86, act("paste"));
    keys.bindControlKey(68, act("duplicate"));

    const editor = {
      mg,
      graph,
      container,
      frame,
      keys,
      undoManager,
      readOnly: false,
    };
    // Palette entries drag onto the canvas, into a container when dropped
    // on one.
    editor.dragSources = [
      ...document.querySelectorAll("[data-canvas-shape]"),
    ].map((control) => {
      const item = PALETTE.find((p) => p.id === control.dataset.canvasShape);
      return mg.gestureUtils.makeDraggable(
        control,
        graph,
        (_graph, _event, target, x, y) => {
          if (!current?.readOnly) insertShape(item, x, y, target);
        },
        null,
        0,
        0,
        true,
        false,
        true,
      );
    });
    showGrid(graph, container);
    setReadOnlyOn(editor, readOnly);
    return editor;
  }

  function setReadOnlyOn(editor, readOnly) {
    editor.readOnly = Boolean(readOnly);
    const { graph } = editor;
    graph.setCellsLocked(editor.readOnly);
    graph.setCellsEditable(!editor.readOnly);
    graph.setConnectable(!editor.readOnly);
    graph.setDropEnabled(!editor.readOnly);
    graph.getPlugin("RubberBandHandler").setEnabled(!editor.readOnly);
    $("canvasPane")?.classList.toggle("canvas-read-only", editor.readOnly);
    showProperties();
  }

  // Load stored canvas XML into the editor open now.
  function load(xml) {
    const { graph, mg, undoManager } = current;
    graph.getDataModel().clear();
    new mg.ModelXmlSerializer(graph.getDataModel()).import(
      String(xml || MODEL.emptyModelXml()),
    );
    undoManager.clear();
    graph.clearSelection();
    showProperties();
  }

  // Open the editor in the page's canvas pane with `xml`, the stored form.
  // A new editor, or new content (`fit`), is shown whole; reloading the
  // version just saved keeps the view the person chose.
  function open(
    xml,
    { readOnly = false, onChange = () => {}, fit = true } = {},
  ) {
    const frame = $("canvasFrame");
    const container = $("canvasGraph");
    if (!frame || !container) throw new Error("The canvas pane is missing.");
    bindControls();
    const fresh = !current;
    if (fresh) {
      current = build(frame, container, { readOnly, onChange });
      attachViewport(frame);
    } else {
      setReadOnlyOn(current, readOnly);
    }
    load(xml);
    if (fresh || fit) window.requestAnimationFrame?.(() => viewport?.fit());
    return api;
  }

  function close() {
    if (!current) return;
    const editor = current;
    current = null;
    try {
      editor.dragSources.forEach((source) => source.destroy?.());
      editor.keys.onDestroy();
      editor.graph.destroy();
    } catch (_) {
      /* best effort */
    }
    editor.container.replaceChildren();
  }

  const api = Object.freeze({
    PALETTE,
    configureGraph,
    createGraph,
    open,
    close,
    isOpen: () => Boolean(current),
    graph: () => current?.graph || null,
    setReadOnly: (readOnly) => current && setReadOnlyOn(current, readOnly),
    source: () =>
      current
        ? MODEL.modelToMxXml(current.graph.getDataModel())
        : MODEL.emptyModelXml(),
    exportSvg: () => (current ? exportSvg(current.mg, current.graph) : ""),
    insert: (id) => {
      const item = PALETTE.find((p) => p.id === id);
      if (!current || !item || current.readOnly) return null;
      const [x, y] = viewCentre(item);
      return insertShape(item, x, y, null);
    },
    run: runAction,
  });

  window.MIDENA_CANVAS = api;
})();
