// The diagram page's BPMN editing: the bpmn-js modeller, its toolbar, the
// context pad placed clear of other shapes, and the link and comment markers
// on BPMN elements.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_BPMN.create(page) returns the functions the page and
// the other modules call.
(() => {
  function create(page) {
    const {
      $,
      RENDER,
      isFlowchart,
      isSequence,
      loadScriptOnce,
      markEditorChanged,
      toast,
    } = page;

    let linkOverlayIds = [];
    let commentOverlayIds = [];
    let markedLinkedElements = new Set();
    let markedCommentedElements = new Set();
    let contextPadPositionFrame = null;

    async function ensureBpmnModeler() {
      if (!window.BpmnJS)
        await loadScriptOnce("/vendor/bpmn-js/bpmn-modeler.production.min.js");
      if (!window.BpmnJS) throw new Error("BPMN editor library is unavailable");
    }

    function resetBpmnState() {
      page.selectedElement = null;
      page.selectedElementId = null;
      linkOverlayIds = [];
      commentOverlayIds = [];
      markedLinkedElements = new Set();
      markedCommentedElements = new Set();
      page.renderedDiagramTargets = new Map();
    }

    function destroyModeler() {
      if (!page.modeler) return;
      try {
        page.modeler.destroy();
      } catch (_) {
        /* best effort */
      }
      page.modeler = null;
      resetBpmnState();
    }

    function resizeCanvas() {
      if (!page.modeler) return;
      const canvas = page.modeler.get("canvas");
      if (canvas?.resized) canvas.resized();
      canvas.zoom("fit-viewport");
    }

    function optionalModelerService(name) {
      try {
        return page.modeler ? page.modeler.get(name) : null;
      } catch (_) {
        return null;
      }
    }

    function setActiveToolbarButton(toolName) {
      document
        .querySelectorAll("[data-tool]")
        .forEach((btn) => btn.classList.remove("active"));
      if (!toolName) return;
      document
        .querySelector(`[data-tool="${toolName}"]`)
        ?.classList.add("active");
    }

    function resetModelerInteraction() {
      if (!page.modeler) return;
      const dragging = optionalModelerService("dragging");
      try {
        dragging?.cancel?.();
      } catch (_) {
        /* ignore */
      }
      ["globalConnect", "handTool", "lassoTool", "spaceTool"].forEach(
        (serviceName) => {
          const tool = optionalModelerService(serviceName);
          if (!tool) return;
          try {
            tool.deactivate?.();
            tool.cancel?.();
          } catch (_) {
            /* ignore */
          }
        },
      );
      setActiveToolbarButton(null);
    }

    function runModelerTool(toolName, ev) {
      if (!page.modeler) return;
      if (toolName === "undo" || toolName === "redo") {
        resetModelerInteraction();
        try {
          page.modeler.get("commandStack")?.[toolName]?.();
        } catch (err) {
          toast(err.message || String(err), "error");
        }
        return;
      }
      const canvas = page.modeler.get("canvas");
      if (toolName === "zoom-in") {
        resetModelerInteraction();
        canvas.zoom((canvas.zoom() || 1) + 0.15);
        return;
      }
      if (toolName === "zoom-out") {
        resetModelerInteraction();
        canvas.zoom(Math.max(0.2, (canvas.zoom() || 1) - 0.15));
        return;
      }
      if (toolName === "fit") {
        resetModelerInteraction();
        canvas.zoom("fit-viewport");
        return;
      }
      if (toolName === "select") {
        resetModelerInteraction();
        return;
      }
      resetModelerInteraction();
      try {
        const originalEvent = ev?.originalEvent || ev;
        if (toolName === "hand")
          page.modeler.get("handTool")?.activateHand?.(originalEvent);
        else if (toolName === "lasso")
          page.modeler.get("lassoTool")?.activateSelection?.(originalEvent);
        else if (toolName === "space")
          page.modeler.get("spaceTool")?.activateSelection?.(originalEvent);
        else if (toolName === "connect")
          page.modeler.get("globalConnect")?.start?.(originalEvent);
        setActiveToolbarButton(toolName);
      } catch (err) {
        setActiveToolbarButton(null);
        toast(`Could not activate tool: ${err.message || err}`, "error");
      }
    }

    function withCanvasElement(elementRegistry, elementId, callback) {
      const element = elementRegistry.get(elementId);
      if (!element || element.labelTarget) return null;
      return callback(element);
    }

    function clearLinkDecorations() {
      if (!page.modeler) return;
      const overlays = page.modeler.get("overlays");
      const canvas = page.modeler.get("canvas");
      const elementRegistry = page.modeler.get("elementRegistry");
      linkOverlayIds.forEach((overlayId) => overlays.remove(overlayId));
      linkOverlayIds = [];
      markedLinkedElements.forEach((elementId) =>
        withCanvasElement(elementRegistry, elementId, (element) =>
          canvas.removeMarker(element, "midena-linked-element"),
        ),
      );
      markedLinkedElements = new Set();
    }

    function clearCommentDecorations() {
      if (!page.modeler) return;
      const overlays = page.modeler.get("overlays");
      const canvas = page.modeler.get("canvas");
      const elementRegistry = page.modeler.get("elementRegistry");
      commentOverlayIds.forEach((overlayId) => overlays.remove(overlayId));
      commentOverlayIds = [];
      markedCommentedElements.forEach((elementId) =>
        withCanvasElement(elementRegistry, elementId, (element) =>
          canvas.removeMarker(element, "midena-commented-element"),
        ),
      );
      markedCommentedElements = new Set();
    }

    function applyEntityLinkDecorations() {
      if (isSequence() || isFlowchart()) {
        page.applyRenderedDiagramDecorations();
        return;
      }
      if (!page.modeler) return;
      clearLinkDecorations();
      const added = RENDER.addBpmnLinkOverlays(page.modeler, page.links);
      linkOverlayIds = added.overlayIds;
      markedLinkedElements = added.elementIds;
    }

    function buildCommentBubble(elementComments) {
      const bubble = document.createElement("span");
      bubble.className = "midena-comment-bubble";
      elementComments.slice(0, 4).forEach((comment) => {
        const item = document.createElement("span");
        item.className = "midena-comment-bubble-item";
        const author = document.createElement("strong");
        author.textContent = comment.username || "user";
        const body = document.createElement("span");
        body.textContent = comment.body || "";
        item.appendChild(author);
        item.appendChild(body);
        bubble.appendChild(item);
      });
      if (elementComments.length > 4) {
        const more = document.createElement("span");
        more.className = "midena-comment-bubble-more";
        more.textContent = `+${elementComments.length - 4} more comments`;
        bubble.appendChild(more);
      }
      return bubble;
    }

    function applyCommentDecorations() {
      if (isSequence() || isFlowchart()) {
        page.applyRenderedDiagramDecorations();
        return;
      }
      if (!page.modeler) return;
      clearCommentDecorations();
      const overlays = page.modeler.get("overlays");
      const canvas = page.modeler.get("canvas");
      const elementRegistry = page.modeler.get("elementRegistry");
      const byElement = new Map();
      page.comments
        .filter((c) => c.element_id && !c.is_resolved)
        .forEach((comment) => {
          if (!byElement.has(comment.element_id))
            byElement.set(comment.element_id, []);
          byElement.get(comment.element_id).push(comment);
        });
      byElement.forEach((elementComments, elementId) => {
        const element = elementRegistry.get(elementId);
        if (!element || element.labelTarget) return;
        const first = elementComments[0];
        canvas.addMarker(element, "midena-commented-element");
        markedCommentedElements.add(elementId);
        const html = document.createElement("button");
        html.type = "button";
        html.className = "midena-comment-overlay";
        const label = document.createElement("span");
        label.className = "midena-comment-overlay-label";
        label.textContent =
          elementComments.length > 1
            ? `${elementComments.length} comments`
            : "1 comment";
        html.appendChild(label);
        html.appendChild(buildCommentBubble(elementComments));
        html.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          page.selectedElementId = elementId;
          page.renderSelection();
          page.highlightComment(first.id);
        });
        commentOverlayIds.push(
          overlays.add(elementId, { position: { top: -18, right: -12 }, html }),
        );
      });
    }

    function rectsIntersect(a, b, padding = 0) {
      if (!a || !b) return false;
      return !(
        a.right + padding <= b.left ||
        a.left >= b.right + padding ||
        a.bottom + padding <= b.top ||
        a.top >= b.bottom + padding
      );
    }

    function rectOverlapArea(a, b) {
      if (!a || !b) return 0;
      const width = Math.max(
        0,
        Math.min(a.right, b.right) - Math.max(a.left, b.left),
      );
      const height = Math.max(
        0,
        Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
      );
      return width * height;
    }

    function bpmnShapeScreenRects() {
      if (!page.modeler) return [];
      const registry = page.modeler.get("elementRegistry");
      const canvas = page.modeler.get("canvas");
      if (!registry || !canvas) return [];
      const root = canvas.getRootElement?.();
      return registry
        .getAll()
        .filter((element) => {
          if (!element || element === root || element.waypoints) return false;
          if (!Number.isFinite(element.x) || !Number.isFinite(element.y))
            return false;
          if (
            !Number.isFinite(element.width) ||
            !Number.isFinite(element.height)
          )
            return false;
          return element.width > 0 && element.height > 0;
        })
        .map((element) => {
          try {
            const graphics = canvas.getGraphics(element);
            const rect = graphics?.getBoundingClientRect?.();
            if (!rect || rect.width <= 0 || rect.height <= 0) return null;
            return {
              element,
              left: rect.left,
              right: rect.right,
              top: rect.top,
              bottom: rect.bottom,
              width: rect.width,
              height: rect.height,
            };
          } catch (_) {
            return null;
          }
        })
        .filter(Boolean);
    }

    function candidateContextPadPositions(selectedRect, padRect, canvasRect) {
      const gap = 18;
      const canvasInset = 8;
      const positions = [
        { left: selectedRect.right + gap, top: selectedRect.top - 6 },
        {
          left: selectedRect.right + gap,
          top: selectedRect.top + (selectedRect.height - padRect.height) / 2,
        },
        {
          left: selectedRect.right + gap,
          top: selectedRect.bottom - padRect.height + 6,
        },
        {
          left: selectedRect.left + (selectedRect.width - padRect.width) / 2,
          top: selectedRect.bottom + gap,
        },
        {
          left: selectedRect.right - padRect.width,
          top: selectedRect.bottom + gap,
        },
        { left: selectedRect.left, top: selectedRect.bottom + gap },
        {
          left: selectedRect.left + (selectedRect.width - padRect.width) / 2,
          top: selectedRect.top - padRect.height - gap,
        },
        {
          left: selectedRect.right - padRect.width,
          top: selectedRect.top - padRect.height - gap,
        },
        {
          left: selectedRect.left,
          top: selectedRect.top - padRect.height - gap,
        },
        {
          left: selectedRect.left - padRect.width - gap,
          top: selectedRect.top - 6,
        },
        {
          left: selectedRect.left - padRect.width - gap,
          top: selectedRect.top + (selectedRect.height - padRect.height) / 2,
        },
        {
          left: selectedRect.left - padRect.width - gap,
          top: selectedRect.bottom - padRect.height + 6,
        },
        {
          left: canvasRect.right - padRect.width - canvasInset,
          top: selectedRect.top - 6,
        },
        { left: canvasRect.left + canvasInset, top: selectedRect.top - 6 },
      ];
      return positions.map((pos) => {
        const clampedLeft = Math.min(
          Math.max(pos.left, canvasRect.left + canvasInset),
          canvasRect.right - padRect.width - canvasInset,
        );
        const clampedTop = Math.min(
          Math.max(pos.top, canvasRect.top + canvasInset),
          canvasRect.bottom - padRect.height - canvasInset,
        );
        return {
          left: clampedLeft,
          top: clampedTop,
          right: clampedLeft + padRect.width,
          bottom: clampedTop + padRect.height,
        };
      });
    }

    function positionBpmnContextPadAvoidingShapes() {
      contextPadPositionFrame = null;
      if (
        !page.modeler ||
        !page.selectedElement ||
        isSequence() ||
        isFlowchart()
      )
        return;
      const canvasNode = $("#canvas");
      const pad = canvasNode?.querySelector(".djs-context-pad");
      if (
        !canvasNode ||
        !pad ||
        pad.classList.contains("djs-context-pad-hidden")
      )
        return;
      const canvas = page.modeler.get("canvas");
      const selectedGraphics = canvas?.getGraphics?.(page.selectedElement);
      const selectedRect = selectedGraphics?.getBoundingClientRect?.();
      if (!selectedRect || selectedRect.width <= 0 || selectedRect.height <= 0)
        return;

      pad.style.setProperty("transform", "translate(0px, 0px)", "important");
      const basePadRect = pad.getBoundingClientRect();
      const canvasRect = canvasNode.getBoundingClientRect();
      if (basePadRect.width <= 0 || basePadRect.height <= 0) return;

      const obstacles = bpmnShapeScreenRects();
      const candidates = candidateContextPadPositions(
        selectedRect,
        basePadRect,
        canvasRect,
      );
      const ranked = candidates
        .map((candidate, index) => {
          const overlapArea = obstacles.reduce(
            (total, obstacle) => total + rectOverlapArea(candidate, obstacle),
            0,
          );
          const intersects = obstacles.some((obstacle) =>
            rectsIntersect(candidate, obstacle, 4),
          );
          const outsideCanvas =
            Math.max(0, canvasRect.left - candidate.left) +
            Math.max(0, candidate.right - canvasRect.right) +
            Math.max(0, canvasRect.top - candidate.top) +
            Math.max(0, candidate.bottom - canvasRect.bottom);
          const travel =
            Math.abs(candidate.left - basePadRect.left) +
            Math.abs(candidate.top - basePadRect.top);
          return {
            candidate,
            index,
            intersects,
            score:
              (intersects ? 1000000 : 0) +
              overlapArea +
              outsideCanvas * 10000 +
              travel,
          };
        })
        .sort((a, b) => a.score - b.score || a.index - b.index);

      const best = ranked[0]?.candidate;
      if (!best) return;
      const dx = Math.round(best.left - basePadRect.left);
      const dy = Math.round(best.top - basePadRect.top);
      pad.style.setProperty(
        "transform",
        `translate(${dx}px, ${dy}px)`,
        "important",
      );
    }

    function scheduleBpmnContextPadReposition() {
      if (contextPadPositionFrame)
        cancelAnimationFrame(contextPadPositionFrame);
      contextPadPositionFrame = requestAnimationFrame(() => {
        contextPadPositionFrame = requestAnimationFrame(
          positionBpmnContextPadAvoidingShapes,
        );
      });
    }

    async function ensureModeler(xml) {
      if (isSequence() || isFlowchart()) return;
      await ensureBpmnModeler();
      if (!page.modeler) {
        page.modeler = new window.BpmnJS({ container: "#canvas" });
        const eventBus = page.modeler.get("eventBus");
        eventBus.on("selection.changed", (event) => {
          page.selectedElement = event.newSelection?.[0] || null;
          page.selectedElementId = page.selectedElement?.id || null;
          page.renderSelection();
          scheduleBpmnContextPadReposition();
        });
        eventBus.on("element.changed", (event) => {
          if (
            page.selectedElement &&
            event.element?.id === page.selectedElement.id
          )
            scheduleBpmnContextPadReposition();
        });
        eventBus.on("contextPad.open", scheduleBpmnContextPadReposition);
        eventBus.on("canvas.viewbox.changed", scheduleBpmnContextPadReposition);
        // Every modelling step, undo and redo included, is a change to keep,
        // and may add or remove an element a link is attached to.
        eventBus.on("commandStack.changed", () => {
          markEditorChanged();
          page.renderSelection();
        });
      }
      if (xml) await page.modeler.importXML(xml);
      resizeCanvas();
      page.applyAllDecorations();
    }

    // The BPMN toolbar and canvas.
    function bindBpmn() {
      document
        .querySelectorAll("[data-tool]")
        .forEach((btn) =>
          btn.addEventListener("click", (ev) =>
            runModelerTool(btn.dataset.tool, ev),
          ),
        );
      if ($("#canvas"))
        window.MIDENA_VIEWPORT.attachBpmn($("#canvas"), () =>
          page.modeler ? page.modeler.get("canvas") : null,
        );
    }

    return Object.freeze({
      applyCommentDecorations,
      applyEntityLinkDecorations,
      bindBpmn,
      destroyModeler,
      ensureModeler,
      resetModelerInteraction,
      resizeCanvas,
    });
  }

  window.MIDENA_DIAGRAM_BPMN = Object.freeze({ create });
})();
