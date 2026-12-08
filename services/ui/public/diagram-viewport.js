// Zoom and pan for every rendered diagram: the editor's previews and canvas,
// the public page and the embed page. The mouse wheel over a diagram zooms around the
// pointer, holding the mouse button down and dragging moves it, and buttons
// zoom in, zoom out, fit it to the frame or show it at 100%. With the frame
// focused, + and - zoom, 0 shows 100% and F fits. On a touch screen one
// finger moves the drawing and two pinch it, zooming around the point
// between them.
//
// Rendered SVG enters the page only through `place`, which parses it with
// MIDENA_RENDERED.svgNodeFromMarkup (never as HTML) and keeps the zoom. The
// zoom moves a wrapper around the drawing, never the drawing itself, so the
// SVG a page saves or exports carries none of it.
(() => {
  const MIN_SCALE = 0.05;
  const MAX_SCALE = 8;
  const STEP = 1.25;
  // Movement below this many pixels is a click, not a drag.
  const DRAG_THRESHOLD = 4;
  const FIT_PADDING = 16;

  function clamp(value, low, high) {
    return Math.min(high, Math.max(low, value));
  }

  // The view after zooming by `factor` around the point (px, py) of the
  // frame: the content under that point stays under it.
  function zoomAround(view, factor, px, py) {
    const scale = clamp(view.scale * factor, MIN_SCALE, MAX_SCALE);
    const applied = scale / view.scale;
    return {
      scale,
      x: px - (px - view.x) * applied,
      y: py - (py - view.y) * applied,
    };
  }

  // The view showing content of the given size whole and centred in a frame.
  function fitView(contentWidth, contentHeight, frameWidth, frameHeight) {
    if (!(contentWidth > 0 && contentHeight > 0 && frameWidth > 0))
      return { scale: 1, x: FIT_PADDING, y: FIT_PADDING };
    const usableWidth = Math.max(1, frameWidth - 2 * FIT_PADDING);
    const usableHeight = Math.max(1, frameHeight - 2 * FIT_PADDING);
    const scale = clamp(
      Math.min(usableWidth / contentWidth, usableHeight / contentHeight),
      MIN_SCALE,
      MAX_SCALE,
    );
    return {
      scale,
      x: (frameWidth - contentWidth * scale) / 2,
      y: (frameHeight - contentHeight * scale) / 2,
    };
  }

  function number(value) {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  // The drawing's own size: its viewBox, else its width and height in
  // pixels.
  function contentSize(svg) {
    const box = String(svg.getAttribute("viewBox") || "")
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (box.length === 4 && box[2] > 0 && box[3] > 0)
      return { width: box[2], height: box[3] };
    const width = String(svg.getAttribute("width") || "").endsWith("%")
      ? 0
      : number(svg.getAttribute("width"));
    const height = String(svg.getAttribute("height") || "").endsWith("%")
      ? 0
      : number(svg.getAttribute("height"));
    return { width, height };
  }

  function frameSize(frame) {
    const rect = frame.getBoundingClientRect();
    return {
      width: rect.width || frame.clientWidth || 0,
      height: rect.height || frame.clientHeight || 0,
    };
  }

  function pointIn(frame, event) {
    const rect = frame.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  // One step of a pinch: the two touch points `before` and `after`
  // ([{ x, y }, { x, y }] in the frame) as the zoom factor, the point it
  // zooms around (where the fingers' midpoint is now) and how far that
  // midpoint moved.
  function pinchStep(before, after) {
    const span = (points) =>
      Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
    const middle = (points) => ({
      x: (points[0].x + points[1].x) / 2,
      y: (points[0].y + points[1].y) / 2,
    });
    const was = middle(before);
    const now = middle(after);
    const start = span(before);
    return {
      factor: start > 0 ? span(after) / start : 1,
      x: now.x,
      y: now.y,
      dx: now.x - was.x,
      dy: now.y - was.y,
    };
  }

  // The view after one step of a pinch: the content that was under the
  // fingers' midpoint follows it, scaled by how far the fingers spread.
  function pinchView(view, before, after) {
    const step = pinchStep(before, after);
    return zoomAround(
      { ...view, x: view.x + step.dx, y: view.y + step.dy },
      step.factor,
      step.x,
      step.y,
    );
  }

  function wheelFactor(event) {
    // Lines and pages scroll further than pixels; each is bounded so a
    // single flick of a free-spinning wheel cannot jump to the limit.
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
    const delta = clamp(event.deltaY * unit, -200, 200);
    return Math.exp(-delta * 0.002);
  }

  function button(label, icon, onClick) {
    const control = document.createElement("button");
    control.type = "button";
    control.className = "btn btn-sm btn-light border";
    control.title = label;
    control.setAttribute("aria-label", label);
    const glyph = document.createElement("i");
    glyph.className = `bi ${icon}`;
    glyph.setAttribute("aria-hidden", "true");
    control.append(glyph);
    control.addEventListener("click", (event) => {
      event.stopPropagation();
      onClick();
    });
    return control;
  }

  function toolbar(actions, readout) {
    const tools = document.createElement("div");
    tools.className = "midena-viewport-tools btn-group";
    tools.setAttribute("role", "toolbar");
    tools.setAttribute("aria-label", "Zoom");
    tools.append(
      button("Zoom out", "bi-zoom-out", actions.zoomOut),
      readout,
      button("Zoom in", "bi-zoom-in", actions.zoomIn),
      button("Fit to frame", "bi-arrows-angle-contract", actions.fit),
      button("Show at 100%", "bi-1-square", actions.actual),
    );
    // A press on the toolbar is not the start of a drag.
    tools.addEventListener("pointerdown", (event) => event.stopPropagation());
    tools.addEventListener("wheel", (event) => event.stopPropagation());
    return tools;
  }

  // The zoom shown on the button that resets it: its name starts with what
  // it shows.
  function readoutButton(onClick) {
    const readout = button("Show at 100%", "", onClick);
    readout.replaceChildren();
    readout.classList.add("midena-viewport-readout");
    return readout;
  }

  function showScale(readout, scale) {
    const percent = `${Math.round(scale * 100)}%`;
    readout.textContent = percent;
    readout.setAttribute("aria-label", `${percent}: show at 100%`);
  }

  // The frame's wheel, drag, pinch and keyboard handling, given how to read
  // and change its view. `touchPanBy`, for a drawing a library moves
  // itself, moves it under one finger.
  function bind(frame, { zoomBy, panBy, fit, actual, touchPanBy = null }) {
    frame.classList.add("midena-viewport");
    frame.tabIndex = frame.tabIndex >= 0 ? frame.tabIndex : 0;
    if (!frame.getAttribute("aria-label"))
      frame.setAttribute(
        "aria-label",
        "Diagram: scroll to zoom, drag to move, F to fit, 0 for 100%",
      );
    frame.addEventListener(
      "wheel",
      (event) => {
        if (event.ctrlKey && event.deltaY === 0) return;
        event.preventDefault();
        event.stopPropagation();
        const point = pointIn(frame, event);
        zoomBy(wheelFactor(event), point.x, point.y);
      },
      { passive: false, capture: true },
    );
    let drag = null;
    let suppressClick = false;
    // Touch points on the frame, by pointer, in the frame's coordinates.
    const touches = new Map();
    let pinch = null;
    // bpmn-js moves its own canvas on a mouse drag.
    if (panBy) frame.classList.add("midena-viewport-drag");
    else frame.classList.add("midena-viewport-touch");
    bindDrag();
    bindPinch();
    function bindPinch() {
      const points = () => [...touches.values()].slice(0, 2);
      frame.addEventListener("pointerdown", (event) => {
        if (event.pointerType !== "touch") return;
        touches.set(event.pointerId, pointIn(frame, event));
        if (touches.size !== 2) return;
        // A second finger turns a drag into a pinch.
        drag = null;
        pinch = points();
      });
      frame.addEventListener("pointermove", (event) => {
        if (!touches.has(event.pointerId)) return;
        touches.set(event.pointerId, pointIn(frame, event));
        if (!pinch || touches.size < 2) return;
        event.preventDefault();
        const now = points();
        const step = pinchStep(pinch, now);
        pinch = now;
        suppressClick = true;
        (panBy || touchPanBy)?.(step.dx, step.dy);
        zoomBy(step.factor, step.x, step.y);
      });
      const lift = (event) => {
        touches.delete(event.pointerId);
        if (touches.size < 2) pinch = null;
      };
      frame.addEventListener("pointerup", lift);
      frame.addEventListener("pointercancel", lift);
    }
    function bindDrag() {
      const mover = (event) =>
        panBy || (event.pointerType === "touch" ? touchPanBy : null);
      frame.addEventListener("pointerdown", (event) => {
        // A click belongs to the press before it.
        suppressClick = false;
        if (event.button !== 0 && event.button !== 1) return;
        if (!mover(event) || pinch) return;
        drag = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          moved: false,
          panBy: mover(event),
        };
      });
      frame.addEventListener("pointermove", (event) => {
        if (
          !drag ||
          pinch ||
          (event.pointerId !== undefined && event.pointerId !== drag.id)
        )
          return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        if (!drag.moved) {
          drag.moved = true;
          frame.classList.add("is-panning");
          if (drag.id !== undefined) frame.setPointerCapture?.(drag.id);
        }
        drag.x = event.clientX;
        drag.y = event.clientY;
        event.preventDefault();
        drag.panBy(dx, dy);
      });
      const end = () => {
        if (drag?.moved) suppressClick = true;
        drag = null;
        frame.classList.remove("is-panning");
      };
      frame.addEventListener("pointerup", end);
      frame.addEventListener("pointercancel", end);
      // The click that ends a drag opens nothing under the pointer.
      frame.addEventListener(
        "click",
        (event) => {
          if (!suppressClick) return;
          suppressClick = false;
          event.preventDefault();
          event.stopPropagation();
        },
        true,
      );
    }
    frame.addEventListener("keydown", (event) => {
      if (
        event.target !== frame ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return;
      const size = frameSize(frame);
      const centre = [size.width / 2, size.height / 2];
      const actions = {
        "+": () => zoomBy(STEP, ...centre),
        "=": () => zoomBy(STEP, ...centre),
        "-": () => zoomBy(1 / STEP, ...centre),
        0: actual,
        f: fit,
        F: fit,
      };
      const action = actions[event.key];
      if (!action) return;
      event.preventDefault();
      action();
    });
  }

  const controllers = new WeakMap();

  // Zoom and pan for an SVG drawing placed in `frame` through `place`.
  function attach(frame) {
    if (controllers.has(frame)) return controllers.get(frame);
    const existing = frame.querySelector(":scope > svg");
    if (existing) {
      const wrapper = document.createElement("div");
      wrapper.className = "midena-viewport-stage";
      existing.replaceWith(wrapper);
      wrapper.append(existing);
    }
    let view = { scale: 1, x: FIT_PADDING, y: FIT_PADDING };
    let shown = false;
    const stage = () => frame.querySelector(":scope > .midena-viewport-stage");
    const svg = () => stage()?.querySelector(":scope > svg") || null;
    const readout = readoutButton(() => controller.actual());
    const apply = () => {
      showScale(readout, view.scale);
      const wrapper = stage();
      if (wrapper)
        wrapper.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
    };
    const centre = () => {
      const size = frameSize(frame);
      return [size.width / 2, size.height / 2];
    };
    const controller = {
      stages: true,
      get view() {
        return { ...view };
      },
      zoomBy(factor, px, py) {
        view = zoomAround(view, factor, px, py);
        apply();
      },
      panBy(dx, dy) {
        view = { ...view, x: view.x + dx, y: view.y + dy };
        apply();
      },
      fit() {
        const drawing = svg();
        if (!drawing) return;
        const content = contentSize(drawing);
        const size = frameSize(frame);
        view = fitView(content.width, content.height, size.width, size.height);
        apply();
      },
      actual() {
        const [cx, cy] = centre();
        controller.zoomBy(1 / view.scale, cx, cy);
      },
      // After new content: size the drawing to itself, then show it whole
      // the first time, or keep the view the reader chose.
      refresh() {
        const drawing = svg();
        if (!drawing) return;
        const content = contentSize(drawing);
        const wrapper = stage();
        if (content.width && content.height) {
          wrapper.style.width = `${content.width}px`;
          wrapper.style.height = `${content.height}px`;
        }
        if (shown) {
          apply();
          return;
        }
        shown = true;
        const size = frameSize(frame);
        const fits =
          content.width + 2 * FIT_PADDING <= size.width &&
          content.height + 2 * FIT_PADDING <= size.height;
        if (fits || !size.width) {
          view = { scale: 1, x: FIT_PADDING, y: FIT_PADDING };
          apply();
        } else controller.fit();
      },
    };
    bind(frame, {
      zoomBy: controller.zoomBy,
      panBy: controller.panBy,
      fit: controller.fit,
      actual: controller.actual,
    });
    frame.prepend(
      toolbar(
        {
          zoomIn: () => controller.zoomBy(STEP, ...centre()),
          zoomOut: () => controller.zoomBy(1 / STEP, ...centre()),
          fit: controller.fit,
          actual: controller.actual,
        },
        readout,
      ),
    );
    controllers.set(frame, controller);
    if (svg()) controller.refresh();
    else apply();
    return controller;
  }

  // Put rendered SVG markup in `host`, parsed as XML and filtered, never
  // assigned as HTML; the host's zoom controls stay, and its view with them.
  function place(host, markup) {
    const node = window.MIDENA_RENDERED.svgNodeFromMarkup(markup);
    const controller = controllers.get(host);
    if (!controller?.stages) {
      host.replaceChildren(...(node ? [node] : []));
      return node;
    }
    const tools = host.querySelector(":scope > .midena-viewport-tools");
    const wrapper = document.createElement("div");
    wrapper.className = "midena-viewport-stage";
    if (node) wrapper.append(node);
    host.replaceChildren(...(tools ? [tools] : []), wrapper);
    controller.refresh();
    return node;
  }

  // A stored picture shown on its own, zooming and moving as above (a
  // canvas's saved drawing on the public and embed pages); `message` says
  // why there is nothing to show when there is no picture.
  function showPicture(host, markup, message) {
    attach(host);
    const svg = String(markup || "");
    if (svg.includes("<svg") && place(host, svg)) return true;
    const note = document.createElement("div");
    note.className = "p-3 text-body-secondary midena-viewport-empty";
    note.textContent = message;
    host.replaceChildren(note);
    return false;
  }

  // The same wheel, keys and buttons for a drawing a library draws and moves
  // itself (a mouse drag on it already moves it). `current` answers how to
  // read and change the view showing now, or nothing, as the page replaces
  // it: { scale(), zoomTo(scale, px, py), fit(), actual() }, where (px, py)
  // is the point of the frame that stays still, and optionally panBy(dx,
  // dy), which a finger's drag uses when `touchPan` is set.
  function attachView(frame, current, { touchPan = false } = {}) {
    if (controllers.has(frame)) return controllers.get(frame);
    const readout = readoutButton(() => actual());
    const withView = (act) => {
      const view = current();
      if (!view) return;
      act(view);
      showScale(readout, view.scale());
    };
    const zoomBy = (factor, px, py) =>
      withView((view) =>
        view.zoomTo(clamp(view.scale() * factor, MIN_SCALE, MAX_SCALE), px, py),
      );
    const fit = () => withView((view) => view.fit());
    const actual = () => withView((view) => view.actual());
    const touchPanBy = touchPan
      ? (dx, dy) => withView((view) => view.panBy(dx, dy))
      : null;
    bind(frame, { zoomBy, panBy: null, fit, actual, touchPanBy });
    const middle = () => {
      const size = frameSize(frame);
      return [size.width / 2, size.height / 2];
    };
    frame.prepend(
      toolbar(
        {
          zoomIn: () => zoomBy(STEP, ...middle()),
          zoomOut: () => zoomBy(1 / STEP, ...middle()),
          fit,
          actual,
        },
        readout,
      ),
    );
    // The readout follows zooming done any other way too.
    const controller = {
      fit,
      actual,
      zoomBy,
      refresh: () => withView(() => {}),
    };
    controllers.set(frame, controller);
    return controller;
  }

  // A bpmn-js canvas: `currentCanvas` answers the canvas service of the
  // modeller or viewer showing now, or nothing.
  // bpmn-js moves its canvas under a mouse, and here under a finger too.
  function attachBpmn(frame, currentCanvas) {
    return attachView(
      frame,
      () => {
        const canvas = currentCanvas();
        return (
          canvas && {
            scale: () => canvas.zoom(),
            zoomTo: (scale, x, y) => canvas.zoom(scale, { x, y }),
            fit: () => canvas.zoom("fit-viewport", "auto"),
            actual: () => canvas.zoom(1, "auto"),
            panBy: (dx, dy) => canvas.scroll({ dx, dy }),
          }
        );
      },
      { touchPan: true },
    );
  }

  window.MIDENA_VIEWPORT = Object.freeze({
    attach,
    attachBpmn,
    attachView,
    place,
    showPicture,
    zoomAround,
    fitView,
    pinchStep,
    pinchView,
    contentSize,
  });
})();
