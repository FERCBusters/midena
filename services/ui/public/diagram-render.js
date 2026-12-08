// How every view draws a diagram: the editor (pages/diagram.js and its
// modules), the public page and the embed page. Each behaviour that must be
// the same wherever a diagram is shown lives here once: loading the drawing
// libraries, the administrator's diagram theme, Mermaid's configuration,
// finishing a rendered drawing and the read-only view the public and embed
// pages show. It holds no account code, so the pages without a session load
// it too.
//
// Mermaid always runs with securityLevel 'strict' and
// suppressErrorRendering, configured here and nowhere else: a failed render
// throws and leaves nothing in the page. Rendered and stored drawings enter
// the page through MIDENA_VIEWPORT.place, which parses them as XML and keeps
// their styles inside them (rendered-diagram-interactions.js).
(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";

  // --- Libraries -----------------------------------------------------------

  const assetPromises = new Map();

  // Loads a first-party or vendored script once, however often it is asked
  // for; a script the page already names is waited for, not loaded again.
  function loadScriptOnce(src) {
    if (assetPromises.has(src)) return assetPromises.get(src);
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      const promise =
        existing.dataset.loaded === "1"
          ? Promise.resolve()
          : new Promise((resolve, reject) => {
              existing.addEventListener("load", resolve, { once: true });
              existing.addEventListener(
                "error",
                () => reject(new Error(`Failed to load ${src}`)),
                { once: true },
              );
            });
      assetPromises.set(src, promise);
      return promise;
    }
    const promise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => {
        script.dataset.loaded = "1";
        resolve();
      };
      script.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(script);
    });
    assetPromises.set(src, promise);
    return promise;
  }

  async function ensureMermaid() {
    if (!window.mermaid) await loadScriptOnce("/vendor/mermaid/mermaid.min.js");
    if (!window.mermaid)
      throw new Error("Mermaid rendering library is unavailable");
  }

  // The read-only BPMN viewer that zooms and moves (bpmn-js's navigated
  // viewer), for the public and embed pages.
  async function ensureBpmnViewer() {
    if (!window.BpmnJS)
      await loadScriptOnce(
        "/vendor/bpmn-js/bpmn-navigated-viewer.production.min.js",
      );
    if (!window.BpmnJS) throw new Error("BPMN viewer library is unavailable");
  }

  // --- The diagram theme ---------------------------------------------------

  const DEFAULT_DIAGRAM_THEME = Object.freeze({
    bpmn: Object.freeze({
      fill_color: "#ffffff",
      stroke_color: "#344054",
      text_color: "#1f2937",
      connector_color: "#667085",
      border_width: 1.5,
      connector_width: 1.8,
      font_family: "Arial, sans-serif",
      font_size: 14,
    }),
    flowchart: Object.freeze({
      fill_color: "#ffffff",
      stroke_color: "#2563eb",
      text_color: "#111827",
      connector_color: "#64748b",
      border_width: 1.5,
      connector_width: 1.8,
      font_family: "Arial, sans-serif",
      font_size: 14,
    }),
    sequence: Object.freeze({
      fill_color: "#ffffff",
      stroke_color: "#2563eb",
      text_color: "#111827",
      connector_color: "#475467",
      border_width: 1.5,
      connector_width: 1.8,
      font_family: "Arial, sans-serif",
      font_size: 14,
    }),
  });

  // The administrator's theme (diagram_theme as the API returns it) with
  // each value checked and bounded; anything missing or malformed keeps its
  // default.
  function normaliseDiagramTheme(value) {
    const incoming = value && typeof value === "object" ? value : {};
    const out = JSON.parse(JSON.stringify(DEFAULT_DIAGRAM_THEME));
    ["bpmn", "flowchart", "sequence"].forEach((type) => {
      const row =
        incoming[type] && typeof incoming[type] === "object"
          ? incoming[type]
          : {};
      ["fill_color", "stroke_color", "text_color", "connector_color"].forEach(
        (field) => {
          if (/^#[0-9a-fA-F]{6}$/.test(String(row[field] || "")))
            out[type][field] = String(row[field]).toLowerCase();
        },
      );
      ["border_width", "connector_width"].forEach((field) => {
        const n = Number(row[field]);
        if (Number.isFinite(n))
          out[type][field] = Math.min(8, Math.max(0.5, n));
      });
      const fs = Number(row.font_size);
      if (Number.isFinite(fs))
        out[type].font_size = Math.min(28, Math.max(8, fs));
      const family = String(row.font_family || "").trim();
      if (/^[A-Za-z0-9 ,.'"_-]{1,120}$/.test(family))
        out[type].font_family = family;
    });
    return out;
  }

  function setSvgAttrs(node, attrs) {
    if (!node) return;
    Object.entries(attrs).forEach(([key, value]) => {
      node.setAttribute(key, String(value));
      try {
        node.style[key.replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] =
          String(value);
      } catch (_) {
        /* ignore */
      }
    });
  }

  const BOX_SELECTORS = {
    bpmn: ".djs-shape .djs-visual > rect, .djs-shape .djs-visual > circle, .djs-shape .djs-visual > ellipse, .djs-shape .djs-visual > polygon",
    flowchart:
      ".node rect, .node polygon, .node circle, .node ellipse, .node path, rect.label-container, polygon.label-container",
    sequence:
      'rect.actor, rect[class*="actor"], rect[class*="labelBox"], rect[class*="note"], rect[data-midena-label-badge="1"], .actor > rect',
  };

  const CONNECTOR_SELECTORS = {
    bpmn: ".djs-connection .djs-visual > path, .djs-connection .djs-visual > polyline, .djs-connection .djs-visual > line",
    flowchart:
      '.edgePath path, path.flowchart-link, path[class*="flowchart-link"], .edge-thickness-normal, .edge-thickness-thick, .edge-thickness-invisible',
    sequence:
      'line[class*="messageLine"], path[class*="messageLine"], polyline[class*="messageLine"], line[class*="loopLine"], path[class*="loopLine"], polyline[class*="loopLine"]',
  };

  // Mermaid's configuration for `type` in the theme's row for it. The editor
  // may ask Mermaid to lay flowchart labels out as HTML for an export, which
  // converts them back to SVG text before anything is drawn from them.
  function mermaidConfig(row, type, { htmlLabels = false } = {}) {
    const common = {
      startOnLoad: false,
      securityLevel: "strict",
      // A failed render throws and leaves nothing behind in the page.
      suppressErrorRendering: true,
      // What a diagram's own directives and front matter may not change:
      // Mermaid's list, and themeCSS, whose sheet Mermaid would put into the
      // page while it draws, before the drawing is placed and confined.
      secure: [
        "secure",
        "securityLevel",
        "startOnLoad",
        "maxTextSize",
        "suppressErrorRendering",
        "maxEdges",
        "themeCSS",
      ],
      theme: "base",
    };
    if (type === "flowchart")
      return {
        ...common,
        flowchart: {
          htmlLabels,
          nodeSpacing: 70,
          rankSpacing: 90,
          padding: 18,
          wrappingWidth: 240,
        },
        htmlLabels,
        themeVariables: {
          primaryColor: row.fill_color,
          primaryTextColor: row.text_color,
          primaryBorderColor: row.stroke_color,
          lineColor: row.connector_color,
          fontFamily: row.font_family,
          fontSize: `${row.font_size}px`,
        },
      };
    return {
      ...common,
      themeVariables: {
        fontFamily: row.font_family,
        fontSize: `${row.font_size}px`,
        actorBkg: row.fill_color,
        actorBorder: row.stroke_color,
        actorTextColor: row.text_color,
        labelBoxBkgColor: row.fill_color,
        labelBoxBorderColor: row.stroke_color,
        labelTextColor: row.text_color,
        signalColor: row.connector_color,
        signalTextColor: row.text_color,
        noteBkgColor: row.fill_color,
        noteBorderColor: row.stroke_color,
        noteTextColor: row.text_color,
      },
    };
  }

  // A page's diagram theme: `raw` as the API returns it, checked. Each
  // method takes the diagram type ("bpmn", "flowchart" or "sequence").
  function diagramTheme(raw) {
    const theme = normaliseDiagramTheme(raw);
    const row = (type) => theme[type] || theme.bpmn;
    return Object.freeze({
      row,
      // The page's CSS variables for drawings of `type`.
      applyCss(type) {
        const t = row(type);
        const root = document.documentElement;
        root.style.setProperty("--midena-diagram-fill", t.fill_color);
        root.style.setProperty("--midena-diagram-stroke", t.stroke_color);
        root.style.setProperty("--midena-diagram-text", t.text_color);
        root.style.setProperty("--midena-diagram-connector", t.connector_color);
        root.style.setProperty(
          "--midena-diagram-border-width",
          `${t.border_width}px`,
        );
        root.style.setProperty(
          "--midena-diagram-connector-width",
          `${t.connector_width}px`,
        );
        root.style.setProperty("--midena-diagram-font-family", t.font_family);
        root.style.setProperty(
          "--midena-diagram-font-size",
          `${t.font_size}px`,
        );
        document.body.classList.toggle("diagram-theme-bpmn", type === "bpmn");
      },
      // The theme's colours, widths and font on a drawing's own elements.
      applyToSvg(svg, type) {
        if (!svg) return;
        const t = row(type);
        svg.setAttribute("font-family", t.font_family);
        svg.querySelectorAll("text, tspan").forEach((node) =>
          setSvgAttrs(node, {
            fill: t.text_color,
            "font-family": t.font_family,
            "font-size": t.font_size,
          }),
        );
        const boxes = BOX_SELECTORS[type] || BOX_SELECTORS.sequence;
        svg.querySelectorAll(boxes).forEach((node) => {
          if (node.getAttribute("data-midena-svg-bg") === "1") return;
          setSvgAttrs(node, {
            fill: t.fill_color,
            stroke: t.stroke_color,
            "stroke-width": t.border_width,
          });
        });
        if (type === "bpmn") {
          svg
            .querySelectorAll(".djs-shape .djs-visual > path")
            .forEach((node) =>
              setSvgAttrs(node, {
                stroke: t.stroke_color,
                "stroke-width": t.border_width,
              }),
            );
        }
        const connectors =
          CONNECTOR_SELECTORS[type] || CONNECTOR_SELECTORS.bpmn;
        svg.querySelectorAll(connectors).forEach((node) =>
          setSvgAttrs(node, {
            stroke: t.connector_color,
            "stroke-width": t.connector_width,
            fill:
              node.nodeName.toLowerCase() === "path" && type === "bpmn"
                ? "none"
                : node.getAttribute("fill") || "none",
          }),
        );
        svg.querySelectorAll("marker path, marker polygon").forEach((node) =>
          setSvgAttrs(node, {
            fill: t.connector_color,
            stroke: t.connector_color,
          }),
        );
      },
      // Mermaid configured for `type` (only "flowchart" and "sequence"
      // render through Mermaid).
      initMermaid(type, options = {}) {
        window.mermaid.initialize(mermaidConfig(row(type), type, options));
      },
    });
  }

  // --- Finishing a drawing -------------------------------------------------

  function parseSvgLength(value) {
    const match = String(value ?? "").match(/-?\d+(?:\.\d+)?/);
    return match ? Number(match[0]) : 0;
  }

  // The drawing's extent: its viewBox, else its width and height, widened
  // to what it draws where the browser can measure it.
  function svgDimensions(svg) {
    const viewBox = svg?.viewBox?.baseVal;
    let x = Number.isFinite(viewBox?.x) ? viewBox.x : 0;
    let y = Number.isFinite(viewBox?.y) ? viewBox.y : 0;
    let width = Number.isFinite(viewBox?.width) ? viewBox.width : 0;
    let height = Number.isFinite(viewBox?.height) ? viewBox.height : 0;
    if (!width) width = parseSvgLength(svg?.getAttribute("width"));
    if (!height) height = parseSvgLength(svg?.getAttribute("height"));
    try {
      const box = svg?.getBBox?.();
      if (box) {
        width = Math.max(width, box.width || 0);
        height = Math.max(height, box.height || 0);
        if (!Number.isFinite(viewBox?.width) || !viewBox?.width) {
          x = Math.min(x, box.x || 0);
          y = Math.min(y, box.y || 0);
        }
      }
    } catch (_) {
      /* getBBox can fail before layout */
    }
    return {
      x: Number.isFinite(x) ? x : 0,
      y: Number.isFinite(y) ? y : 0,
      width: width > 0 ? width : 1200,
      height: height > 0 ? height : 800,
    };
  }

  // A white rectangle under the whole drawing, so it reads the same on any
  // page background and in exports.
  function ensureWhiteSvgBackground(svg) {
    if (!svg) return;
    const { x, y, width, height } = svgDimensions(svg);
    const ownerDocument = svg.ownerDocument || document;
    let bg = svg.querySelector(':scope > rect[data-midena-svg-bg="1"]');
    if (!bg) {
      bg = ownerDocument.createElementNS(SVG_NS, "rect");
      bg.setAttribute("data-midena-svg-bg", "1");
      svg.insertBefore(bg, svg.firstChild);
    }
    bg.setAttribute("x", String(x));
    bg.setAttribute("y", String(y));
    bg.setAttribute("width", String(width));
    bg.setAttribute("height", String(height));
    bg.setAttribute("fill", "#ffffff");
    bg.setAttribute("stroke", "none");
    bg.setAttribute("pointer-events", "none");
  }

  function boxOf(node) {
    try {
      const box = node.getBBox();
      if (
        !box ||
        !Number.isFinite(box.width) ||
        !Number.isFinite(box.height) ||
        box.width <= 0 ||
        box.height <= 0
      )
        return null;
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    } catch (_) {
      return null;
    }
  }

  function mergeBoxes(boxes) {
    const x1 = Math.min(...boxes.map((box) => box.x));
    const y1 = Math.min(...boxes.map((box) => box.y));
    const x2 = Math.max(...boxes.map((box) => box.x + box.width));
    const y2 = Math.max(...boxes.map((box) => box.y + box.height));
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }

  // A rounded badge behind each sequence message, note and loop label (one
  // behind each run of lines close together), so labels stay readable over
  // the lines they sit on.
  function applySequenceLabelBadges(svg) {
    if (!svg) return;
    svg
      .querySelectorAll('rect[data-midena-label-badge="1"]')
      .forEach((node) => node.remove());
    const candidates = [...svg.querySelectorAll("text")]
      .filter((text) => {
        const classText = `${text.getAttribute("class") || ""} ${text.parentElement?.getAttribute("class") || ""}`;
        return (
          /(messageText|noteText|loopText)/i.test(classText) &&
          String(text.textContent || "").trim()
        );
      })
      .map((text) => {
        const tspans = [...text.querySelectorAll("tspan")];
        const parts =
          tspans.length > 1 ? tspans.map(boxOf).filter(Boolean) : [];
        const bbox = parts.length ? mergeBoxes(parts) : boxOf(text);
        return bbox ? { text, parent: text.parentElement || svg, bbox } : null;
      })
      .filter(Boolean);

    const byParent = new Map();
    candidates.forEach((item) => {
      if (!byParent.has(item.parent)) byParent.set(item.parent, []);
      byParent.get(item.parent).push(item);
    });

    const overlapX = (a, b) =>
      Math.min(a.x + a.width, b.x + b.width) >= Math.max(a.x, b.x) - 16;
    byParent.forEach((items, parent) => {
      const clusters = [];
      items
        .slice()
        .sort((a, b) => a.bbox.y - b.bbox.y || a.bbox.x - b.bbox.x)
        .forEach((item) => {
          const previous = clusters[clusters.length - 1];
          const previousBox = previous
            ? mergeBoxes(previous.map((entry) => entry.bbox))
            : null;
          const gap = previousBox
            ? item.bbox.y - (previousBox.y + previousBox.height)
            : Infinity;
          if (previous && gap <= 14 && overlapX(previousBox, item.bbox))
            previous.push(item);
          else clusters.push([item]);
        });
      clusters.forEach((cluster) => {
        const bbox = mergeBoxes(cluster.map((entry) => entry.bbox));
        const padX = 10;
        const padY = 6;
        const rect = (svg.ownerDocument || document).createElementNS(
          SVG_NS,
          "rect",
        );
        rect.setAttribute("data-midena-label-badge", "1");
        rect.setAttribute("x", String(bbox.x - padX));
        rect.setAttribute("y", String(bbox.y - padY));
        rect.setAttribute("width", String(bbox.width + padX * 2));
        rect.setAttribute("height", String(bbox.height + padY * 2));
        rect.setAttribute("rx", "8");
        rect.setAttribute("ry", "8");
        rect.setAttribute("fill", "#ffffff");
        rect.setAttribute("stroke", "#d7c4f6");
        rect.setAttribute("stroke-width", "1");
        rect.setAttribute("pointer-events", "none");
        parent.insertBefore(rect, cluster[0].text);
      });
    });
  }

  // A placed Mermaid drawing as every view shows it: on white, sequence
  // labels on badges, in the theme's colours.
  function finishMermaidSvg(svg, type, theme) {
    if (!svg) return;
    ensureWhiteSvgBackground(svg);
    if (type === "sequence") applySequenceLabelBadges(svg);
    theme.applyToSvg(svg, type);
  }

  // Renders Mermaid `source` of `type` into `host` (through the viewport,
  // which parses the drawing and keeps its styles to itself) and finishes
  // it. Resolves to the placed drawing (null if Mermaid drew nothing
  // usable) and Mermaid's own markup; rejects when Mermaid refuses the
  // source.
  async function renderMermaid(host, source, type, theme, idPrefix) {
    await ensureMermaid();
    theme.initMermaid(type);
    const renderId = `${idPrefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
    const result = await window.mermaid.render(renderId, source);
    window.MIDENA_VIEWPORT.place(host, result.svg);
    const svg = host.querySelector("svg");
    finishMermaidSvg(svg, type, theme);
    return { svg, markup: result.svg };
  }

  // The drawing saved with a version, placed in `host` and finished; null
  // when it holds no drawing.
  function placeSavedSvg(host, markup, type, theme) {
    if (!String(markup || "").includes("<svg")) return null;
    window.MIDENA_VIEWPORT.place(host, markup);
    const svg = host.querySelector("svg");
    finishMermaidSvg(svg, type, theme);
    return svg;
  }

  // --- Links on drawings ---------------------------------------------------

  // Opens each linked item's first link from the drawing (read-only views).
  function applyRenderedLinks(svg, type, entityLinks) {
    if (!svg || !window.MIDENA_RENDERED?.applySvgInteractions) return;
    window.MIDENA_RENDERED.applySvgInteractions({
      svg,
      diagramType: type,
      links: entityLinks || [],
      selectable: false,
    });
  }

  // A marker and a link label under each linked BPMN element of a bpmn-js
  // modeller or viewer. Returns what it added, so an editor can take it
  // away again.
  function addBpmnLinkOverlays(viewer, entityLinks) {
    const added = { overlayIds: [], elementIds: new Set() };
    const overlays = viewer?.get("overlays");
    const canvas = viewer?.get("canvas");
    const elementRegistry = viewer?.get("elementRegistry");
    if (!overlays || !canvas || !elementRegistry) return added;
    const byElement = new Map();
    (entityLinks || []).forEach((link) => {
      if (!link?.element_id) return;
      if (!byElement.has(link.element_id)) byElement.set(link.element_id, []);
      byElement.get(link.element_id).push(link);
    });
    byElement.forEach((elementLinks, elementId) => {
      const element = elementRegistry.get(elementId);
      if (!element || element.labelTarget) return;
      const primary = elementLinks.find((link) => link.url) || elementLinks[0];
      const label = primary?.label || primary?.entity_ref || "Open link";
      canvas.addMarker(element, "midena-linked-element");
      added.elementIds.add(elementId);
      const html = document.createElement(primary?.url ? "a" : "span");
      html.className = "midena-entity-link-overlay";
      html.textContent =
        elementLinks.length > 1
          ? `${label} +${elementLinks.length - 1}`
          : label;
      html.title = primary?.url ? `Open ${label}` : label;
      if (primary?.url) {
        html.href = window.MIDENA_RENDERED.safeLinkUrl(primary.url) || "#";
        html.target = "_blank";
        html.rel = "noopener noreferrer";
        html.addEventListener("click", (event) => event.stopPropagation());
      }
      added.overlayIds.push(
        overlays.add(elementId, { position: { bottom: -26, left: 0 }, html }),
      );
    });
    return added;
  }

  // --- The public and embed pages ------------------------------------------

  function decodePathPart(value) {
    try {
      return decodeURIComponent(value || "");
    } catch (_) {
      return value || "";
    }
  }

  // The public diagram the page's address names: /embed/<id>/<token>,
  // /public/diagrams/<id>/<token>.html, or ?id=…&token=….
  function publicDiagramRef() {
    const parts = String(window.location.pathname || "")
      .split("/")
      .filter(Boolean);
    let id = "";
    let token = "";
    const embedIndex = parts.indexOf("embed");
    if (embedIndex !== -1) {
      id = parts[embedIndex + 1] || "";
      token = parts[embedIndex + 2] || "";
    }
    const publicIndex = parts.indexOf("public");
    if (!id && publicIndex !== -1 && parts[publicIndex + 1] === "diagrams") {
      id = parts[publicIndex + 2] || "";
      token = parts[publicIndex + 3] || "";
    }
    const params = new URLSearchParams(window.location.search || "");
    id = id || params.get("id") || params.get("diagram") || "";
    token = token || params.get("token") || "";
    return {
      id: decodePathPart(id),
      token: decodePathPart(String(token).replace(/\.html$/i, "")),
    };
  }

  // The public projection of the diagram `ref` names, asked for without
  // credentials: { diagram } or, when refused, { status }.
  async function fetchPublicDiagram(ref) {
    const response = await fetch(
      `/api/v1/public/diagrams/${encodeURIComponent(ref.id)}/${encodeURIComponent(ref.token)}`,
      { credentials: "omit" },
    );
    if (!response.ok) return { status: response.status };
    return { diagram: await response.json() };
  }

  function showRenderFailure(host, message, source) {
    const note = document.createElement("div");
    note.className = "p-3 text-danger";
    note.textContent = message;
    const pre = document.createElement("pre");
    pre.textContent = source;
    host.replaceChildren(note, pre);
  }

  const MERMAID_TYPES = {
    sequence: {
      failure: "Could not render sequence diagram.",
      source: (diagram) =>
        window.MIDENA_MERMAID_SOURCE.sequenceToMermaid(
          diagram.sequence_text ||
            diagram.source_text ||
            diagram.bpmn_xml ||
            "participant User\nparticipant MIDENA\nUser->>MIDENA: Open diagram",
        ),
    },
    flowchart: {
      failure: "Could not render flowchart.",
      source: (diagram) =>
        window.MIDENA_MERMAID_SOURCE.flowchartToMermaid(
          diagram.flowchart_text ||
            diagram.source_text ||
            diagram.bpmn_xml ||
            "",
        ),
    },
  };

  // The read-only view of a public diagram in `host`: the drawing saved
  // with its version where there is one, else Mermaid's rendering of its
  // source; a canvas's saved picture; a BPMN diagram in the navigated
  // viewer. Links open from the drawing. `idPrefix` names the page's
  // Mermaid renders.
  async function showPublicDiagram(host, diagram, { idPrefix }) {
    const type = diagram.diagram_type || "bpmn";
    const theme = diagramTheme(diagram.diagram_theme);
    theme.applyCss(type);
    document.title = `${diagram.name} · MIDENA`;
    document.getElementById("diagramHeader").textContent =
      diagram.header_text || "";
    document.getElementById("diagramFooter").textContent =
      diagram.footer_text || "";
    const links = diagram.entity_links || [];
    if (MERMAID_TYPES[type]) {
      host.classList.add("sequence-embed-canvas");
      window.MIDENA_VIEWPORT.attach(host);
      const source = MERMAID_TYPES[type].source(diagram);
      const saved = placeSavedSvg(host, diagram.svg_xml, type, theme);
      if (saved) {
        applyRenderedLinks(saved, type, links);
        return;
      }
      try {
        const { svg } = await renderMermaid(
          host,
          source,
          type,
          theme,
          idPrefix,
        );
        applyRenderedLinks(svg, type, links);
      } catch (_) {
        showRenderFailure(host, MERMAID_TYPES[type].failure, source);
      }
      return;
    }
    // A canvas shows the picture saved with its version, in its own colours;
    // the canvas editor's library is never loaded here.
    if (type === "canvas") {
      host.classList.add("sequence-embed-canvas");
      window.MIDENA_VIEWPORT.showPicture(
        host,
        diagram.svg_xml,
        "This canvas has no saved picture yet.",
      );
      return;
    }
    await ensureBpmnViewer();
    const viewer = new window.BpmnJS({ container: host });
    window.MIDENA_VIEWPORT.attachBpmn(host, () => viewer.get("canvas"));
    await viewer.importXML(diagram.bpmn_xml);
    viewer.get("canvas").resized?.();
    viewer.get("canvas").zoom("fit-viewport");
    addBpmnLinkOverlays(viewer, links);
  }

  window.MIDENA_DIAGRAM_RENDER = Object.freeze({
    loadScriptOnce,
    ensureMermaid,
    ensureBpmnViewer,
    DEFAULT_DIAGRAM_THEME,
    diagramTheme,
    mermaidConfig,
    parseSvgLength,
    svgDimensions,
    ensureWhiteSvgBackground,
    applySequenceLabelBadges,
    finishMermaidSvg,
    renderMermaid,
    placeSavedSvg,
    applyRenderedLinks,
    addBpmnLinkOverlays,
    publicDiagramRef,
    fetchPublicDiagram,
    showPublicDiagram,
  });
})();
