(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const XLINK_NS = "http://www.w3.org/1999/xlink";

  function cleanText(value) {
    return String(value ?? "")
      .replace(/\s+/g, " ")
      .trim();
  }

  function hashString(value) {
    let hash = 0;
    const text = String(value ?? "");
    for (let idx = 0; idx < text.length; idx += 1) {
      hash = (hash << 5) - hash + text.charCodeAt(idx);
      hash |= 0;
    }
    return Math.abs(hash).toString(36);
  }

  function makeElementId(prefix, value) {
    const clean = cleanText(value) || "item";
    const id = `${prefix}:${clean}`;
    if (id.length <= 240) return id;
    return `${prefix}:${clean.slice(0, 190)}:${hashString(clean)}`;
  }

  function truncate(value, maxLength = 28) {
    const text = cleanText(value);
    return text.length > maxLength
      ? `${text.slice(0, Math.max(1, maxLength - 1))}…`
      : text;
  }

  function rootSvgFor(element) {
    if (!element) return null;
    if (String(element.nodeName || "").toLowerCase() === "svg") return element;
    return element.ownerSVGElement || null;
  }

  function matrixRelativeToSvg(element, svg) {
    if (!element || !svg || element === svg) return null;
    try {
      const elementCtm = element.getScreenCTM?.();
      const svgCtm = svg.getScreenCTM?.();
      if (!elementCtm || !svgCtm) return null;
      return svgCtm.inverse().multiply(elementCtm);
    } catch (_) {
      return null;
    }
  }

  function transformPoint(svg, matrix, x, y) {
    const point = svg.createSVGPoint();
    point.x = x;
    point.y = y;
    return point.matrixTransform(matrix);
  }

  function transformBoxToSvgCoords(box, element, svg) {
    const matrix = matrixRelativeToSvg(element, svg);
    if (!matrix) return box;
    try {
      const corners = [
        transformPoint(svg, matrix, box.x, box.y),
        transformPoint(svg, matrix, box.x + box.width, box.y),
        transformPoint(svg, matrix, box.x, box.y + box.height),
        transformPoint(svg, matrix, box.x + box.width, box.y + box.height),
      ];
      const xs = corners.map((point) => point.x);
      const ys = corners.map((point) => point.y);
      const x1 = Math.min(...xs);
      const y1 = Math.min(...ys);
      const x2 = Math.max(...xs);
      const y2 = Math.max(...ys);
      return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    } catch (_) {
      return box;
    }
  }

  function svgBox(element) {
    if (!element?.getBBox) return null;
    try {
      const box = element.getBBox();
      if (
        !box ||
        !Number.isFinite(box.x) ||
        !Number.isFinite(box.y) ||
        !Number.isFinite(box.width) ||
        !Number.isFinite(box.height) ||
        box.width <= 0 ||
        box.height <= 0
      )
        return null;
      const rawBox = {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
      };
      const svg = rootSvgFor(element);
      return svg ? transformBoxToSvgCoords(rawBox, element, svg) : rawBox;
    } catch (_) {
      return null;
    }
  }

  function paddedBox(box, padX = 0, padY = padX) {
    if (!box) return null;
    return {
      x: box.x - padX,
      y: box.y - padY,
      width: box.width + padX * 2,
      height: box.height + padY * 2,
    };
  }

  function mergeBoxes(a, b) {
    if (!a) return b;
    if (!b) return a;
    const x1 = Math.min(a.x, b.x);
    const y1 = Math.min(a.y, b.y);
    const x2 = Math.max(a.x + a.width, b.x + b.width);
    const y2 = Math.max(a.y + a.height, b.y + b.height);
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  }

  // `node` is the drawn element the target was found from (the first, when
  // several share it), so an editor can tell what it stands for.
  function addTarget(targets, id, label, box, kind = "item", node = null) {
    if (!id || !box || box.width <= 0 || box.height <= 0) return;
    const existing = targets.get(id) || {
      id,
      label: cleanText(label) || id,
      kind,
      boxes: [],
      node,
    };
    existing.label = existing.label || cleanText(label) || id;
    existing.kind = existing.kind || kind;
    existing.boxes.push(box);
    targets.set(id, existing);
  }

  function nodeText(node) {
    return cleanText(node?.textContent || "");
  }

  function elementClassText(element) {
    return `${element?.getAttribute?.("class") || ""} ${element?.parentElement?.getAttribute?.("class") || ""}`;
  }

  function closestUsefulGroup(node, svg, maxWidth = 520, maxHeight = 180) {
    const ownBox = svgBox(node);
    let current = node?.parentElement;
    while (current && current !== svg) {
      if (String(current.nodeName || "").toLowerCase() === "g") {
        const groupBox = svgBox(current);
        if (
          groupBox &&
          (!ownBox ||
            (groupBox.width >= ownBox.width &&
              groupBox.height >= ownBox.height &&
              groupBox.width <= Math.max(maxWidth, ownBox.width + 220) &&
              groupBox.height <= Math.max(maxHeight, ownBox.height + 100)))
        )
          return current;
      }
      current = current.parentElement;
    }
    return node;
  }

  function actorBoxForText(text, svg) {
    const textBox = svgBox(text);
    if (!textBox) return null;
    const cx = textBox.x + textBox.width / 2;
    const cy = textBox.y + textBox.height / 2;
    let best = null;
    let bestDistance = Infinity;
    [...svg.querySelectorAll("rect")]
      .filter((rect) => /\bactor\b/i.test(elementClassText(rect)))
      .forEach((rect) => {
        const rectBox = svgBox(rect);
        if (!rectBox) return;
        const insideX =
          cx >= rectBox.x - 24 && cx <= rectBox.x + rectBox.width + 24;
        const nearY =
          cy >= rectBox.y - 24 && cy <= rectBox.y + rectBox.height + 24;
        if (!insideX || !nearY) return;
        const rcx = rectBox.x + rectBox.width / 2;
        const rcy = rectBox.y + rectBox.height / 2;
        const distance = Math.abs(cx - rcx) + Math.abs(cy - rcy);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = mergeBoxes(rectBox, textBox);
        }
      });
    return best || textBox;
  }

  // The render ids MIDENA gives Mermaid (diagram-render.js renderMermaid,
  // pages/diagram-export.js): a prefix and two numbers.
  const MIDENA_RENDER_ID = /^midena-flowchart-(?:export-)?\d+-\d+-/;
  const FLOWCHART_PREFIX = "flowchart-";

  // The flowchart node a drawn node group stands for, from the group's id:
  // Mermaid writes "<render id>-flowchart-<node id>-<n>", or
  // "flowchart-<node id>-<n>" without a render id. The render id changes
  // with every drawing, so it is never part of the node's id. Null when the
  // id is not a node's. The one reading of these ids: links and comments
  // are attached by it, and the source editor finds a node's line by it.
  function flowchartNodeId(domId) {
    let id = String(domId || "");
    const render = MIDENA_RENDER_ID.exec(id);
    if (render) id = id.slice(render[0].length);
    else {
      // Another renderer's id: up to its last "flowchart-".
      const at = id.lastIndexOf(FLOWCHART_PREFIX);
      if (at < 0) return null;
      id = id.slice(at);
    }
    if (!id.startsWith(FLOWCHART_PREFIX)) return null;
    return id.slice(FLOWCHART_PREFIX.length).replace(/-\d+$/u, "") || null;
  }

  function flowchartNodeRef(group, index, label) {
    let raw =
      cleanText(group.getAttribute("data-id") || "") ||
      flowchartNodeId(cleanText(group.getAttribute("id") || "")) ||
      cleanText(group.getAttribute("id") || "").replace(/-\d+$/u, "");
    if (!raw || /^subGraph\d+$/iu.test(raw)) raw = label || `node ${index + 1}`;
    return raw;
  }

  // The items a drawing offers to link and comment on, in drawing order:
  // { id, label, kind, node }. The id is what links and comments are
  // attached to: a flowchart node by its identifier, a sequence participant
  // by its label, and a sequence message, note or loop label by its place
  // among them and its text. Ids need no layout, so a saved drawing that is
  // never shown is read the same way (drawingElementIds).
  function flowchartItems(svg) {
    return [...svg.querySelectorAll("g.node")]
      .filter(
        (node) => !node.closest('[data-midena-rendered-overlay-layer="1"]'),
      )
      .map((node, index) => {
        const label = nodeText(node) || `Node ${index + 1}`;
        return {
          id: makeElementId("flowchart", flowchartNodeRef(node, index, label)),
          label,
          kind: "flowchart node",
          node,
        };
      });
  }

  function sequenceItems(svg) {
    const texts = [...svg.querySelectorAll("text")].filter(nodeText);
    const participants = texts
      .filter((text) => /\bactor\b/i.test(elementClassText(text)))
      .map((text) => ({
        id: makeElementId("sequence:participant", nodeText(text)),
        label: nodeText(text),
        kind: "participant",
        node: text,
      }));
    const messages = texts
      .filter((text) =>
        /(messageText|noteText|loopText)/i.test(elementClassText(text)),
      )
      .map((text, index) => ({
        id: makeElementId("sequence:message", `${index + 1}:${nodeText(text)}`),
        label: nodeText(text),
        kind: "message",
        node: text,
      }));
    return [...participants, ...messages];
  }

  function drawingItems(svg, diagramType) {
    return diagramType === "flowchart"
      ? flowchartItems(svg)
      : sequenceItems(svg);
  }

  // Where each item is drawn, in the drawing's own coordinates.
  function itemBox(item, svg) {
    if (item.kind === "flowchart node")
      return paddedBox(svgBox(item.node), 4, 4);
    if (item.kind === "participant") {
      const group = closestUsefulGroup(item.node, svg, 420, 120);
      return paddedBox(
        actorBoxForText(item.node, svg) || svgBox(group) || svgBox(item.node),
        8,
        6,
      );
    }
    const group = closestUsefulGroup(item.node, svg, 640, 180);
    const textBox = svgBox(item.node);
    const groupBox = svgBox(group);
    return paddedBox(
      groupBox &&
        textBox &&
        groupBox.width <= Math.max(640, textBox.width + 260)
        ? groupBox
        : textBox,
      10,
      7,
    );
  }

  function discoverTargets(svg, diagramType) {
    const targets = new Map();
    if (!svg) return targets;
    for (const item of drawingItems(svg, diagramType))
      addTarget(
        targets,
        item.id,
        item.label,
        itemBox(item, svg),
        item.kind,
        item.node,
      );
    return targets;
  }

  // The ids of the items a drawing's markup offers (a saved drawing, say),
  // read without placing it in the page; null when the markup is not an SVG
  // drawing.
  function drawingElementIds(markup, diagramType) {
    return readSvgMarkup(
      markup,
      (svg) => new Set(drawingItems(svg, diagramType).map((item) => item.id)),
    );
  }

  function groupByElement(items) {
    const grouped = new Map();
    (items || []).forEach((item) => {
      if (!item?.element_id) return;
      if (!grouped.has(item.element_id)) grouped.set(item.element_id, []);
      grouped.get(item.element_id).push(item);
    });
    return grouped;
  }

  function svgEl(name, attrs = {}) {
    const node = document.createElementNS(SVG_NS, name);
    Object.entries(attrs).forEach(([key, value]) => {
      if (value === undefined || value === null) return;
      node.setAttribute(key, String(value));
    });
    return node;
  }

  function appendTitle(node, value) {
    const text = cleanText(value);
    if (!node || !text) return;
    const title = svgEl("title");
    title.textContent = text;
    node.appendChild(title);
  }

  function primaryLinkFor(elementLinks) {
    return (elementLinks || []).find((link) => link?.url) || null;
  }

  function labelForLink(link) {
    return link?.label || link?.entity_ref || "Open link";
  }

  function setAnchorTarget(anchor, rawUrl) {
    const url = safeLinkUrl(rawUrl);
    if (!anchor || !url) return;
    anchor.setAttribute("href", url);
    anchor.setAttributeNS(XLINK_NS, "xlink:href", url);
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
    anchor.addEventListener?.("click", (event) => event.stopPropagation());
  }

  function drawLinkPill(layer, target, box, elementLinks) {
    if (!elementLinks?.length) return;
    const primary = primaryLinkFor(elementLinks) || elementLinks[0];
    const rawLabel = labelForLink(primary);
    const label =
      elementLinks.length > 1
        ? `${truncate(rawLabel, 22)} +${elementLinks.length - 1}`
        : truncate(rawLabel, 26);
    const pillWidth = Math.max(54, Math.min(220, label.length * 7.3 + 24));
    const pillHeight = 20;
    const x = box.x;
    const y = box.y + box.height + 7;
    const anchor = svgEl(primary?.url ? "a" : "g");
    if (primary?.url) setAnchorTarget(anchor, primary.url);
    anchor.setAttribute("class", "midena-rendered-link-pill");
    appendTitle(anchor, primary?.url ? `Open ${rawLabel}` : rawLabel);
    anchor.appendChild(
      svgEl("rect", {
        x,
        y,
        width: pillWidth,
        height: pillHeight,
        rx: 10,
        ry: 10,
      }),
    );
    const text = svgEl("text", { x: x + 10, y: y + 14 });
    text.textContent = `${label} ↗`;
    anchor.appendChild(text);
    layer.appendChild(anchor);
  }

  function drawCommentPill(
    layer,
    target,
    box,
    elementComments,
    onCommentClick,
  ) {
    if (!elementComments?.length) return;
    const count = elementComments.length;
    const label = count > 1 ? `💬 ${count}` : "💬";
    const width = count > 1 ? 34 : 24;
    const height = 20;
    const x = box.x + box.width - width + 2;
    const y = box.y - height - 4;
    const group = svgEl("g", {
      class: "midena-rendered-comment-pill",
      tabindex: "0",
      role: "button",
    });
    appendTitle(
      group,
      elementComments
        .slice(0, 4)
        .map(
          (comment) => `${comment.username || "user"}: ${comment.body || ""}`,
        )
        .join("\n"),
    );
    group.appendChild(svgEl("rect", { x, y, width, height, rx: 8, ry: 8 }));
    const text = svgEl("text", {
      x: x + width / 2,
      y: y + 14,
      "text-anchor": "middle",
    });
    text.textContent = label;
    group.appendChild(text);
    group.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onCommentClick?.(elementComments[0], target);
    });
    group.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onCommentClick?.(elementComments[0], target);
    });
    layer.appendChild(group);
  }

  function drawTargetHitbox(layer, target, box, flags, onSelect) {
    const hit = svgEl("rect", {
      class: [
        "midena-rendered-target-hit",
        flags.selected ? "selected" : "",
        flags.linked ? "linked" : "",
        flags.commented ? "commented" : "",
        flags.linkUrl ? "link-anchor" : "",
      ]
        .filter(Boolean)
        .join(" "),
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      rx: 8,
      ry: 8,
      tabindex: "0",
      role: flags.linkUrl ? "link" : "button",
      "data-midena-rendered-target": target.id,
      "pointer-events": "all",
    });

    if (flags.inlineStyle) {
      const fill = flags.linkUrl
        ? "rgba(111, 66, 193, 0.01)"
        : "rgba(111, 66, 193, 0.025)";
      const stroke =
        flags.selected || flags.linked
          ? "#6f42c1"
          : flags.commented
            ? "#b58100"
            : "transparent";
      hit.setAttribute("fill", fill);
      hit.setAttribute("stroke", stroke);
      hit.setAttribute("stroke-width", "2");
      hit.setAttribute("stroke-dasharray", "6 4");
      hit.setAttribute(
        "style",
        `cursor:pointer;pointer-events:all;fill:${fill};stroke:${stroke};stroke-width:2;stroke-dasharray:6 4;`,
      );
    }

    if (flags.linkUrl) {
      const anchor = svgEl("a", {
        class: "midena-rendered-target-link",
        "data-midena-rendered-target-link": target.id,
      });
      setAnchorTarget(anchor, flags.linkUrl);
      appendTitle(anchor, `Open ${flags.linkLabel || target.label}`);
      anchor.appendChild(hit);
      layer.appendChild(anchor);
      return;
    }

    appendTitle(hit, `Select ${target.label}`);
    hit.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      onSelect?.(target.id, target);
    });
    hit.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      onSelect?.(target.id, target);
    });
    layer.appendChild(hit);
  }

  function removeOverlayLayers(svg) {
    svg
      ?.querySelectorAll?.('[data-midena-rendered-overlay-layer="1"]')
      ?.forEach((node) => node.remove());
  }

  function applySvgInteractions(options = {}) {
    const svg = options.svg;
    if (!svg) return new Map();
    removeOverlayLayers(svg);
    const targets = discoverTargets(svg, options.diagramType || "sequence");
    const linkMap = groupByElement(options.links || []);
    const commentMap = groupByElement(
      (options.comments || []).filter((comment) => !comment.is_resolved),
    );
    if (!targets.size) return targets;
    const selectable = options.selectable !== false;
    const openTargetLinks = options.openTargetLinks === true || !selectable;
    const inlineStyles = options.inlineStyles === true;
    const showLinkPills = options.showLinkPills !== false;
    const layer = svgEl("g", {
      "data-midena-rendered-overlay-layer": "1",
      class: "midena-rendered-overlay-layer",
    });
    svg.appendChild(layer);
    targets.forEach((target) => {
      const elementLinks = linkMap.get(target.id) || [];
      const elementComments = commentMap.get(target.id) || [];
      const primaryLink = primaryLinkFor(elementLinks);
      target.boxes.forEach((rawBox, index) => {
        const box = paddedBox(rawBox, 2, 2);
        const linkUrl =
          openTargetLinks && primaryLink?.url ? primaryLink.url : "";
        const linkLabel = primaryLink ? labelForLink(primaryLink) : "";
        if (selectable || linkUrl) {
          drawTargetHitbox(
            layer,
            target,
            box,
            {
              selected: options.selectedElementId === target.id,
              linked: Boolean(elementLinks.length),
              commented: Boolean(elementComments.length),
              linkUrl,
              linkLabel,
              inlineStyle: inlineStyles,
            },
            options.onSelect,
          );
        } else if (elementLinks.length || elementComments.length) {
          const marker = svgEl("rect", {
            class: [
              "midena-rendered-target-hit",
              elementLinks.length ? "linked" : "",
              elementComments.length ? "commented" : "",
            ]
              .filter(Boolean)
              .join(" "),
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            rx: 8,
            ry: 8,
            "pointer-events": "none",
          });
          if (inlineStyles) {
            const stroke = elementLinks.length ? "#6f42c1" : "#b58100";
            marker.setAttribute("fill", "rgba(111, 66, 193, 0.025)");
            marker.setAttribute("stroke", stroke);
            marker.setAttribute("stroke-width", "2");
            marker.setAttribute("stroke-dasharray", "6 4");
            marker.setAttribute(
              "style",
              `pointer-events:none;fill:rgba(111, 66, 193, 0.025);stroke:${stroke};stroke-width:2;stroke-dasharray:6 4;`,
            );
          }
          marker.style.pointerEvents = "none";
          layer.appendChild(marker);
        }
        drawCommentPill(
          layer,
          target,
          box,
          elementComments,
          options.onCommentClick,
        );
        if (showLinkPills && (index === 0 || target.kind !== "participant"))
          drawLinkPill(layer, target, box, elementLinks);
      });
    });
    return targets;
  }

  // The address to link to, or "" when it is not safe to link: http(s)
  // addresses and same-site paths pass; script, data and protocol-relative
  // addresses, backslashes and control characters do not. The same rule as
  // app.js's safeHref, for the public pages that load no app.js.
  function safeLinkUrl(url) {
    const raw = String(url ?? "").trim();
    if (!raw) return "";
    if (/^(?:javascript|data|vbscript):/i.test(raw)) return "";
    if (raw.startsWith("//")) return "";
    if (/[\\\u0000-\u001f\u007f]/.test(raw)) return "";
    if (raw.startsWith("/")) return raw;
    try {
      const u = new URL(raw);
      if (u.protocol === "http:" || u.protocol === "https:") return u.href;
    } catch (_) {
      // not an absolute address
    }
    return "";
  }

  // Elements that can run script, load a document or change an attribute
  // after this filter runs. The API stores SVG rebuilt from an allowlist and
  // the page's policy runs no inline script; this is the third lock.
  const UNSAFE_SVG_ELEMENTS = new Set([
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "image",
    "animate",
    "animatemotion",
    "animatetransform",
    "set",
    "handler",
    "listener",
  ]);

  // The server's rule (MOSP's security/svg.py): anything in CSS that could
  // load a resource, or hide such text from this check. Only url(#fragment)
  // passes. The browser also refuses image-set() and src(), which load an
  // address written as a plain string. Each alternative is linear in the
  // text: the space after `url(` is read once whether or not a quote follows.
  const UNSAFE_CSS =
    /\\|<|@import|expression\s*\(|javascript:|behavior\s*:|-moz-binding|url\s*\((?!\s*(?:['"]\s*)?#)|image-set\s*\(|(?:^|[^\w-])src\s*\(/i;
  const CSS_URL = /url\s*\(/i;

  function cleanSvgTree(root) {
    const walker = [root];
    while (walker.length) {
      const node = walker.pop();
      for (const child of [...node.children]) {
        const local = child.localName.toLowerCase();
        if (
          UNSAFE_SVG_ELEMENTS.has(local) ||
          (local === "style" &&
            (child.children.length || UNSAFE_CSS.test(child.textContent || "")))
        ) {
          child.remove();
          continue;
        }
        walker.push(child);
      }
      for (const attr of [...node.attributes]) {
        const name = attr.name.toLowerCase();
        const value = String(attr.value || "").trim();
        if (name.startsWith("on") || /javascript:/i.test(value))
          node.removeAttribute(attr.name);
        else if (
          (name === "href" || name === "xlink:href") &&
          !value.startsWith("#")
        )
          node.removeAttribute(attr.name);
        else if (
          (name === "style" || CSS_URL.test(value)) &&
          UNSAFE_CSS.test(value)
        )
          node.removeAttribute(attr.name);
      }
    }
    return root;
  }

  // --- A drawing's style sheets style only the drawing ---------------------
  // A <style> inside an inline SVG applies to the whole page. Each drawing
  // made here gets a fresh, unguessable id, and its sheets are rebuilt from
  // what the browser's own CSS parser reads in them so that every rule
  // matches inside that drawing only:
  //   - each selector of a style rule is put under `#<id> ` (a selector
  //     opening with the drawing's old id, or with `svg`, names the drawing
  //     itself and takes the new id in its place); one naming the page's
  //     root or body (html, body, :root, :scope, :host, &) is dropped;
  //   - @media and @supports keep their rules, rewritten the same way;
  //   - @keyframes names are global, so each takes the drawing's id as a
  //     prefix and the drawing's animation names follow it (Mermaid's
  //     animated edges keep moving);
  //   - every other rule (@import, @font-face, @namespace, @page, @layer,
  //     @property, @container, nested rules, anything unknown) is dropped.
  // Where the browser offers no parser for a sheet, the sheet is dropped.
  const STYLE_RULE = 1;
  const MEDIA_RULE = 4;
  const KEYFRAMES_RULE = 7;
  const SUPPORTS_RULE = 12;
  const MAX_RULE_DEPTH = 4;
  // Selectors that name the page rather than the drawing.
  const PAGE_SELECTOR =
    /(?:^|[\s>+~(,|])(?:html|body)(?![\w-])|:(?:root|scope|host)(?![\w-])|&/i;
  // Text that would not stay one selector, condition or value when the
  // rebuilt sheet is read again.
  const CSS_BOUNDARY = /[{};@<\\]/;
  const VALUE_BOUNDARY = /[{};<\\]/;
  const PROPERTY_NAME = /^-{0,2}[A-Za-z_][\w-]*$/;
  const KEYFRAMES_NAME = /^-?[A-Za-z_][\w-]*$/;
  const KEYFRAME_SELECTOR = /^(?:from|to|\d{1,3}(?:\.\d+)?%)$/i;
  const ANIMATION_PROPERTIES = new Set([
    "animation",
    "animation-name",
    "-webkit-animation",
    "-webkit-animation-name",
  ]);

  let drawingCount = 0;

  // An id no drawing can name in advance: a page counter and 48 random bits.
  function newDrawingId() {
    const bytes = new Uint8Array(6);
    crypto.getRandomValues(bytes);
    drawingCount += 1;
    const random = [...bytes]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join("");
    return `midena-svg-${drawingCount.toString(36)}-${random}`;
  }

  // The rules the browser reads in `text`, or null when it cannot read
  // them apart from the page (no constructable style sheets).
  function parsedRules(text) {
    if (
      typeof CSSStyleSheet !== "function" ||
      typeof CSSStyleSheet.prototype.replaceSync !== "function"
    )
      return null;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(text);
      return [...sheet.cssRules];
    } catch (_) {
      return null;
    }
  }

  // A selector list split at its top-level commas, or null when brackets or
  // quotes do not close.
  function selectorList(text) {
    const parts = [];
    let depth = 0;
    let quote = "";
    let start = 0;
    for (let i = 0; i < text.length; i += 1) {
      const char = text[i];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "(" || char === "[") depth += 1;
      else if (char === ")" || char === "]") depth -= 1;
      else if (char === "," && depth === 0) {
        parts.push(text.slice(start, i).trim());
        start = i + 1;
      }
      if (depth < 0) return null;
    }
    if (quote || depth) return null;
    parts.push(text.slice(start).trim());
    return parts;
  }

  // Where the compound selector opening `text` at `from` ends.
  function compoundEnd(text, from) {
    let depth = 0;
    let quote = "";
    for (let i = from; i < text.length; i += 1) {
      const char = text[i];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") quote = char;
      else if (char === "(" || char === "[") depth += 1;
      else if (char === ")" || char === "]") depth -= 1;
      else if (!depth && /[\s>+~]/.test(char)) return i;
    }
    return text.length;
  }

  // `selector` matching inside the drawing `scope` only, or "" to drop it.
  // `previous` is the drawing's id before it was given `scope`.
  function scopedSelector(selector, previous, scope) {
    if (!selector || PAGE_SELECTOR.test(selector)) return "";
    let rest = null;
    if (
      previous &&
      selector.startsWith(`#${previous}`) &&
      !/^[\w-]/.test(selector.slice(previous.length + 1))
    )
      rest = selector.slice(previous.length + 1);
    else if (/^svg(?![\w|-])/i.test(selector)) rest = selector.slice(3);
    if (rest !== null) {
      // The drawing itself, unless a sibling combinator follows it: its
      // siblings are the page's.
      const after = rest.slice(compoundEnd(rest, 0)).trimStart();
      if (!after.startsWith("+") && !after.startsWith("~"))
        return `#${scope}${rest}`;
    }
    return `#${scope} ${selector}`;
  }

  function declarations(style, renames) {
    const out = [];
    for (let i = 0; i < style.length; i += 1) {
      const name = String(style[i] || "");
      let value = String(style.getPropertyValue(name) || "").trim();
      if (!PROPERTY_NAME.test(name) || !value || VALUE_BOUNDARY.test(value))
        continue;
      if (ANIMATION_PROPERTIES.has(name.toLowerCase()))
        value = value
          .split(/([\s,]+)/)
          .map((token) => renames.get(token) || token)
          .join("");
      const important =
        style.getPropertyPriority(name) === "important" ? " !important" : "";
      out.push(`${name}: ${value}${important};`);
    }
    return out.join(" ");
  }

  // Every @keyframes name in the sheet, with the name it takes: the
  // drawing's id and the name it had before any earlier drawing's id (a
  // saved drawing is scoped again each time it is shown).
  function keyframesNames(rules, previous, scope, renames, depth = 0) {
    for (const rule of rules) {
      if (rule.type === KEYFRAMES_RULE && KEYFRAMES_NAME.test(rule.name)) {
        const name =
          previous && rule.name.startsWith(`${previous}-`)
            ? rule.name.slice(previous.length + 1)
            : rule.name;
        renames.set(rule.name, `${scope}-${name}`);
      } else if (
        (rule.type === MEDIA_RULE || rule.type === SUPPORTS_RULE) &&
        depth < MAX_RULE_DEPTH
      )
        keyframesNames([...rule.cssRules], previous, scope, renames, depth + 1);
    }
    return renames;
  }

  function scopedRules(rules, previous, scope, renames, depth = 0) {
    const out = [];
    for (const rule of rules) {
      if (rule.type === STYLE_RULE) {
        const selectorText = String(rule.selectorText || "");
        const parts = CSS_BOUNDARY.test(selectorText)
          ? null
          : selectorList(selectorText);
        const selectors = (parts || [])
          .map((part) => scopedSelector(part, previous, scope))
          .filter(Boolean);
        const body = declarations(rule.style, renames);
        if (selectors.length && body)
          out.push(`${selectors.join(", ")} { ${body} }`);
      } else if (
        (rule.type === MEDIA_RULE || rule.type === SUPPORTS_RULE) &&
        depth < MAX_RULE_DEPTH
      ) {
        const media = rule.type === MEDIA_RULE;
        const condition = String(
          (media ? rule.media?.mediaText : rule.conditionText) || "",
        ).trim();
        if (!condition || CSS_BOUNDARY.test(condition)) continue;
        const inner = scopedRules(
          [...rule.cssRules],
          previous,
          scope,
          renames,
          depth + 1,
        );
        if (inner.length)
          out.push(
            `@${media ? "media" : "supports"} ${condition} { ${inner.join(" ")} }`,
          );
      } else if (rule.type === KEYFRAMES_RULE && renames.has(rule.name)) {
        const frames = [...rule.cssRules]
          .map((frame) => {
            const keys = String(frame.keyText || "")
              .split(",")
              .map((key) => key.trim());
            const body = declarations(frame.style, new Map());
            return keys.every((key) => KEYFRAME_SELECTOR.test(key)) && body
              ? `${keys.join(", ")} { ${body} }`
              : "";
          })
          .filter(Boolean);
        out.push(
          `@keyframes ${renames.get(rule.name)} { ${frames.join(" ")} }`,
        );
      }
    }
    return out;
  }

  // The sheet `text` rebuilt to style the drawing `scope` only, or null to
  // drop it.
  function scopedSheet(text, previous, scope) {
    const rules = parsedRules(text);
    if (!rules) return null;
    const renames = keyframesNames(rules, previous, scope, new Map());
    const out = scopedRules(rules, previous, scope, renames).join("\n");
    return out && !UNSAFE_CSS.test(out) ? out : null;
  }

  // Gives the drawing `root` a fresh id and rebuilds its style sheets to
  // style it alone.
  function scopeDrawingStyles(root) {
    const previous = String(root.getAttribute("id") || "");
    const scope = newDrawingId();
    root.setAttribute("id", scope);
    for (const element of [...root.getElementsByTagName("*")]) {
      if (element.localName.toLowerCase() !== "style") continue;
      const text = scopedSheet(element.textContent || "", previous, scope);
      if (text === null) element.remove();
      else element.textContent = text;
    }
    return root;
  }

  // The markup's SVG drawing parsed as XML into a document of its own, never
  // the page's, or null when the markup is not an SVG drawing.
  function parsedDrawing(markup) {
    const doc = new DOMParser().parseFromString(
      String(markup || ""),
      "image/svg+xml",
    );
    const root = doc.documentElement;
    if (
      !root ||
      root.localName !== "svg" ||
      doc.getElementsByTagName("parsererror").length
    )
      return null;
    return root;
  }

  // An SVG element built from markup by the XML parser (never as HTML), with
  // anything that could act stripped and its styles confined to itself,
  // ready to insert into the page. Every drawing a page shows inline is made
  // here.
  function svgNodeFromMarkup(markup) {
    const root = parsedDrawing(markup);
    if (!root) return null;
    return document.importNode(scopeDrawingStyles(cleanSvgTree(root)), true);
  }

  // `read(svg)` on the markup's drawing in a document of its own, for code
  // that measures or rewrites markup it hands on as text (exports, saved
  // pictures); null when the markup is not an SVG drawing. What `read` is
  // given never enters the page: svgNodeFromMarkup makes what does.
  function readSvgMarkup(markup, read) {
    const root = parsedDrawing(markup);
    return root ? read(root) : null;
  }

  // A drawing as an image: the markup cleaned as svgNodeFromMarkup cleans
  // it, then shown by an <img> from a blob: address. An image runs no script
  // and loads nothing, and the drawing's own styles and identifiers stay
  // inside it, so many drawings can share a page without touching it or one
  // another. Null when the markup is not an SVG drawing.
  function svgImageFromMarkup(markup, alt = "") {
    const node = svgNodeFromMarkup(markup);
    if (!node) return null;
    const url = URL.createObjectURL(
      new Blob([new XMLSerializer().serializeToString(node)], {
        type: "image/svg+xml",
      }),
    );
    const image = document.createElement("img");
    image.alt = String(alt || "");
    image.decoding = "async";
    const release = () => URL.revokeObjectURL(url);
    image.addEventListener("load", release, { once: true });
    image.addEventListener("error", release, { once: true });
    image.src = url;
    return image;
  }

  window.MIDENA_RENDERED = {
    applySvgInteractions,
    discoverTargets,
    drawingElementIds,
    flowchartNodeId,
    makeElementId,
    readSvgMarkup,
    safeLinkUrl,
    svgImageFromMarkup,
    svgNodeFromMarkup,
  };
})();
