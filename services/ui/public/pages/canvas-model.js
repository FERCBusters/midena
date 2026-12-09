// Canvas diagrams in the browser: reading draw.io files, bringing a page to
// the stored form, and writing a maxGraph model back out. No maxGraph code
// runs here, so the new-diagram dialog can import a draw.io file without
// loading the editor.
//
// The stored form is one mxGraphModel page that the API holds to an
// allowlist (services/api/app/services/canvas_xml.py) and refuses anything
// outside. A draw.io file is brought to that form first, and the person is
// told what had to be left out: images and custom shapes become rectangles,
// links, tooltips and custom properties go, formatted (HTML) labels become
// plain text. File content is data throughout: it is parsed as XML into
// documents that run and load nothing, and labels are read as text.
(() => {
  // A compressed draw.io page is inflated up to this size, as much as the
  // API stores; anything larger is refused once the bound is passed.
  const MAX_INFLATED_BYTES = 3 * 1024 * 1024;
  // Files read for import; their pictures are dropped, so a draw.io file
  // can be well over the stored bound and still import.
  const MAX_FILE_BYTES = 16 * 1024 * 1024;
  const MAX_PAGES = 100;
  const MAX_CELLS = 20000;
  const MAX_POINTS = 500;
  const MAX_LABEL_CHARS = 10000;
  const MAX_STYLE_ENTRIES = 60;
  const MAX_DEPTH = 100;
  const MAX_COORDINATE = 10000000;

  // The style allowlist and the cell id rule, as the API holds them
  // (canvas_xml.style_rules(); tests/test_canvas.py checks the two agree).
  const RULES = {
    idPattern: "[A-Za-z0-9_.:-]{1,128}",
    colourPattern: "#(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})|none",
    colourKeys: [
      "fillColor",
      "fontColor",
      "gradientColor",
      "labelBackgroundColor",
      "labelBorderColor",
      "separatorColor",
      "strokeColor",
      "swimlaneFillColor",
    ],
    flagKeys: [
      "absoluteArcSize",
      "bendable",
      "cloneable",
      "curved",
      "dashed",
      "deletable",
      "editable",
      "endFill",
      "entryPerimeter",
      "exitPerimeter",
      "flipH",
      "flipV",
      "foldable",
      "glass",
      "horizontal",
      "movable",
      "noLabel",
      "orthogonalLoop",
      "pointerEvents",
      "resizable",
      "rotatable",
      "rounded",
      "shadow",
      "startFill",
      "swimlaneLine",
    ],
    numberKeys: {
      rotation: [-360, 360],
      opacity: [0, 100],
      fillOpacity: [0, 100],
      strokeOpacity: [0, 100],
      textOpacity: [0, 100],
      strokeWidth: [0, 100],
      fontSize: [1, 400],
      fontStyle: [0, 15],
      spacing: [-10000, 10000],
      spacingTop: [-10000, 10000],
      spacingBottom: [-10000, 10000],
      spacingLeft: [-10000, 10000],
      spacingRight: [-10000, 10000],
      labelPadding: [-10000, 10000],
      margin: [-10000, 10000],
      startSize: [0, 10000],
      endSize: [0, 10000],
      arcSize: [0, 10000],
      jettySize: [0, 10000],
      labelWidth: [0, 100000],
      perimeterSpacing: [-1000, 1000],
      sourcePerimeterSpacing: [-1000, 1000],
      targetPerimeterSpacing: [-1000, 1000],
      exitX: [-10, 10],
      exitY: [-10, 10],
      entryX: [-10, 10],
      entryY: [-10, 10],
      exitDx: [-100000, 100000],
      exitDy: [-100000, 100000],
      entryDx: [-100000, 100000],
      entryDy: [-100000, 100000],
    },
    enumKeys: {
      shape: [
        "rectangle",
        "ellipse",
        "doubleEllipse",
        "rhombus",
        "triangle",
        "hexagon",
        "cylinder",
        "cloud",
        "actor",
        "swimlane",
        "line",
        "arrow",
        "connector",
        "arrowConnector",
      ],
      perimeter: [
        "rectanglePerimeter",
        "ellipsePerimeter",
        "rhombusPerimeter",
        "trianglePerimeter",
        "hexagonPerimeter",
      ],
      edgeStyle: [
        "elbowEdgeStyle",
        "entityRelationEdgeStyle",
        "loopEdgeStyle",
        "manhattanEdgeStyle",
        "orthogonalEdgeStyle",
        "segmentEdgeStyle",
        "sideToSideEdgeStyle",
        "topToBottomEdgeStyle",
      ],
      startArrow: [
        "none",
        "classic",
        "classicThin",
        "block",
        "blockThin",
        "open",
        "openThin",
        "oval",
        "diamond",
        "diamondThin",
      ],
      endArrow: [
        "none",
        "classic",
        "classicThin",
        "block",
        "blockThin",
        "open",
        "openThin",
        "oval",
        "diamond",
        "diamondThin",
      ],
      align: ["left", "center", "right"],
      verticalAlign: ["top", "middle", "bottom"],
      labelPosition: ["left", "center", "right"],
      verticalLabelPosition: ["top", "middle", "bottom"],
      whiteSpace: ["wrap", "nowrap"],
      overflow: ["visible", "hidden", "fill", "width"],
      direction: ["north", "south", "east", "west"],
      gradientDirection: ["north", "south", "east", "west"],
      elbow: ["horizontal", "vertical"],
      textDirection: ["auto", "ltr", "rtl"],
      aspect: ["fixed", "variable"],
    },
    patternKeys: {
      fontFamily: "[A-Za-z0-9 ,_-]{1,100}",
      dashPattern:
        "\\d{1,4}(?:\\.\\d{1,3})?(?: \\d{1,4}(?:\\.\\d{1,3})?){0,15}",
    },
  };

  const whole = (pattern) => new RegExp(`^(?:${pattern})$`);
  const COLOUR = whole(RULES.colourPattern);
  const COLOUR_KEYS = new Set(RULES.colourKeys);
  const FLAG_KEYS = new Set(RULES.flagKeys);
  const ENUMS = Object.fromEntries(
    Object.entries(RULES.enumKeys).map(([key, values]) => [
      key,
      new Set(values),
    ]),
  );
  const PATTERNS = Object.fromEntries(
    Object.entries(RULES.patternKeys).map(([key, pattern]) => [
      key,
      whole(pattern),
    ]),
  );
  const EDGE_SHAPES = new Set(["connector", "arrowConnector"]);
  const ID = new RegExp(`^(?:${RULES.idPattern})$`);
  const NUMBER = /^-?(?:\d{1,8}(?:\.\d{1,12})?|\.\d{1,12})$/;
  const POINT_ROLES = new Set(["sourcePoint", "targetPoint", "offset"]);

  // draw.io's named styles (its styles/default.xml), written out as the
  // keys they stand for, since maxGraph knows none of the names.
  const NAMED_STYLES = {
    text: {
      fillColor: "none",
      strokeColor: "none",
      align: "left",
      verticalAlign: "top",
    },
    edgeLabel: {
      fillColor: "none",
      strokeColor: "none",
      labelBackgroundColor: "#ffffff",
      fontSize: 11,
    },
    label: {
      fontStyle: 1,
      align: "left",
      verticalAlign: "middle",
      spacing: 2,
      spacingLeft: 52,
      rounded: 1,
    },
    swimlane: { shape: "swimlane", fontSize: 12, fontStyle: 1, startSize: 23 },
    group: { verticalAlign: "top", fillColor: "none", strokeColor: "none" },
    ellipse: { shape: "ellipse", perimeter: "ellipsePerimeter" },
    rhombus: { shape: "rhombus", perimeter: "rhombusPerimeter" },
    triangle: { shape: "triangle", perimeter: "trianglePerimeter" },
    hexagon: { shape: "hexagon", perimeter: "hexagonPerimeter" },
    cylinder: { shape: "cylinder" },
    cloud: { shape: "cloud" },
    actor: { shape: "actor" },
    line: { shape: "line", strokeWidth: 4, verticalAlign: "top" },
    arrow: { shape: "arrow" },
  };
  // draw.io's "default" colours in its light theme.
  const DEFAULT_COLOURS = {
    fillColor: "#ffffff",
    strokeColor: "#000000",
    fontColor: "#000000",
    labelBackgroundColor: "#ffffff",
  };
  const NAMED_COLOURS = { white: "#ffffff", black: "#000000" };

  function emptyReport() {
    return {
      cells: 0,
      images: 0,
      shapes: 0,
      links: 0,
      tooltips: 0,
      properties: 0,
      htmlLabels: 0,
      settings: 0,
      droppedCells: 0,
    };
  }

  // A number as the stored form writes it: finite, within bounds, at most
  // six decimals, never in exponent form.
  function formatNumber(value, low = -MAX_COORDINATE, high = MAX_COORDINATE) {
    let n = Number(value);
    if (!Number.isFinite(n)) return null;
    n = Math.min(high, Math.max(low, n));
    const text = String(Math.round(n * 1e6) / 1e6);
    return NUMBER.test(text) ? text : String(Math.round(n));
  }

  // One style value of `key`, as the allowlist keeps it, or null.
  function styleValue(key, raw) {
    const value = String(raw ?? "").trim();
    if (COLOUR_KEYS.has(key)) {
      const colour =
        value === "default"
          ? DEFAULT_COLOURS[key] || "#000000"
          : NAMED_COLOURS[value.toLowerCase()] || value;
      return COLOUR.test(colour) ? colour : null;
    }
    if (FLAG_KEYS.has(key)) {
      if (value === "true") return "1";
      if (value === "false") return "0";
      const n = Number(value);
      return Number.isFinite(n) && value !== "" ? (n ? "1" : "0") : null;
    }
    if (key in RULES.numberKeys) {
      if (value === "" || !Number.isFinite(Number(value))) return null;
      return formatNumber(value, ...RULES.numberKeys[key]);
    }
    if (key in ENUMS) return ENUMS[key].has(value) ? value : null;
    if (key in PATTERNS) return PATTERNS[key].test(value) ? value : null;
    return null;
  }

  // A style object (draw.io's parsed, or a maxGraph cell's) as the stored
  // `key=value;…` text, with what had to go counted in `report`.
  function styleText(entries, isEdge, report = emptyReport()) {
    const out = new Map();
    for (const [key, raw] of entries) {
      const value = styleValue(key, raw);
      if (value === null) {
        report.settings += 1;
        continue;
      }
      out.set(key, value);
    }
    const shape = out.get("shape");
    if (shape && EDGE_SHAPES.has(shape) !== Boolean(isEdge))
      out.delete("shape");
    return [...out]
      .slice(0, MAX_STYLE_ENTRIES)
      .map(([key, value]) => `${key}=${value}`)
      .join(";");
  }

  // draw.io's `name;key=value;…` style text as entries, with named styles
  // written out. What it names that cannot be drawn is counted.
  function drawioStyleEntries(text, report) {
    const entries = [];
    let image = false;
    let shape = null;
    for (const part of String(text || "").split(";")) {
      const item = part.trim();
      if (!item) continue;
      const eq = item.indexOf("=");
      if (eq < 0) {
        if (Object.hasOwn(NAMED_STYLES, item))
          entries.push(...Object.entries(NAMED_STYLES[item]));
        else if (item === "image" || item === "icon") image = true;
        else if (item.startsWith("mxgraph.")) shape = item;
        else report.settings += 1;
        continue;
      }
      const key = item.slice(0, eq);
      const value = item.slice(eq + 1);
      if (key === "html") continue;
      if (/image/i.test(key)) {
        image = true;
        continue;
      }
      if (key === "shape") {
        if (value === "image") image = true;
        else if (!ENUMS.shape.has(value)) shape = value || "custom";
        else entries.push([key, value]);
        continue;
      }
      entries.push([key, value]);
    }
    if (image) report.images += 1;
    else if (shape) report.shapes += 1;
    return entries;
  }

  // An HTML label's text, read through a document that runs and loads
  // nothing; line breaks and blocks become new lines.
  function htmlLabelToText(html) {
    const body = new DOMParser().parseFromString(
      String(html ?? ""),
      "text/html",
    ).body;
    for (const br of body.querySelectorAll("br")) br.replaceWith("\n");
    for (const block of body.querySelectorAll("div,p,li,tr,h1,h2,h3,h4,h5,h6"))
      block.append("\n");
    return body.textContent.replace(/\n+$/, "");
  }

  function parseXml(text, what = "file") {
    const source = String(text ?? "");
    // A declaration naming an external DTD (draw.io's SVG has one) is read
    // as it is, since the DTD is never fetched; an internal subset could
    // declare entities, so a document with one is refused.
    const doctype = source.search(/<!DOCTYPE/i);
    if (doctype >= 0) {
      const subset = source.indexOf("[", doctype);
      const close = source.indexOf(">", doctype);
      if (subset >= 0 && (close < 0 || subset < close))
        throw new Error(
          `This ${what} declares entities, which MIDENA does not read.`,
        );
    }
    const doc = new DOMParser().parseFromString(source, "application/xml");
    if (doc.getElementsByTagName("parsererror").length)
      throw new Error(`This ${what} is not well-formed XML.`);
    return doc.documentElement;
  }

  // Raw DEFLATE, inflated as it streams and abandoned once past the bound.
  // draw.io deflates URI-encoded text, so the bytes are ASCII.
  async function inflateRaw(bytes) {
    const stream = new DecompressionStream("deflate-raw");
    const writer = stream.writable.getWriter();
    writer.write(bytes).catch(() => {});
    writer.close().catch(() => {});
    const reader = stream.readable.getReader();
    const parts = [];
    let total = 0;
    for (;;) {
      let next;
      try {
        next = await reader.read();
      } catch (_) {
        throw new Error("A compressed draw.io page could not be read.");
      }
      if (next.done) break;
      total += next.value.byteLength;
      if (total > MAX_INFLATED_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error(
          `A draw.io page is larger than ${MAX_INFLATED_BYTES / 1048576} MiB once decompressed.`,
        );
      }
      for (let i = 0; i < next.value.length; i += 8192)
        parts.push(String.fromCharCode(...next.value.subarray(i, i + 8192)));
    }
    return parts.join("");
  }

  function base64Bytes(text) {
    let binary;
    try {
      binary = atob(String(text).replace(/\s+/g, ""));
    } catch (_) {
      throw new Error("A draw.io page is neither XML nor its compressed form.");
    }
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // draw.io's compressed page: Base64 of raw DEFLATE of the URI-encoded XML.
  async function decompressPage(text) {
    const inflated = await inflateRaw(base64Bytes(text));
    try {
      return decodeURIComponent(inflated);
    } catch (_) {
      throw new Error("A compressed draw.io page could not be read.");
    }
  }

  function childNamed(element, name) {
    return [...element.children].find((child) => child.nodeName === name);
  }

  // Whether text looks like something draw.io wrote.
  function looksLikeDrawio(text) {
    const head = String(text ?? "").slice(0, 4096);
    return (
      /<mxfile[\s>]/.test(head) ||
      /<mxGraphModel[\s>]/.test(head) ||
      (/<svg[\s>]/.test(head) && /\scontent="/.test(head))
    );
  }

  // The pages of a .drawio or .xml file, a .drawio.svg picture or a bare
  // mxGraphModel: each with its name and a `load()` that gives its model
  // element. Compressed pages are read only when loaded.
  function readPages(text) {
    if (String(text ?? "").length > MAX_FILE_BYTES)
      throw new Error(
        `draw.io files larger than ${MAX_FILE_BYTES / 1048576} MiB cannot be imported.`,
      );
    let root = parseXml(text);
    if (root.localName === "svg") {
      // draw.io keeps the file in the picture's content attribute, as XML
      // or URI-encoded.
      const content = root.getAttribute("content") || "";
      let inner = content;
      if (content.startsWith("%")) {
        try {
          inner = decodeURIComponent(content);
        } catch (_) {
          inner = "";
        }
      }
      if (!inner.startsWith("<"))
        throw new Error("This SVG holds no draw.io diagram.");
      root = parseXml(inner, "picture's diagram");
    }
    if (root.nodeName === "mxGraphModel")
      return [{ name: "Page-1", load: async () => root }];
    if (root.nodeName !== "mxfile")
      throw new Error("This is not a draw.io file.");
    const pages = [...root.children]
      .filter((child) => child.nodeName === "diagram")
      .slice(0, MAX_PAGES)
      .map((page, index) => ({
        name: String(page.getAttribute("name") || `Page-${index + 1}`).slice(
          0,
          120,
        ),
        async load() {
          const plain = childNamed(page, "mxGraphModel");
          const model =
            plain ||
            parseXml(
              await decompressPage(page.textContent.trim()),
              "draw.io page",
            );
          if (model.nodeName !== "mxGraphModel")
            throw new Error("A draw.io page holds no diagram.");
          return model;
        },
      }));
    if (!pages.length) throw new Error("This draw.io file has no pages.");
    return pages;
  }

  function escapeXml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("\t", "&#9;")
      .replaceAll("\n", "&#10;")
      .replaceAll("\r", "&#13;");
  }

  function element(name, attributes, children = "") {
    const attrs = attributes
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([key, value]) => ` ${key}="${escapeXml(value)}"`)
      .join("");
    return children
      ? `<${name}${attrs}>${children}</${name}>`
      : `<${name}${attrs} />`;
  }

  // The stored form of cells: [{ id, parent, value, style, vertex, edge,
  // source, target, connectable, visible, collapsed, geometry }], parents
  // first. Labels are text and escaped as such.
  function writeModel(cells) {
    const body = cells
      .map((cell) => {
        const geo = cell.geometry;
        let geometry = "";
        if (geo) {
          const points = ["sourcePoint", "targetPoint", "offset"]
            .filter((role) => geo[role])
            .map((role) =>
              element("mxPoint", [
                ["x", geo[role].x],
                ["y", geo[role].y],
                ["as", role],
              ]),
            )
            .join("");
          const waypoints = (geo.points || []).length
            ? element(
                "Array",
                [["as", "points"]],
                geo.points
                  .map((p) =>
                    element("mxPoint", [
                      ["x", p.x],
                      ["y", p.y],
                    ]),
                  )
                  .join(""),
              )
            : "";
          geometry = element(
            "mxGeometry",
            [
              ["x", geo.x],
              ["y", geo.y],
              ["width", geo.width],
              ["height", geo.height],
              ["relative", geo.relative ? "1" : null],
              ["as", "geometry"],
            ],
            points + waypoints,
          );
        }
        return element(
          "mxCell",
          [
            ["id", cell.id],
            ["parent", cell.parent],
            ["value", cell.value || null],
            ["style", cell.style || null],
            ["vertex", cell.vertex ? "1" : null],
            ["edge", cell.edge ? "1" : null],
            ["source", cell.source],
            ["target", cell.target],
            ["connectable", cell.connectable],
            ["visible", cell.visible],
            ["collapsed", cell.collapsed],
          ],
          geometry,
        );
      })
      .join("");
    return `<mxGraphModel><root>${body}</root></mxGraphModel>`;
  }

  function emptyModelXml() {
    return writeModel([{ id: "0" }, { id: "1", parent: "0" }]);
  }

  function numberAttr(node, name, nonNegative = false) {
    const raw = node.getAttribute(name);
    if (raw === null) return null;
    const value = formatNumber(raw);
    if (value === null || value === "0") return null;
    return nonNegative && value.startsWith("-") ? null : value;
  }

  function readPoint(node) {
    return { x: numberAttr(node, "x"), y: numberAttr(node, "y") };
  }

  function readGeometry(node) {
    const geo = {
      x: numberAttr(node, "x"),
      y: numberAttr(node, "y"),
      width: numberAttr(node, "width", true),
      height: numberAttr(node, "height", true),
      relative: node.getAttribute("relative") === "1",
      points: [],
    };
    for (const child of node.children) {
      const role = child.getAttribute("as");
      if (child.nodeName === "mxPoint" && POINT_ROLES.has(role))
        geo[role] = readPoint(child);
      else if (child.nodeName === "Array" && role === "points")
        geo.points = [...child.children]
          .filter((p) => p.nodeName === "mxPoint" || p.nodeName === "Object")
          .slice(0, MAX_POINTS)
          .map(readPoint);
    }
    return geo;
  }

  // Cells in an order where each parent comes before its children, from
  // the first cell without a parent; cells that do not reach it (a missing
  // parent, a cycle, nesting too deep) are left out and counted.
  function treeOrder(cells, report) {
    const byId = new Map(cells.map((cell) => [cell.id, cell]));
    const children = new Map();
    let root = null;
    for (const cell of cells) {
      if (cell.parent === null) {
        if (!root) root = cell;
        continue;
      }
      if (!byId.has(cell.parent)) continue;
      if (!children.has(cell.parent)) children.set(cell.parent, []);
      children.get(cell.parent).push(cell);
    }
    if (!root) throw new Error("This draw.io page has no root cell.");
    const ordered = [];
    const stack = [[root, 0]];
    while (stack.length) {
      const [cell, depth] = stack.pop();
      ordered.push(cell);
      if (depth >= MAX_DEPTH) continue;
      const kids = children.get(cell.id) || [];
      for (let i = kids.length - 1; i >= 0; i -= 1)
        stack.push([kids[i], depth + 1]);
    }
    report.droppedCells += cells.length - ordered.length;
    return ordered;
  }

  // One draw.io page brought to the stored form: { xml, report }.
  function normaliseModel(modelElement) {
    const report = emptyReport();
    const rootNode = childNamed(modelElement, "root");
    if (!rootNode) throw new Error("This draw.io page has no root.");
    const nodes = [...rootNode.children];
    if (nodes.length > MAX_CELLS)
      throw new Error(
        `This page has more than ${MAX_CELLS.toLocaleString("en-GB")} cells.`,
      );
    const ids = new Map();
    const taken = new Set();
    let generated = 0;
    const canonicalId = (raw) => {
      if (ID.test(raw) && !taken.has(raw)) return raw;
      let id;
      do {
        generated += 1;
        id = `c${generated}`;
      } while (taken.has(id) || ids.has(id));
      return id;
    };
    const cells = [];
    for (const node of nodes) {
      let wrapper = null;
      let cellNode = node;
      if (node.nodeName === "UserObject" || node.nodeName === "object") {
        wrapper = node;
        cellNode = childNamed(node, "mxCell");
        if (!cellNode) {
          report.droppedCells += 1;
          continue;
        }
      } else if (node.nodeName !== "mxCell") {
        report.droppedCells += 1;
        continue;
      }
      const rawId = (wrapper || cellNode).getAttribute("id");
      if (rawId === null || ids.has(rawId)) {
        report.droppedCells += 1;
        continue;
      }
      const id = canonicalId(rawId);
      ids.set(rawId, id);
      taken.add(id);
      const isEdge = cellNode.getAttribute("edge") === "1";
      const isVertex = !isEdge && cellNode.getAttribute("vertex") === "1";
      const rawStyle = cellNode.getAttribute("style") || "";
      const html = /(?:^|;)\s*html=1\s*(?:;|$)/.test(rawStyle);
      let label = wrapper
        ? wrapper.getAttribute("label")
        : cellNode.getAttribute("value");
      if (label && html) {
        label = htmlLabelToText(label);
        report.htmlLabels += 1;
      }
      if (wrapper) {
        if (wrapper.getAttribute("link")) report.links += 1;
        if (wrapper.getAttribute("tooltip")) report.tooltips += 1;
        const known = new Set(["id", "label", "link", "tooltip"]);
        if ([...wrapper.attributes].some((a) => !known.has(a.name)))
          report.properties += 1;
      } else if (cellNode.getAttribute("tooltip")) report.tooltips += 1;
      const flag = (name) => {
        const v = cellNode.getAttribute(name);
        return v === "0" || v === "1" ? v : null;
      };
      const geometryNode = childNamed(cellNode, "mxGeometry");
      cells.push({
        rawParent: cellNode.getAttribute("parent"),
        rawSource: isEdge ? cellNode.getAttribute("source") : null,
        rawTarget: isEdge ? cellNode.getAttribute("target") : null,
        id,
        parent: null,
        value: label ? String(label).slice(0, MAX_LABEL_CHARS) : null,
        style: styleText(drawioStyleEntries(rawStyle, report), isEdge, report),
        vertex: isVertex,
        edge: isEdge,
        connectable: flag("connectable"),
        visible: flag("visible"),
        collapsed: flag("collapsed"),
        geometry: geometryNode ? readGeometry(geometryNode) : null,
      });
    }
    for (const cell of cells) {
      cell.parent =
        cell.rawParent === null ? null : (ids.get(cell.rawParent) ?? "");
    }
    const ordered = treeOrder(cells, report);
    // The model's root is plain; a page needs at least one layer.
    const root = ordered[0];
    Object.assign(root, {
      vertex: false,
      edge: false,
      style: "",
      value: null,
      geometry: null,
    });
    if (!ordered.some((cell) => cell.parent === root.id))
      ordered.push({ id: canonicalId("1"), parent: root.id });
    const kept = new Set(ordered.map((cell) => cell.id));
    for (const cell of ordered) {
      for (const [raw, key] of [
        ["rawSource", "source"],
        ["rawTarget", "target"],
      ]) {
        const id = cell[raw] === null ? null : ids.get(cell[raw]);
        cell[key] = id && kept.has(id) && id !== root.id ? id : null;
      }
    }
    report.cells = ordered.length;
    return { xml: writeModel(ordered), report };
  }

  function plural(count, one, many) {
    return `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;
  }

  function joinList(items) {
    if (items.length < 2) return items.join("");
    return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
  }

  // What an import left out, in a sentence or two; empty when nothing was.
  function reportText(report) {
    const sentences = [];
    const replaced = [];
    if (report.images) replaced.push(plural(report.images, "image", "images"));
    if (report.shapes)
      replaced.push(plural(report.shapes, "custom shape", "custom shapes"));
    if (replaced.length)
      sentences.push(
        `${joinList(replaced)} ${report.images + report.shapes === 1 ? "was" : "were"} replaced with rectangles.`,
      );
    const removed = [];
    if (report.links) removed.push(plural(report.links, "link", "links"));
    if (report.tooltips)
      removed.push(plural(report.tooltips, "tooltip", "tooltips"));
    if (report.properties)
      removed.push(
        plural(
          report.properties,
          "set of custom properties",
          "sets of custom properties",
        ),
      );
    const removedCount = report.links + report.tooltips + report.properties;
    if (removed.length)
      sentences.push(
        `${joinList(removed)} ${removedCount === 1 ? "was" : "were"} removed.`,
      );
    if (report.htmlLabels)
      sentences.push(
        `${plural(report.htmlLabels, "formatted label", "formatted labels")} became plain text.`,
      );
    if (report.droppedCells)
      sentences.push(
        `${plural(report.droppedCells, "cell", "cells")} that did not belong to the page's tree ${report.droppedCells === 1 ? "was" : "were"} left out.`,
      );
    if (report.settings)
      sentences.push(
        `${plural(report.settings, "style setting", "style settings")} MIDENA does not draw ${report.settings === 1 ? "was" : "were"} left out.`,
      );
    return sentences.join(" ");
  }

  // A maxGraph data model in the stored form. Only allowlisted style keys
  // and values leave; labels are written as text.
  function modelToMxXml(model) {
    const cells = [];
    const point = (p) => ({ x: formatNumber(p.x), y: formatNumber(p.y) });
    const visit = (cell, depth) => {
      const isEdge = cell.isEdge();
      const geo = cell.getGeometry();
      const parent = cell.getParent();
      const value = cell.getValue();
      const source = isEdge ? cell.getTerminal(true) : null;
      const target = isEdge ? cell.getTerminal(false) : null;
      const nonZero = (n) => {
        const text = formatNumber(n);
        return text === null || text === "0" ? null : text;
      };
      cells.push({
        id: String(cell.getId()),
        parent: parent ? String(parent.getId()) : null,
        value:
          typeof value === "string" || typeof value === "number"
            ? String(value).slice(0, MAX_LABEL_CHARS)
            : null,
        style: styleText(
          Object.entries(cell.getStyle() || {}).filter(
            ([key, v]) => key !== "baseStyleNames" && typeof v !== "object",
          ),
          isEdge,
        ),
        vertex: cell.isVertex(),
        edge: isEdge,
        source: source ? String(source.getId()) : null,
        target: target ? String(target.getId()) : null,
        connectable:
          cell.isVertex() && cell.isConnectable() === false ? "0" : null,
        visible: cell.isVisible() === false ? "0" : null,
        collapsed: cell.isCollapsed() ? "1" : null,
        geometry: geo
          ? {
              x: nonZero(geo.x),
              y: nonZero(geo.y),
              width: geo.width > 0 ? nonZero(geo.width) : null,
              height: geo.height > 0 ? nonZero(geo.height) : null,
              relative: Boolean(geo.relative),
              sourcePoint: geo.sourcePoint ? point(geo.sourcePoint) : null,
              targetPoint: geo.targetPoint ? point(geo.targetPoint) : null,
              offset:
                geo.offset && (geo.offset.x || geo.offset.y)
                  ? point(geo.offset)
                  : null,
              points: (geo.points || []).slice(0, MAX_POINTS).map(point),
            }
          : null,
      });
      if (depth >= MAX_DEPTH) return;
      for (let i = 0; i < cell.getChildCount(); i += 1)
        visit(cell.getChildAt(i), depth + 1);
    };
    visit(model.getRoot(), 0);
    return writeModel(cells);
  }

  // A stored canvas as a draw.io file: its one page, uncompressed.
  function drawioFile(modelXml) {
    return `<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="MIDENA"><diagram id="midena-page-1" name="Page-1">${modelXml}</diagram></mxfile>\n`;
  }

  // Whether an id is one the server accepts for a cell (canvas_xml._ID).
  function validId(value) {
    return typeof value === "string" && ID.test(value);
  }

  window.MIDENA_CANVAS_MODEL = Object.freeze({
    RULES,
    validId,
    MAX_INFLATED_BYTES,
    MAX_FILE_BYTES,
    looksLikeDrawio,
    readPages,
    normaliseModel,
    reportText,
    modelToMxXml,
    drawioFile,
    emptyModelXml,
    htmlLabelToText,
    styleText,
    decompressPage,
  });
})();
