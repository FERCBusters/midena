// The diagram page's exports: the Export dialog (format; for images the
// scale and, for PNG, a transparent background; a copy of the image to the
// clipboard where the browser allows it; Google Drive as a destination when
// the installation offers it), the source, SVG, PNG, JPG and PDF it makes
// from the rendered diagram, and the embed code the Share dialog offers.
// Downloads keep fixed names; PNG, JPG and PDF are rasterised from the
// filtered SVG, and markup is read through MIDENA_RENDERED.readSvgMarkup.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_EXPORT.create(page) returns the functions the page and
// the other modules call.
(() => {
  // The scales an image may be exported at, and the default.
  const SCALES = [1, 2, 4];
  const DEFAULT_SCALE = 2;
  // The largest image a browser reliably draws: no side longer than this,
  // and no more pixels than MAX_AREA. A larger request is drawn smaller.
  const MAX_SIDE = 16384;
  const MAX_AREA = 2 ** 26;
  const RASTER = new Set(["png", "jpg", "pdf"]);

  // What the source download is called for each type.
  const SOURCE_LABELS = {
    bpmn: "BPMN XML (.bpmn)",
    sequence: "Sequence source (.wsd)",
    flowchart: "Flowchart source (.mmd)",
    canvas: "draw.io file (.drawio)",
  };

  function create(page) {
    const {
      $,
      CANVAS,
      CANVAS_MODEL,
      api,
      applyDiagramThemeToSvgMarkup,
      downloadText,
      ensureWhiteSvgBackground,
      featureOn,
      filename,
      id,
      isBpmn,
      isCanvas,
      isFlowchart,
      isSequence,
      loadScriptOnce,
      normaliseFlowchartSourceForMermaid,
      parseSvgLength,
      placeSvg,
      publicEmbedUrl,
      readSvgMarkup,
      safeHref,
      serialiseSvg,
      sourceExtension,
      svgDimensions,
      toast,
    } = page;

    async function ensureHtml2Canvas() {
      if (!window.html2canvas)
        await loadScriptOnce("/vendor/html2canvas/html2canvas.min.js");
      if (!window.html2canvas)
        throw new Error("Rendered export library is unavailable");
    }

    async function ensureJsPdf() {
      if (!window.jspdf) await loadScriptOnce("/vendor/jspdf/jspdf.umd.min.js");
      if (!window.jspdf?.jsPDF)
        throw new Error("PDF export library is unavailable");
    }

    function forceSequenceConnectorVisibility(svg) {
      if (!svg) return;
      const connectorSelector = [
        'line[class*="messageLine"]',
        'path[class*="messageLine"]',
        'polyline[class*="messageLine"]',
        'line[class*="loopLine"]',
        'path[class*="loopLine"]',
        'polyline[class*="loopLine"]',
      ].join(",");
      svg.querySelectorAll(connectorSelector).forEach((node) => {
        node.setAttribute("stroke", "#212529");
        node.setAttribute(
          "stroke-width",
          node.getAttribute("stroke-width") || "1.5",
        );
        node.setAttribute("fill", "none");
        node.style.stroke = "#212529";
        node.style.strokeWidth = node.getAttribute("stroke-width") || "1.5";
        node.style.fill = "none";
      });
      svg.querySelectorAll("marker path, marker polygon").forEach((node) => {
        node.setAttribute("fill", "#212529");
        node.setAttribute("stroke", "#212529");
        node.style.fill = "#212529";
        node.style.stroke = "#212529";
      });
    }

    function textLinesFromHtmlLabel(node) {
      const lines = [];
      let current = "";
      function flush() {
        const clean = current.replace(/\s+/g, " ").trim();
        if (clean) lines.push(clean);
        current = "";
      }
      function walk(item) {
        if (!item) return;
        if (item.nodeType === Node.TEXT_NODE) {
          current += ` ${item.nodeValue || ""}`;
          return;
        }
        if (item.nodeType !== Node.ELEMENT_NODE) return;
        const name = item.nodeName.toLowerCase();
        if (name === "br") {
          flush();
          return;
        }
        const before = ["div", "p", "li", "tr", "section"].includes(name);
        if (before) flush();
        [...item.childNodes].forEach(walk);
        if (before) flush();
      }
      walk(node);
      flush();
      return lines.length
        ? lines
        : [
            String(node?.textContent || "")
              .replace(/\s+/g, " ")
              .trim(),
          ].filter(Boolean);
    }

    function splitLongWrapToken(token, maxChars) {
      const text = String(token || "");
      if (text.length <= maxChars) return [text];
      const parts = [];
      let current = "";
      [...text].forEach((char) => {
        current += char;
        if (
          current.length >= maxChars ||
          (current.length >= Math.floor(maxChars * 0.55) &&
            /[\/._,;:-]/.test(char))
        ) {
          parts.push(current);
          current = "";
        }
      });
      if (current) parts.push(current);
      return parts.filter(Boolean);
    }

    function wrapSvgTextLine(line, maxChars) {
      const text = String(line || "")
        .replace(/\s+/g, " ")
        .trim();
      if (!text || text.length <= maxChars) return text ? [text] : [];
      const out = [];
      let current = "";
      text
        .split(/\s+/)
        .filter(Boolean)
        .forEach((word) => {
          splitLongWrapToken(word, maxChars).forEach((part, idx) => {
            const separator = idx === 0 && current ? " " : "";
            const candidate = `${current}${separator}${part}`;
            if (!current || candidate.length <= maxChars) {
              current = candidate;
            } else {
              out.push(current.trim());
              current = part;
            }
          });
        });
      if (current) out.push(current.trim());
      return out.length ? out : [text];
    }

    function replaceFlowchartForeignObjects(svg) {
      if (!svg) return;
      const ns = "http://www.w3.org/2000/svg";
      const ownerDocument = svg.ownerDocument || document;
      [...svg.querySelectorAll("foreignObject")].forEach((foreignObject) => {
        const width =
          parseSvgLength(foreignObject.getAttribute("width")) || 160;
        const height =
          parseSvgLength(foreignObject.getAttribute("height")) || 40;
        const x = parseSvgLength(foreignObject.getAttribute("x")) || 0;
        const y = parseSvgLength(foreignObject.getAttribute("y")) || 0;
        const fontSize = 14;
        const lineHeight = 17;
        const maxChars = Math.max(8, Math.floor((width - 16) / 7.2));
        const rawLines = textLinesFromHtmlLabel(foreignObject);
        const lines = rawLines
          .flatMap((line) => wrapSvgTextLine(line, maxChars))
          .slice(0, 12);
        const text = ownerDocument.createElementNS(ns, "text");
        text.setAttribute("x", String(x + width / 2));
        text.setAttribute(
          "y",
          String(y + height / 2 - ((lines.length - 1) * lineHeight) / 2),
        );
        text.setAttribute("text-anchor", "middle");
        text.setAttribute("dominant-baseline", "middle");
        text.setAttribute("font-family", "Arial, sans-serif");
        text.setAttribute("font-size", String(fontSize));
        text.setAttribute("fill", "#333333");
        text.setAttribute("data-midena-converted-label", "1");
        lines.forEach((line, idx) => {
          const tspan = ownerDocument.createElementNS(ns, "tspan");
          tspan.setAttribute("x", String(x + width / 2));
          if (idx > 0) tspan.setAttribute("dy", String(lineHeight));
          tspan.textContent = line;
          text.appendChild(tspan);
        });
        foreignObject.replaceWith(text);
      });
    }

    function styleFlowchartSvgForExport(svg) {
      page.theme.applyToSvg(svg, "flowchart");
    }

    // The drawing's own white background, or none for a transparent image.
    function setSvgBackground(svg, background) {
      if (background) ensureWhiteSvgBackground(svg);
      else
        svg
          .querySelectorAll(':scope > rect[data-midena-svg-bg="1"]')
          .forEach((rect) => rect.remove());
    }

    async function renderFlowchartSvgForExport({ background = true } = {}) {
      const source =
        $("#flowchartSource")?.value ||
        page.diagram?.flowchart_text ||
        page.diagram?.source_text ||
        "";
      const mermaidSource = normaliseFlowchartSourceForMermaid(source);
      if (!window.mermaid) return page.lastFlowchartSvg || "";
      page.theme.initMermaid("flowchart", { htmlLabels: true });
      const renderId = `midena-flowchart-export-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
      const result = await window.mermaid.render(renderId, mermaidSource);
      // Mermaid's HTML labels give the best node sizing/wrapping for flowcharts,
      // but foreignObject taints canvases. Convert them to SVG text before the
      // normal MIDENA export chrome/rasterisation pipeline sees the SVG.
      return (
        readSvgMarkup(result.svg, (svg) => {
          replaceFlowchartForeignObjects(svg);
          setSvgBackground(svg, background);
          styleFlowchartSvgForExport(svg);
          return serialiseSvg(svg);
        }) ?? result.svg
      );
    }

    function svgStringWithBackground(svgMarkup, background = true) {
      return (
        readSvgMarkup(svgMarkup, (svg) => {
          setSvgBackground(svg, background);
          return serialiseSvg(svg);
        }) ?? String(svgMarkup || "")
      );
    }

    function svgStringWithRenderedTargetLinks(svgMarkup, type) {
      if (!window.MIDENA_RENDERED?.applySvgInteractions)
        return String(svgMarkup || "");
      const host = document.createElement("div");
      host.setAttribute("aria-hidden", "true");
      host.style.position = "absolute";
      host.style.left = "-100000px";
      host.style.top = "-100000px";
      host.style.width = "1px";
      host.style.height = "1px";
      host.style.overflow = "hidden";
      host.style.visibility = "hidden";
      host.style.pointerEvents = "none";
      placeSvg(host, String(svgMarkup || ""));
      document.body.appendChild(host);
      try {
        const svg = host.querySelector("svg");
        if (!svg) return String(svgMarkup || "");
        window.MIDENA_RENDERED.applySvgInteractions({
          svg,
          diagramType: type,
          links: page.links,
          comments: [],
          selectable: false,
          openTargetLinks: true,
          inlineStyles: true,
          showLinkPills: false,
        });
        return serialiseSvg(svg);
      } finally {
        host.remove();
      }
    }

    function escapeSvgText(value) {
      return String(value ?? "")
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
    }

    function escapeSvgAttribute(value) {
      return escapeSvgText(value);
    }

    function exportSvgRootAttributes(sourceSvg) {
      // Mermaid scopes its generated CSS to the root SVG id, for example:
      // `#midena-flowchart-... .node rect { ... }`. Export chrome creates a
      // new outer SVG so that MIDENA headers/footers can be added. If that new
      // root drops the original id, the scoped Mermaid CSS no longer matches and
      // browser rasterisation falls back to black fills/strokes. Preserve the
      // non-layout identity/presentation attributes that Mermaid and assistive
      // technologies may rely on, while still replacing width/height/viewBox for
      // the export page size.
      const copied = [];
      const skip = new Set([
        "width",
        "height",
        "viewBox",
        "xmlns",
        "xmlns:xlink",
        "x",
        "y",
      ]);
      [...(sourceSvg?.attributes || [])].forEach((attr) => {
        if (!attr?.name || skip.has(attr.name)) return;
        copied.push(`${attr.name}="${escapeSvgAttribute(attr.value)}"`);
      });
      return copied.length ? ` ${copied.join(" ")}` : "";
    }

    function svgTextBlock(lines, yStart, width) {
      if (!lines.length) return "";
      const tspans = lines
        .map(
          (line, idx) =>
            `<tspan x="${width / 2}" dy="${idx === 0 ? 0 : 18}">${escapeSvgText(line)}</tspan>`,
        )
        .join("");
      return `<text x="${width / 2}" y="${yStart}" text-anchor="middle" font-family="Arial, sans-serif" font-size="13" fill="#495057">${tspans}</text>`;
    }

    function svgExportSupportNode(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
      const name = node.nodeName.toLowerCase();
      return ["defs", "style", "metadata", "title", "desc"].includes(name);
    }

    function svgStringWithExportChrome(svgMarkup, { background = true } = {}) {
      return (
        readSvgMarkup(svgStringWithBackground(svgMarkup, background), (svg) =>
          exportChromeAround(svg, background),
        ) ?? String(svgMarkup || "")
      );
    }

    // The drawing `svg` with the diagram's header and footer, as markup, on
    // a white page unless `background` is false.
    function exportChromeAround(svg, background = true) {
      if (isSequence()) forceSequenceConnectorVisibility(svg);
      const { x, y, width, height } = svgDimensions(svg);
      const headerLines = String(page.diagram?.header_text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const footerLines = String(page.diagram?.footer_text || "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
      const headerHeight = headerLines.length
        ? headerLines.length * 18 + 20
        : 0;
      const footerHeight = footerLines.length
        ? footerLines.length * 18 + 20
        : 0;
      const children = [...svg.childNodes];
      const support = children
        .filter(svgExportSupportNode)
        .map((node) => serialiseSvg(node))
        .join("");
      const content = children
        .filter((node) => !svgExportSupportNode(node))
        .map((node) => serialiseSvg(node))
        .join("");
      const totalHeight = height + headerHeight + footerHeight;
      const headerText = svgTextBlock(headerLines, 18, width);
      const footerText = svgTextBlock(
        footerLines,
        headerHeight + height + 18,
        width,
      );
      const rootAttributes = exportSvgRootAttributes(svg);
      return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"${rootAttributes} width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}">${support}${background ? `<rect x="0" y="0" width="${width}" height="${totalHeight}" fill="#ffffff"/>` : ""}${headerText}<g transform="translate(${-x}, ${headerHeight - y})">${content}</g>${footerText}</svg>`;
    }

    async function exportSvgString(options = {}) {
      if (isSequence()) {
        const svg = svgStringWithRenderedTargetLinks(
          page.lastSequenceSvg || (await page.renderSequence()),
          "sequence",
        );
        return svgStringWithExportChrome(svg, options);
      }
      if (isFlowchart()) {
        const svg = svgStringWithRenderedTargetLinks(
          await renderFlowchartSvgForExport(options),
          "flowchart",
        );
        return svgStringWithExportChrome(svg, options);
      }
      if (isCanvas())
        return svgStringWithExportChrome(CANVAS.exportSvg(), options);
      const { svg } = await page.modeler.saveSVG();
      return svgStringWithExportChrome(
        applyDiagramThemeToSvgMarkup(svg, "bpmn"),
        options,
      );
    }

    // The scale an image of width × height can be drawn at, at most the
    // one asked for: browsers refuse canvases past a certain size.
    function drawableScale(width, height, asked) {
      const side = MAX_SIDE / Math.max(width, height, 1);
      const area = Math.sqrt(MAX_AREA / Math.max(width * height, 1));
      return Math.max(0.1, Math.min(asked, side, area));
    }

    function noteReducedScale(asked, used) {
      if (used < asked)
        toast(
          `The image is too large for ${asked}×, so it is drawn at ${Math.round(used * 100) / 100}×.`,
          "info",
        );
    }

    function diagramContentBounds() {
      if (!page.modeler) return { x: 0, y: 0, width: 1200, height: 800 };
      const registry = page.modeler.get("elementRegistry");
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const includePoint = (point) => {
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y))
          return;
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
      };
      const includeBox = (element) => {
        if (!Number.isFinite(element.x) || !Number.isFinite(element.y)) return;
        const width = Number.isFinite(element.width) ? element.width : 0;
        const height = Number.isFinite(element.height) ? element.height : 0;
        includePoint({ x: element.x, y: element.y });
        includePoint({ x: element.x + width, y: element.y + height });
      };
      registry.getAll().forEach((element) => {
        if (Array.isArray(element.waypoints))
          element.waypoints.forEach(includePoint);
        else includeBox(element);
      });
      if (![minX, minY, maxX, maxY].every(Number.isFinite))
        return { x: 0, y: 0, width: 1200, height: 800 };
      const padding = 160;
      const naturalWidth = Math.ceil(maxX - minX + padding * 2);
      const naturalHeight = Math.ceil(maxY - minY + padding * 2);
      const width = Math.max(900, naturalWidth);
      const height = Math.max(640, naturalHeight);
      return {
        x: Math.floor(minX - padding - Math.max(0, width - naturalWidth) / 2),
        y: Math.floor(minY - padding - Math.max(0, height - naturalHeight) / 2),
        width,
        height,
      };
    }

    function snapshotStyles(element, properties) {
      const snapshot = {};
      properties.forEach((property) => {
        snapshot[property] = element.style[property] || "";
      });
      return snapshot;
    }

    function restoreStyles(element, snapshot) {
      Object.entries(snapshot).forEach(([property, value]) => {
        element.style[property] = value;
      });
    }

    async function canvasFromSvgMarkup(
      svgMarkup,
      { scale: asked = DEFAULT_SCALE, background = true } = {},
    ) {
      const sized = readSvgMarkup(
        svgStringWithBackground(svgMarkup, background),
        (svg) => {
          const size = svgDimensions(svg);
          svg.setAttribute("width", String(size.width));
          svg.setAttribute("height", String(size.height));
          return { ...size, markup: serialiseSvg(svg) };
        },
      );
      if (!sized) throw new Error("Invalid SVG export.");
      const { width, height, markup: finalMarkup } = sized;
      // Use Blob URL instead of data URL to avoid CORS/tainting issues
      const blob = new Blob([finalMarkup], {
        type: "image/svg+xml;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () =>
            reject(new Error("Failed to rasterise SVG export."));
          image.src = url;
        });
        const scale = drawableScale(width, height, asked);
        noteReducedScale(asked, scale);
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(width * scale);
        canvas.height = Math.ceil(height * scale);
        const ctx = canvas.getContext("2d");
        if (background) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, width, height);
        return canvas;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    async function renderedDiagramToCanvas({
      scale: asked = DEFAULT_SCALE,
      background = true,
    } = {}) {
      const target = $(".diagram-card");
      const canvasElement = $("#canvas");
      if (!target) throw new Error("Diagram export area not found");
      await ensureHtml2Canvas();

      const canvas = page.modeler.get("canvas");
      const originalViewbox = canvas.viewbox();
      const bounds = diagramContentBounds();
      const scale = drawableScale(bounds.width, bounds.height, asked);
      noteReducedScale(asked, scale);
      const targetStyles = snapshotStyles(target, [
        "width",
        "height",
        "minHeight",
        "maxWidth",
        "overflow",
      ]);
      const canvasStyles = snapshotStyles(canvasElement, [
        "width",
        "height",
        "minHeight",
      ]);
      try {
        target.style.width = `${bounds.width}px`;
        target.style.height = "auto";
        target.style.minHeight = "0";
        target.style.maxWidth = "none";
        target.style.overflow = "visible";
        canvasElement.style.width = `${bounds.width}px`;
        canvasElement.style.height = `${bounds.height}px`;
        canvasElement.style.minHeight = `${bounds.height}px`;
        canvas.resized?.();
        canvas.viewbox(bounds);
        page.applyAllDecorations();
        await new Promise((resolve) =>
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(resolve),
          ),
        );
        return await window.html2canvas(target, {
          backgroundColor: background ? "#ffffff" : null,
          scale,
          useCORS: true,
          logging: false,
          onclone: (doc) => {
            doc
              .querySelectorAll(
                ".djs-palette, .djs-context-pad, .bjs-powered-by, .midena-comment-overlay",
              )
              .forEach((el) => {
                el.style.display = "none";
              });
            doc.querySelectorAll(".midena-commented-element").forEach((el) => {
              el.classList.remove("midena-commented-element");
            });
            if (!background)
              doc
                .querySelectorAll(".diagram-card, .diagram-canvas")
                .forEach((el) => {
                  el.style.background = "transparent";
                });
          },
        });
      } finally {
        restoreStyles(target, targetStyles);
        restoreStyles(canvasElement, canvasStyles);
        canvas.resized?.();
        canvas.viewbox(originalViewbox);
        page.applyAllDecorations();
      }
    }

    function buildEmbedCode() {
      const url = publicEmbedUrl();
      const title = (page.diagram.name || "MIDENA diagram")
        .replace(/&/g, "&amp;")
        .replace(/"/g, "&quot;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
      return `<iframe src="${url}" title="${title}" width="100%" height="720" style="border:0; width:100%; min-height:720px;" loading="lazy" referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
    }

    // Copies text, through the field that shows it where the browser has
    // no clipboard interface.
    async function copyText(text, field) {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return;
      }
      field.focus();
      field.select();
      if (!document.execCommand("copy"))
        throw new Error("The browser refused to copy.");
    }

    // Saves the export in `fmt` to this device: `scale` and `transparent`
    // shape images (a transparent background is PNG's alone).
    async function exportDiagram(
      fmt,
      { scale = DEFAULT_SCALE, transparent = false } = {},
    ) {
      const effectiveFmt = fmt === "source" ? "bpmn" : fmt;
      if (effectiveFmt === "bpmn") {
        if (isSequence())
          downloadText(
            filename(sourceExtension()),
            $("#sequenceSource").value,
            "text/plain",
          );
        else if (isFlowchart())
          downloadText(
            filename(sourceExtension()),
            $("#flowchartSource").value,
            "text/plain",
          );
        else if (isCanvas())
          downloadText(
            filename(sourceExtension()),
            CANVAS_MODEL.drawioFile(CANVAS.source()),
            "application/xml",
          );
        else {
          const { xml } = await page.modeler.saveXML({ format: true });
          downloadText(filename("bpmn"), xml, "application/xml");
        }
        return;
      }
      if (effectiveFmt === "svg") {
        downloadText(filename("svg"), await exportSvgString(), "image/svg+xml");
        return;
      }
      const { canvas, svgMarkup } = await renderedExportCanvasAndSvg({
        scale,
        background: !(transparent && effectiveFmt === "png"),
      });
      if (effectiveFmt === "png" || effectiveFmt === "jpg") {
        const a = document.createElement("a");
        a.download = filename(effectiveFmt);
        a.href = canvas.toDataURL(
          effectiveFmt === "jpg" ? "image/jpeg" : "image/png",
          0.92,
        );
        a.click();
        return;
      }
      if (effectiveFmt === "pdf") {
        await ensureJsPdf();
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({
          orientation: canvas.width >= canvas.height ? "landscape" : "portrait",
          unit: "px",
          format: [canvas.width, canvas.height],
        });
        pdf.addImage(
          canvas.toDataURL("image/png"),
          "PNG",
          0,
          0,
          canvas.width,
          canvas.height,
        );
        addRenderedPdfLinks(pdf, svgMarkup, canvas);
        pdf.save(filename("pdf"));
      }
    }

    function dataUrlToBase64(dataUrl) {
      return String(dataUrl || "").split(",", 2)[1] || "";
    }

    function blobToBase64(blob) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(dataUrlToBase64(reader.result));
        reader.onerror = () =>
          reject(reader.error || new Error("Failed to read blob"));
        reader.readAsDataURL(blob);
      });
    }

    function textToBase64(text) {
      return btoa(unescape(encodeURIComponent(text || "")));
    }

    function splitSvgNumbers(value) {
      return String(value || "")
        .trim()
        .split(/[\s,]+/)
        .map(Number)
        .filter(Number.isFinite);
    }

    function transformSvgPoint(point, transform) {
      let next = { x: point.x, y: point.y };
      const commands = String(transform || "").matchAll(
        /(matrix|translate)\(([^)]+)\)/g,
      );
      for (const command of commands) {
        const kind = command[1];
        const values = splitSvgNumbers(command[2]);
        if (kind === "translate") {
          next = { x: next.x + (values[0] || 0), y: next.y + (values[1] || 0) };
        } else if (kind === "matrix" && values.length >= 6) {
          const [a, b, c, d, e, f] = values;
          next = {
            x: a * next.x + c * next.y + e,
            y: b * next.x + d * next.y + f,
          };
        }
      }
      return next;
    }

    function transformSvgBox(box, transform) {
      const points = [
        { x: box.x, y: box.y },
        { x: box.x + box.width, y: box.y },
        { x: box.x, y: box.y + box.height },
        { x: box.x + box.width, y: box.y + box.height },
      ].map((point) => transformSvgPoint(point, transform));
      const xs = points.map((point) => point.x);
      const ys = points.map((point) => point.y);
      const x1 = Math.min(...xs);
      const y1 = Math.min(...ys);
      const x2 = Math.max(...xs);
      const y2 = Math.max(...ys);
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    }

    function boxInRootSvgCoordinates(rect, svg) {
      let box = {
        x: parseSvgLength(rect.getAttribute("x")),
        y: parseSvgLength(rect.getAttribute("y")),
        width: parseSvgLength(rect.getAttribute("width")),
        height: parseSvgLength(rect.getAttribute("height")),
      };
      let node = rect.parentElement;
      while (node && node !== svg) {
        box = transformSvgBox(box, node.getAttribute?.("transform") || "");
        node = node.parentElement;
      }
      return box;
    }

    function renderedPdfLinkAnnotations(svgMarkup, canvas) {
      if (!svgMarkup || !canvas) return [];
      return readSvgMarkup(svgMarkup, (svg) => pdfLinksIn(svg, canvas)) || [];
    }

    // Where the drawing's links fall on the rasterised `canvas`.
    function pdfLinksIn(svg, canvas) {
      const width =
        parseSvgLength(svg.getAttribute("width")) ||
        svgDimensions(svg).width ||
        canvas.width;
      const height =
        parseSvgLength(svg.getAttribute("height")) ||
        svgDimensions(svg).height ||
        canvas.height;
      const scaleX = width ? canvas.width / width : 1;
      const scaleY = height ? canvas.height / height : 1;
      return [...svg.querySelectorAll("a[data-midena-rendered-target-link]")]
        .map((anchor) => {
          const url =
            anchor.getAttribute("href") ||
            anchor.getAttributeNS("http://www.w3.org/1999/xlink", "href");
          const rect = anchor.querySelector("rect");
          if (!url || !rect) return null;
          const box = boxInRootSvgCoordinates(rect, svg);
          if (!box.width || !box.height) return null;
          return {
            url,
            x: box.x * scaleX,
            y: box.y * scaleY,
            width: box.width * scaleX,
            height: box.height * scaleY,
          };
        })
        .filter(Boolean);
    }

    function addRenderedPdfLinks(pdf, svgMarkup, canvas) {
      renderedPdfLinkAnnotations(svgMarkup, canvas).forEach((link) => {
        pdf.link(link.x, link.y, link.width, link.height, { url: link.url });
      });
    }

    async function renderedExportCanvasAndSvg(options = {}) {
      if (isBpmn())
        return {
          canvas: await renderedDiagramToCanvas(options),
          svgMarkup: "",
        };
      const svgMarkup = await exportSvgString(options);
      return {
        canvas: await canvasFromSvgMarkup(svgMarkup, options),
        svgMarkup,
      };
    }

    // Source and SVG are taken from the saved version by the server; only the
    // formats the browser draws carry content.
    async function buildDriveExportPayload(
      format,
      { scale = DEFAULT_SCALE, transparent = false } = {},
    ) {
      if (format === "source" || format === "svg") return { format };
      const { canvas, svgMarkup } = await renderedExportCanvasAndSvg({
        scale,
        background: !(transparent && format === "png"),
      });
      if (format === "png" || format === "jpg") {
        const mime = format === "jpg" ? "image/jpeg" : "image/png";
        return {
          format,
          content_base64: dataUrlToBase64(canvas.toDataURL(mime, 0.92)),
        };
      }
      if (format === "pdf") {
        await ensureJsPdf();
        const { jsPDF } = window.jspdf;
        const pdf = new jsPDF({
          orientation: canvas.width >= canvas.height ? "landscape" : "portrait",
          unit: "px",
          format: [canvas.width, canvas.height],
        });
        pdf.addImage(
          canvas.toDataURL("image/png"),
          "PNG",
          0,
          0,
          canvas.width,
          canvas.height,
        );
        addRenderedPdfLinks(pdf, svgMarkup, canvas);
        return {
          format,
          content_base64: await blobToBase64(pdf.output("blob")),
        };
      }
      throw new Error(`Unsupported Google Drive export format: ${format}`);
    }

    async function exportToDrive(format, options) {
      const payload = await buildDriveExportPayload(format, options);
      const result = await api(
        `/api/v1/diagrams/${encodeURIComponent(id)}/export/google-drive`,
        { method: "POST", body: payload },
      );
      const link = safeHref(result?.webViewLink);
      toast(
        link
          ? `Exported to Google Drive: ${result.name || ""}`
          : "Exported to Google Drive.",
        "success",
      );
      if (link) window.open(link, "_blank", "noopener,noreferrer");
    }

    // --- The Export dialog -----------------------------------------------------

    function chosen(name) {
      return document.querySelector(`input[name="${name}"]:checked`)?.value;
    }

    function driveOffered() {
      return featureOn("google_drive_export");
    }

    function clipboardImages() {
      return (
        typeof window.ClipboardItem === "function" &&
        typeof navigator.clipboard?.write === "function"
      );
    }

    // What the dialog asks for: { format, scale, transparent, destination }.
    function exportChoices() {
      const format = chosen("exportFormat") || "svg";
      const scale = Number(chosen("exportScale"));
      return {
        format,
        scale: SCALES.includes(scale) ? scale : DEFAULT_SCALE,
        transparent: format === "png" && $("#exportTransparent").checked,
        destination:
          driveOffered() && chosen("exportDestination") === "drive"
            ? "drive"
            : "device",
      };
    }

    function refreshExportDialog() {
      const { format, destination } = exportChoices();
      $("#exportSourceLabel").textContent =
        SOURCE_LABELS[page.diagramType] || SOURCE_LABELS.bpmn;
      $("#exportRasterOptions").hidden = !RASTER.has(format);
      $("#exportTransparentField").hidden = format !== "png";
      $("#exportDestination").hidden = !driveOffered();
      $("#exportConfirmBtn").textContent =
        destination === "drive" ? "Export to Google Drive" : "Download";
      $("#copyImageBtn").classList.toggle(
        "d-none",
        !clipboardImages() || destination === "drive",
      );
      $("#exportNote").textContent =
        destination === "drive"
          ? "The export is saved to this installation's Google Drive folder, named after the diagram and its version. Source and SVG come from the saved version; save first to export your latest changes."
          : format === "source" || format === "svg"
            ? "Includes changes not yet saved as a version."
            : "";
    }

    function openExport() {
      if (!driveOffered()) $("#exportToDevice").checked = true;
      refreshExportDialog();
      bootstrap.Modal.getOrCreateInstance($("#exportModal")).show();
    }

    async function withBusy(button, task) {
      if (button.disabled) return;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      try {
        await task();
      } finally {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
    }

    async function confirmExport() {
      const { format, destination, ...options } = exportChoices();
      if (destination === "drive") await exportToDrive(format, options);
      else await exportDiagram(format, options);
      bootstrap.Modal.getOrCreateInstance($("#exportModal")).hide();
    }

    function blobFromDataUrl(dataUrl) {
      const [head, data = ""] = String(dataUrl).split(",", 2);
      const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
      return new Blob([bytes], {
        type: /^data:([^;,]+)/.exec(head)?.[1] || "image/png",
      });
    }

    // The diagram as a PNG on the clipboard, at the dialog's scale and
    // background.
    async function copyImage() {
      const { scale } = exportChoices();
      const transparent =
        chosen("exportFormat") === "png" && $("#exportTransparent").checked;
      const png = renderedExportCanvasAndSvg({
        scale,
        background: !transparent,
      }).then(({ canvas }) => blobFromDataUrl(canvas.toDataURL("image/png")));
      await navigator.clipboard.write([
        new window.ClipboardItem({ "image/png": png }),
      ]);
      toast("Image copied.", "success");
    }

    function bindExport() {
      $("#exportBtn").addEventListener("click", openExport);
      $("#exportForm").addEventListener("change", refreshExportDialog);
      $("#exportForm").addEventListener("submit", (ev) => {
        ev.preventDefault();
        withBusy($("#exportConfirmBtn"), confirmExport).catch((err) =>
          toast(err.message, "error"),
        );
      });
      $("#copyImageBtn").addEventListener("click", () =>
        withBusy($("#copyImageBtn"), copyImage).catch((err) =>
          toast(`Could not copy the image: ${err.message || err}`, "error"),
        ),
      );
    }

    return Object.freeze({
      bindExport,
      buildEmbedCode,
      copyText,
      exportDiagram,
      openExport,
      wrapSvgTextLine,
    });
  }

  window.MIDENA_DIAGRAM_EXPORT = Object.freeze({ create });
})();
