// The diagram page's inspector: a panel of tabs beside the editor. Details
// (name, description, tags and folder, saved together), Comments (with their
// markers on the drawing, an open/resolved filter and deletion that can be
// undone), Versions (filled by pages/diagram-versions.js) and Links (every
// element's links, grouped by element with the selected one first, links
// whose element the drawing lacks, and links about the whole diagram).
// Which tab is chosen, and whether the panel is open, is remembered in this
// browser; it opens by default on wide screens. Below the md breakpoint it
// lies over the page: it takes the focus as it opens and gives it back as it closes, with
// its close button or Escape. A flowchart's or sequence diagram's Details
// also hold its text alternative (Mermaid's accTitle and accDescr), read
// from and written into the source. The API decides who may change what;
// the inspector only reflects it.
//
// Everything stored (names, comments, links, tags) is shown as text: the
// panel builds its nodes and never assigns markup.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_SIDEBAR.create(page) returns the functions the page
// and the other modules call.
(() => {
  // Where the inspector's state is remembered in this browser.
  const STORAGE_KEY = "midena.inspector";
  // Screens at least this wide open the inspector unless told otherwise.
  const WIDE_SCREEN = 1400;
  // How long a deleted comment can be brought back before it is deleted.
  const UNDO_MS = 5000;
  const TABS = ["details", "comments", "versions", "links"];

  function create(page) {
    const {
      $,
      api,
      fillFolderSelect,
      formatDate,
      id,
      isCanvas,
      isFlowchart,
      isSequence,
      makeElement: node,
      prefs,
      refreshEditorPreviewLayout,
      safeHref,
      showDetails,
      toast,
    } = page;

    let folders = [];
    let tagCatalog = [];
    let tagMap = new Map();
    // The details as last saved, to tell whether the form holds changes, and
    // whether the person has chosen a folder (the choices may load late).
    let savedDetails = null;
    let folderChosen = false;
    let commentFilter = "open";
    // Comments deleted but still within their Undo: id → timer.
    const pendingDeletes = new Map();
    // What had the focus when the inspector opened over the page.
    let inspectorOpener = null;
    const MERMAID_SOURCE = window.MIDENA_MERMAID_SOURCE;

    // --- Small builders ------------------------------------------------------

    function icon(name) {
      const glyph = node("i", `bi ${name}`);
      glyph.setAttribute("aria-hidden", "true");
      return glyph;
    }

    // A link to `url` when it is safe to follow, else the address as text.
    function linkOrText(url, label, className) {
      const href = safeHref(url);
      if (!href) return node("span", className, label);
      const anchor = node("a", className, label);
      anchor.setAttribute("href", href);
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      return anchor;
    }

    function deleteButton(label, onClick) {
      const button = node("button", "btn btn-sm btn-outline-danger");
      button.type = "button";
      button.setAttribute("aria-label", label);
      button.title = label;
      button.append(icon("bi-trash"));
      button.addEventListener("click", onClick);
      return button;
    }

    function emptyNote(text) {
      return node("div", "text-body-secondary small", text);
    }

    // --- Tags ----------------------------------------------------------------

    function tagKey(value) {
      return String(value || "")
        .trim()
        .toLowerCase();
    }

    function tagColour(name) {
      const colour = tagMap.get(tagKey(name))?.color;
      return /^#[0-9a-fA-F]{6}$/.test(String(colour || ""))
        ? colour
        : "#f8f9fa";
    }

    function textColourForBackground(color) {
      const hex = String(color || "").replace("#", "");
      if (!/^[0-9a-fA-F]{6}$/.test(hex)) return "#212529";
      const [r, g, b] = [0, 2, 4].map(
        (idx) => parseInt(hex.slice(idx, idx + 2), 16) / 255,
      );
      const linear = [r, g, b].map((c) =>
        c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
      );
      const luminance =
        0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
      return luminance < 0.45 ? "#ffffff" : "#212529";
    }

    function paintTag(element, name) {
      const colour = tagColour(name);
      element.style.backgroundColor = colour;
      element.style.color = textColourForBackground(colour);
      return element;
    }

    // A tag as a pill linking to the diagrams that carry it.
    function tagLinkNode(name) {
      const anchor = paintTag(
        node("a", "badge rounded-pill me-1 tag-link-pill", String(name)),
        name,
      );
      anchor.setAttribute(
        "href",
        `/index.html?tag=${encodeURIComponent(String(name || "").trim())}`,
      );
      anchor.setAttribute("target", "_blank");
      anchor.setAttribute("rel", "noopener noreferrer");
      anchor.title = `Open diagrams tagged ${name}`;
      anchor.append(icon("bi-box-arrow-up-right ms-1"));
      return anchor;
    }

    function tagsFromInput(input) {
      return input.value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
    }

    function setTagsOnInput(input, tags) {
      const out = [];
      const seen = new Set();
      tags.forEach((tag) => {
        const clean = String(tag || "").trim();
        const key = tagKey(clean);
        if (!clean || seen.has(key)) return;
        seen.add(key);
        out.push(clean);
      });
      input.value = out.join(", ");
      detailsEdited();
    }

    function replaceCurrentTag(input, tag) {
      const parts = input.value.split(",");
      parts[parts.length - 1] = ` ${tag}`;
      setTagsOnInput(input, parts);
      input.focus();
      renderTagChoices();
    }

    function renderTagSuggestions() {
      const menu = $("#tagSuggestionsMenu");
      const input = $("#tagsInput");
      if (!menu || !input) return;
      const query = String(input.value.split(",").pop() || "")
        .trim()
        .toLowerCase();
      const selected = new Set(tagsFromInput(input).map(tagKey));
      const matches = query
        ? tagCatalog
            .filter(
              (tag) =>
                tag.name.toLowerCase().includes(query) &&
                !selected.has(tagKey(tag.name)),
            )
            .slice(0, 12)
        : [];
      menu.classList.toggle("d-none", !matches.length);
      menu.replaceChildren(
        ...matches.map((tag) => {
          const button = node("button", "tag-choice", tag.name);
          button.type = "button";
          button.style.setProperty("--tag-color", tagColour(tag.name));
          button.addEventListener("click", () =>
            replaceCurrentTag(input, tag.name),
          );
          return button;
        }),
      );
    }

    function renderTagChoices() {
      const host = $("#tagChoices");
      const input = $("#tagsInput");
      if (!host || !input) return;
      const selected = tagsFromInput(input);
      if (!selected.length)
        host.replaceChildren(
          node(
            "span",
            "small text-body-secondary",
            "No tags selected. Type to create or choose an existing tag.",
          ),
        );
      else
        host.replaceChildren(
          ...selected.flatMap((tag) => {
            const pill = paintTag(
              node("span", "badge rounded-pill me-1 tag-selected-pill", tag),
              tag,
            );
            const remove = node("button", "tag-remove");
            remove.type = "button";
            remove.setAttribute("aria-label", `Remove ${tag}`);
            remove.disabled = !page.diagram?.can_write;
            remove.append(icon("bi-x"));
            remove.addEventListener("click", () => {
              setTagsOnInput(
                input,
                tagsFromInput(input).filter((t) => tagKey(t) !== tagKey(tag)),
              );
              renderTagChoices();
            });
            return [pill, remove];
          }),
        );
      renderTagSuggestions();
    }

    async function loadTagCatalog() {
      const data = await api("/api/v1/tags");
      tagCatalog = (data.items || []).filter(
        (tag) => typeof tag?.name === "string",
      );
      tagMap = new Map(tagCatalog.map((tag) => [tagKey(tag.name), tag]));
      $("#tagSuggestions")?.replaceChildren(
        ...tagCatalog.map((tag) => new Option(tag.name)),
      );
      renderTagChoices();
    }

    // The diagram's tags under its title, each linking to its diagrams.
    function renderTagDisplay() {
      const display = $("#diagramTagsDisplay");
      if (!display) return;
      const tags = page.diagram?.tags || [];
      display.replaceChildren(...tags.map(tagLinkNode));
      display.classList.toggle("d-none", !tags.length);
    }

    // --- Details ---------------------------------------------------------------

    // The folder choices, keeping a folder the person has chosen but not
    // yet saved.
    function renderFolderSelect() {
      const sel = $("#folderInput");
      if (!sel) return;
      fillFolderSelect(sel, folders, {
        value: folderChosen ? sel.value : page.diagram?.folder_id || "",
      });
    }

    async function loadFolders() {
      const data = await api("/api/v1/folders");
      folders = data.items || [];
      renderFolderSelect();
    }

    const DETAIL_FIELDS = {
      name: "#nameInput",
      description: "#descriptionInput",
      tags: "#tagsInput",
      folder: "#folderInput",
    };

    function detailsOf(diagram) {
      return {
        name: String(diagram.name || ""),
        description: String(diagram.description || ""),
        tags: (diagram.tags || []).join(", "),
        folder: String(diagram.folder_id || ""),
      };
    }

    function detailsInForm() {
      return {
        name: $("#nameInput").value.trim(),
        description: $("#descriptionInput").value,
        tags: tagsFromInput($("#tagsInput")).join(", "),
        folder: folderChosen ? $("#folderInput").value : savedDetails?.folder,
      };
    }

    // The fields the person has changed since the details were last saved.
    function changedDetails() {
      if (!savedDetails) return [];
      const now = detailsInForm();
      return Object.keys(DETAIL_FIELDS).filter(
        (key) => now[key] !== savedDetails[key],
      );
    }

    function detailsDirty() {
      return changedDetails().length > 0;
    }

    function detailsEdited() {
      const dirty = detailsDirty();
      $("#saveMetaBtn").disabled = !dirty || !page.diagram?.can_write;
      $("#detailsState").textContent = dirty ? "Unsaved changes" : "";
    }

    // The details form from the diagram's details. A field the person has
    // changed and not yet saved keeps their change through a refresh (a
    // rename from the title, a lock taken); the others follow the details.
    function renderDetailsForm() {
      const diagram = page.diagram;
      if (!diagram) return;
      renderTagDisplay();
      const writable = Boolean(diagram.can_write);
      for (const field of [
        "#nameInput",
        "#descriptionInput",
        "#tagsInput",
        "#folderInput",
      ])
        $(field).disabled = !writable;
      $("#saveMetaBtn").classList.toggle("d-none", !writable);
      const fresh = detailsOf(diagram);
      const changed = new Set(changedDetails());
      if (!changed.has("folder")) folderChosen = false;
      for (const [key, selector] of Object.entries(DETAIL_FIELDS)) {
        if (changed.has(key)) continue;
        if (key === "folder") renderFolderSelect();
        else $(selector).value = fresh[key];
      }
      savedDetails = fresh;
      renderTagChoices();
      detailsEdited();
      if (!writable)
        $("#detailsState").textContent =
          "You can view these details but not change them.";
    }

    // --- The text alternative ---------------------------------------------------

    function accessibilityType() {
      if (isFlowchart()) return "flowchart";
      if (isSequence()) return "sequence";
      return null;
    }

    function showAccessibility(type, { force = false } = {}) {
      const now = MERMAID_SOURCE.accessibility(page.sourceText(type), type);
      for (const [selector, value] of [
        ["#accTitleInput", now.title],
        ["#accDescrInput", now.description],
      ]) {
        const field = $(selector);
        // A field being typed in keeps what is typed until it is left.
        if (force || document.activeElement !== field) field.value = value;
      }
    }

    // The fields from the source, for the types Mermaid gives a text
    // alternative.
    function renderAccessibility() {
      const type = accessibilityType();
      $("#accessibilitySection")?.classList.toggle("d-none", !type);
      if (!type) return;
      const writable = Boolean(page.diagram?.can_write) && !page.lockedOut;
      $("#accTitleInput").readOnly = !writable;
      $("#accDescrInput").readOnly = !writable;
      showAccessibility(type);
    }

    // The fields into the source, as one edit the source editor can undo.
    function writeAccessibility() {
      const type = accessibilityType();
      if (!type || !page.diagram?.can_write) return;
      if (page.refuseWhileLockedOut()) {
        showAccessibility(type, { force: true });
        return;
      }
      const { changes } = MERMAID_SOURCE.accessibilityEdit(
        page.sourceText(type),
        type,
        {
          title: $("#accTitleInput").value,
          description: $("#accDescrInput").value,
        },
      );
      if (changes.length) page.editSource(changes, { type });
      showAccessibility(type, { force: true });
    }

    async function saveDetails() {
      const name = $("#nameInput").value.trim();
      if (!name) {
        toast("A diagram needs a name.", "warning");
        $("#nameInput").focus();
        return;
      }
      // Only what changed is sent, so nothing else is overwritten.
      const changed = new Set(changedDetails());
      const body = {};
      if (changed.has("name")) body.name = name;
      if (changed.has("description"))
        body.description = $("#descriptionInput").value;
      if (changed.has("tags")) body.tags = tagsFromInput($("#tagsInput"));
      if (changed.has("folder"))
        body.folder_id = $("#folderInput").value || null;
      const updated = await api(`/api/v1/diagrams/${encodeURIComponent(id)}`, {
        method: "PATCH",
        body,
      });
      savedDetails = null;
      folderChosen = false;
      showDetails(updated);
      toast("Details saved.", "success");
      await loadTagCatalog().catch(() => {});
    }

    // --- Selection and links -------------------------------------------------

    function itemLabel() {
      if (isFlowchart()) return "flowchart item";
      if (isSequence()) return "sequence item";
      return "BPMN element";
    }

    // The BPMN element `elementId` names in the modeller, or null.
    function bpmnElement(elementId) {
      try {
        return page.modeler?.get("elementRegistry")?.get(elementId) || null;
      } catch (_) {
        return null;
      }
    }

    // Whether the drawing shown now has the element: a flowchart's or
    // sequence diagram's drawn items, a BPMN diagram's modelled elements.
    function onDrawing(elementId) {
      if (isSequence() || isFlowchart())
        return page.renderedDiagramTargets.has(elementId);
      if (isCanvas()) return false;
      return Boolean(bpmnElement(elementId));
    }

    function elementLabel(elementId) {
      if (isSequence() || isFlowchart())
        return page.renderedDiagramTargets.get(elementId)?.label || elementId;
      const name = bpmnElement(elementId)?.businessObject?.name;
      return typeof name === "string" && name.trim() ? name.trim() : elementId;
    }

    // --- Whether an element is in the saved version --------------------------
    // An element added in the editor and not yet saved can be linked and
    // commented on; others see it once a version holds it. The saved
    // version's elements are read from what the page keeps of it: a
    // flowchart's saved source (its node ids), a sequence diagram's saved
    // drawing (its items, read as the shown drawing's are), a BPMN diagram's
    // saved XML (the ids of its elements). When that cannot be read, nothing
    // is said.

    const RENDERED = window.MIDENA_RENDERED;
    let savedIds = { key: null, ids: null };

    function readSavedIds(type, saved) {
      if (type === "flowchart")
        return new Set(
          page.FLOWCHART.parseFlowchart(saved).nodes.map((entry) =>
            RENDERED.makeElementId("flowchart", entry.id),
          ),
        );
      if (type === "sequence")
        return RENDERED.drawingElementIds(saved, "sequence");
      const doc = new DOMParser().parseFromString(saved, "application/xml");
      if (doc.getElementsByTagName("parsererror").length) return null;
      const ids = new Set();
      for (const element of doc.getElementsByTagName("*")) {
        const value = element.getAttribute("id");
        if (value) ids.add(value);
      }
      return ids;
    }

    function savedElementIds() {
      const type = page.diagramType;
      if (type === "canvas") return null;
      const saved =
        type === "sequence" ? page.diagram?.svg_xml : page.savedSource;
      if (typeof saved !== "string" || !saved.trim()) return null;
      const key = `${type}\u0000${saved}`;
      if (savedIds.key !== key) {
        let ids = null;
        try {
          ids = readSavedIds(type, saved);
        } catch (_) {
          ids = null;
        }
        savedIds = { key, ids };
      }
      return savedIds.ids;
    }

    // True when the element is known to be missing from the saved version;
    // false when it is there or when that cannot be told.
    function unsavedElement(elementId) {
      if (!elementId) return false;
      const ids = savedElementIds();
      return Boolean(ids) && !ids.has(elementId);
    }

    // The notes in the forms (diagram.html), said again once the link or
    // comment is added.
    function sayUnsaved(selector, elementId) {
      if (unsavedElement(elementId))
        toast($(selector).textContent.trim(), "info");
    }

    function renderUnsavedNotes() {
      const unsaved = unsavedElement(page.selectedElementId);
      $("#entityLinkUnsavedNote").hidden = !unsaved || isCanvas();
      $("#commentUnsavedNote").hidden = !unsaved || isCanvas();
    }

    // --- The Links tab -----------------------------------------------------
    // Every element link is listed, grouped by its element: the selected
    // element's first and marked, with the form that adds to it; then the
    // other elements on the drawing; then links whose element the drawing
    // does not have, which can be deleted or moved to the selected element.

    function linkUrl(link) {
      return `/api/v1/entity-links/${encodeURIComponent(link.id)}`;
    }

    function linkText(link) {
      const text = node("div", "text-break");
      text.append(
        node(
          "div",
          "fw-semibold",
          String(link.label || link.entity_ref || "Link"),
        ),
        linkOrText(link.url, String(link.url || ""), "small"),
      );
      return text;
    }

    function linkRow(link) {
      const row = node(
        "li",
        "d-flex justify-content-between align-items-start gap-2 border rounded p-2 mb-2",
      );
      row.dataset.entityLink = String(link.id);
      row.append(
        linkText(link),
        deleteButton("Delete link", () => removeLink(link)),
      );
      return row;
    }

    // Why a link cannot be moved to the selected element now, or "".
    function moveRefusal() {
      if (!page.diagram?.can_write)
        return "You can view this diagram but not change its links.";
      if (page.lockedOut)
        return `${page.diagram?.locked_by || "Someone else"} is editing this diagram.`;
      if (!page.selectedElementId)
        return `Select a ${itemLabel()} on the drawing to move this link to it.`;
      return "";
    }

    function detachedRow(link) {
      const row = node("li", "border rounded p-2 mb-2");
      row.dataset.entityLink = String(link.id);
      const text = linkText(link);
      text.append(
        node(
          "div",
          "small text-body-secondary",
          `Attached to ${String(link.element_id || "")}`,
        ),
      );
      const actions = node("div", "d-flex flex-wrap gap-1 mt-2");
      const move = node(
        "button",
        "btn btn-sm btn-outline-secondary",
        "Move to selected element",
      );
      move.type = "button";
      move.dataset.moveLink = String(link.id);
      const refusal = moveRefusal();
      move.disabled = Boolean(refusal);
      move.title =
        refusal || `Move this link to ${elementLabel(page.selectedElementId)}`;
      move.addEventListener("click", () => moveLink(link));
      const remove = node("button", "btn btn-sm btn-outline-danger", "Delete");
      remove.type = "button";
      remove.dataset.deleteLink = String(link.id);
      remove.addEventListener("click", () => removeLink(link));
      actions.append(move, remove);
      row.append(text, actions);
      return row;
    }

    function linkGroup(elementId, links, { selected = false } = {}) {
      const group = node(
        "section",
        `entity-link-group mb-3${selected ? " entity-link-group-selected" : ""}`,
      );
      group.dataset.element = elementId;
      const heading = node("h3", "h6 small fw-semibold mb-2 text-break");
      heading.append(elementLabel(elementId));
      if (selected)
        heading.append(" ", node("span", "badge text-bg-primary", "Selected"));
      const list = node("ul", "list-unstyled mb-0");
      list.append(...links.map(linkRow));
      group.append(
        heading,
        links.length ? list : emptyNote("No links for this element."),
      );
      return group;
    }

    function detachedGroup(links) {
      const group = node("section", "entity-link-group entity-link-detached");
      group.append(
        node("h3", "h6 small fw-semibold mb-1", "Not on the drawing"),
        node(
          "p",
          "small text-body-secondary mb-2",
          "Its item may be in an unsaved draft, removed, or renamed.",
        ),
      );
      const list = node("ul", "list-unstyled mb-0");
      list.append(...links.map(detachedRow));
      group.append(list);
      return group;
    }

    function renderSelection() {
      const selected = page.selectedElementId;
      $("#selectionInfo").textContent = selected
        ? `Selected ${itemLabel()}: ${elementLabel(selected)}`
        : `Select a ${itemLabel()} to link it or attach comments.`;
      const byElement = new Map();
      for (const link of isCanvas() ? [] : page.links) {
        const key = String(link.element_id || "");
        if (!byElement.has(key)) byElement.set(key, []);
        byElement.get(key).push(link);
      }
      $("#entityLinks").replaceChildren(
        ...(selected
          ? [
              linkGroup(selected, byElement.get(selected) || [], {
                selected: true,
              }),
            ]
          : []),
      );
      const others = [];
      const detached = [];
      for (const [elementId, links] of byElement) {
        if (elementId === selected) continue;
        if (onDrawing(elementId)) others.push(linkGroup(elementId, links));
        else detached.push(...links);
      }
      if (detached.length) others.push(detachedGroup(detached));
      $("#otherEntityLinks").replaceChildren(...others);
      renderUnsavedNotes();
      renderLinkCount();
    }

    async function removeLink(link) {
      try {
        await api(linkUrl(link), { method: "DELETE" });
        await loadLinks();
      } catch (err) {
        if (err.status === 423) page.editLock?.blocked();
        toast(err.message, "error");
      }
    }

    // Moves a link whose element the drawing lacks to the selected element.
    async function moveLink(link) {
      const elementId = page.selectedElementId;
      if (!elementId || moveRefusal()) return;
      try {
        await api(linkUrl(link), {
          method: "PATCH",
          body: { element_id: elementId },
        });
        await loadLinks();
        toast("Link moved to the selected element.", "success");
      } catch (err) {
        if (err.status === 423) page.editLock?.blocked();
        toast(err.message, "error");
      }
    }

    function renderMetadataLinks() {
      $("#metadataLinkCount").textContent = String(page.metadataLinks.length);
      const host = $("#metadataLinks");
      if (!page.metadataLinks.length) {
        host.replaceChildren(emptyNote("No metadata links yet."));
        renderLinkCount();
        return;
      }
      host.replaceChildren(
        ...page.metadataLinks.map((link) => {
          const row = node(
            "div",
            "d-flex justify-content-between gap-2 border rounded p-2 mb-2",
          );
          const text = node("div", "text-break");
          text.append(
            linkOrText(link.url, String(link.label || ""), "fw-semibold"),
            node("div", "small text-body-secondary", String(link.url || "")),
          );
          if (link.notes)
            text.append(node("div", "small mt-1", String(link.notes)));
          const remove = deleteButton("Delete metadata link", async () => {
            try {
              await api(
                `/api/v1/metadata-links/${encodeURIComponent(link.id)}`,
                { method: "DELETE" },
              );
              await loadMetadataLinks();
            } catch (err) {
              toast(err.message, "error");
            }
          });
          remove.classList.add("align-self-start");
          row.append(text, remove);
          return row;
        }),
      );
      renderLinkCount();
    }

    function renderLinkCount() {
      const total =
        (isCanvas() ? 0 : page.links.length) + page.metadataLinks.length;
      setBadge("#linkCount", total, `${total} link${total === 1 ? "" : "s"}`);
    }

    async function loadLinks() {
      const data = await api(
        `/api/v1/diagrams/${encodeURIComponent(id)}/entity-links`,
      );
      page.links = data.items || [];
      renderSelection();
      page.applyEntityLinkDecorations();
    }

    async function loadMetadataLinks() {
      const data = await api(
        `/api/v1/diagrams/${encodeURIComponent(id)}/metadata-links`,
      );
      page.metadataLinks = data.items || [];
      renderMetadataLinks();
    }

    // --- Decorations on the drawing ---------------------------------------------

    function applyRenderedDiagramDecorations() {
      if (!isSequence() && !isFlowchart()) return;
      const svg = page.activeRenderedSvg();
      if (!svg || !window.MIDENA_RENDERED?.applySvgInteractions) return;
      page.renderedDiagramTargets = window.MIDENA_RENDERED.applySvgInteractions(
        {
          svg,
          diagramType: page.diagramType,
          links: page.links,
          comments: page.comments,
          selectedElementId: page.selectedElementId,
          selectable: !page.editorCollapsed,
          openTargetLinks: page.editorCollapsed,
          onSelect: (elementId) => {
            page.selectedElement = null;
            page.selectedElementId = elementId;
            applyRenderedDiagramDecorations();
          },
          onCommentClick: (comment) => {
            page.selectedElement = null;
            page.selectedElementId = comment.element_id || null;
            applyRenderedDiagramDecorations();
            if (comment?.id) highlightComment(comment.id);
          },
        },
      );
      // The drawing's items name the links' groups and tell which links
      // the drawing lacks.
      renderSelection();
    }

    function applyAllDecorations() {
      if (isSequence() || isFlowchart()) {
        applyRenderedDiagramDecorations();
        return;
      }
      page.applyEntityLinkDecorations();
      page.applyCommentDecorations();
      renderSelection();
    }

    // --- Comments ----------------------------------------------------------------

    // The comments as loaded, less those deleted and waiting out their Undo.
    let loadedComments = [];

    function publishComments() {
      page.comments = loadedComments.filter(
        (c) => !pendingDeletes.has(String(c.id)),
      );
    }

    function commentShown(comment) {
      if (commentFilter === "open") return !comment.is_resolved;
      if (commentFilter === "resolved") return Boolean(comment.is_resolved);
      return true;
    }

    function commentCard(c) {
      const card = node(
        "article",
        `comment-card border rounded p-2 mb-2${c.is_resolved ? " comment-resolved" : ""}`,
      );
      card.id = `comment-${c.id}`;
      const top = node("div", "d-flex justify-content-between gap-2");
      top.append(
        node("strong", "", String(c.username || "user")),
        node("small", "text-body-secondary", formatDate(c.created_at)),
      );
      const where = c.element_id
        ? `Element ${elementLabel(c.element_id)}`
        : "Diagram-level comment";
      const actions = node("div", "d-flex gap-1 mt-2");
      const resolve = node(
        "button",
        "btn btn-sm btn-outline-secondary",
        c.is_resolved ? "Reopen" : "Resolve",
      );
      resolve.type = "button";
      resolve.dataset.resolveComment = String(c.id);
      resolve.addEventListener("click", () =>
        resolveComment(c, !c.is_resolved),
      );
      const remove = node("button", "btn btn-sm btn-outline-danger", "Delete");
      remove.type = "button";
      remove.dataset.deleteComment = String(c.id);
      remove.addEventListener("click", () => deleteComment(c.id));
      actions.append(resolve, remove);
      card.append(
        top,
        node("div", "comment-body", String(c.body ?? "")),
        node(
          "div",
          "small text-body-secondary",
          `${where}${c.is_resolved ? " · resolved" : ""}`,
        ),
        actions,
      );
      return card;
    }

    function renderComments() {
      const open = page.comments.filter((c) => !c.is_resolved).length;
      setBadge(
        "#commentCount",
        open,
        `${open} open comment${open === 1 ? "" : "s"}`,
      );
      const shown = page.comments.filter(commentShown);
      const empty = {
        open: page.comments.length ? "No open comments." : "No comments yet.",
        resolved: "No resolved comments.",
        all: "No comments yet.",
      }[commentFilter];
      $("#comments").replaceChildren(
        ...(shown.length ? shown.map(commentCard) : [emptyNote(empty)]),
      );
      page.applyCommentDecorations();
    }

    async function loadComments() {
      const data = await api(
        `/api/v1/diagrams/${encodeURIComponent(id)}/comments`,
      );
      loadedComments = data.items || [];
      publishComments();
      renderComments();
    }

    async function resolveComment(comment, resolved) {
      try {
        await api(`/api/v1/comments/${encodeURIComponent(comment.id)}`, {
          method: "PATCH",
          body: { is_resolved: resolved },
        });
        await loadComments();
        toast(resolved ? "Comment resolved." : "Comment reopened.", "success");
      } catch (err) {
        toast(err.message, "error");
      }
    }

    // A deleted comment goes from the list at once and is deleted when its
    // Undo runs out, or when the page goes, whichever comes first.
    function deleteComment(commentId) {
      const key = String(commentId);
      if (pendingDeletes.has(key)) return;
      pendingDeletes.set(
        key,
        window.setTimeout(() => commitDelete(key), UNDO_MS),
      );
      publishComments();
      renderComments();
      toast("Comment deleted.", "info", {
        delay: UNDO_MS,
        action: { label: "Undo", onClick: () => undoDelete(key) },
      });
    }

    function undoDelete(key) {
      if (!pendingDeletes.has(key)) return;
      window.clearTimeout(pendingDeletes.get(key));
      pendingDeletes.delete(key);
      publishComments();
      renderComments();
      toast("Comment restored.", "success");
    }

    async function commitDelete(key, { keepalive = false } = {}) {
      if (!pendingDeletes.has(key)) return;
      window.clearTimeout(pendingDeletes.get(key));
      pendingDeletes.delete(key);
      try {
        await api(`/api/v1/comments/${encodeURIComponent(key)}`, {
          method: "DELETE",
          keepalive,
        });
      } catch (err) {
        if (keepalive) return;
        toast(`The comment could not be deleted: ${err.message}`, "error");
      }
      if (keepalive) return;
      loadedComments = loadedComments.filter((c) => String(c.id) !== key);
      await loadComments().catch((err) => toast(err.message, "warning"));
    }

    // Shows a comment's card, opening the inspector at the Comments tab.
    function highlightComment(commentId) {
      const comment = page.comments.find(
        (c) => String(c.id) === String(commentId),
      );
      if (comment && !commentShown(comment)) setCommentFilter("all");
      openInspector("comments");
      const card = document.getElementById(`comment-${commentId}`);
      if (!card) return;
      card.scrollIntoView?.({
        behavior: window.MIDENA.scrollBehaviour(),
        block: "center",
      });
      card.classList.remove("midena-comment-card-flash");
      void card.offsetWidth;
      card.classList.add("midena-comment-card-flash");
      window.setTimeout(
        () => card.classList.remove("midena-comment-card-flash"),
        1700,
      );
    }

    function setCommentFilter(value) {
      commentFilter = ["open", "resolved", "all"].includes(value)
        ? value
        : "open";
      for (const input of document.querySelectorAll(
        'input[name="commentFilter"]',
      ))
        input.checked = input.value === commentFilter;
      renderComments();
    }

    // --- The inspector's tabs ----------------------------------------------------

    function remembered() {
      try {
        const stored = JSON.parse(
          window.localStorage.getItem(STORAGE_KEY) || "{}",
        );
        return stored && typeof stored === "object" ? stored : {};
      } catch (_) {
        return {};
      }
    }

    function remember(change) {
      try {
        window.localStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ ...remembered(), ...change }),
        );
      } catch (_) {
        /* the choice lasts for this visit only */
      }
    }

    function setBadge(selector, count, label) {
      const badge = $(selector);
      if (!badge) return;
      badge.textContent = String(count);
      badge.classList.toggle("d-none", !count);
      badge.title = label;
      badge.setAttribute("aria-label", label);
    }

    function tabButtons() {
      return [...document.querySelectorAll("[data-inspector-tab]")];
    }

    function currentTab() {
      return (
        tabButtons().find((b) => b.getAttribute("aria-selected") === "true")
          ?.dataset.inspectorTab || "details"
      );
    }

    function selectTab(name, { focus = false } = {}) {
      const chosen = TABS.includes(name) ? name : "details";
      for (const button of tabButtons()) {
        const on = button.dataset.inspectorTab === chosen;
        button.classList.toggle("active", on);
        button.setAttribute("aria-selected", on ? "true" : "false");
        button.tabIndex = on ? 0 : -1;
        const pane = document.getElementById(
          button.getAttribute("aria-controls"),
        );
        if (pane) pane.hidden = !on;
        if (on && focus) button.focus();
      }
      remember({ tab: chosen });
    }

    // Arrow keys, Home and End move between tabs, as in any tab list.
    function tabKey(event) {
      const buttons = tabButtons();
      const at = buttons.indexOf(event.currentTarget);
      const next = {
        ArrowRight: at + 1,
        ArrowLeft: at - 1,
        Home: 0,
        End: buttons.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const target = buttons[(next + buttons.length) % buttons.length];
      selectTab(target.dataset.inspectorTab, { focus: true });
    }

    function inspectorOpen() {
      return !$("#diagramSidebar")?.classList.contains("d-none");
    }

    // Whether the inspector lies over the page (pages/diagram.js).
    function overPage() {
      return Boolean(
        $("#diagramWorkspace")?.classList.contains("compact-view"),
      );
    }

    function setSidebarExpanded(expanded, { keep = false } = {}) {
      const workspace = $("#diagramWorkspace");
      const editor = $("#editorCol");
      const sidebar = $("#diagramSidebar");
      const button = $("#toggleSidebarBtn");
      const wasOpen = inspectorOpen();
      workspace?.classList.toggle("sidebar-collapsed", !expanded);
      workspace?.classList.toggle("sidebar-expanded", expanded);
      editor?.classList.toggle("col-xl-12", !expanded);
      editor?.classList.toggle("col-xl-9", expanded);
      sidebar?.classList.toggle("d-none", !expanded);
      if (button) {
        button.setAttribute("aria-expanded", expanded ? "true" : "false");
        button.classList.toggle("active", expanded);
        button.title = expanded ? "Hide the inspector" : "Show the inspector";
      }
      if (keep) remember({ open: expanded });
      if (expanded && !wasOpen && overPage()) {
        inspectorOpener = document.activeElement;
        tabButtons()
          .find((b) => b.getAttribute("aria-selected") === "true")
          ?.focus();
      } else if (!expanded && wasOpen) {
        const opener = inspectorOpener;
        inspectorOpener = null;
        const focus = document.activeElement;
        if (
          opener &&
          (!focus || focus === document.body || sidebar?.contains(focus))
        )
          window.MIDENA.focusOpener(opener);
      }
      refreshEditorPreviewLayout();
    }

    function openInspector(tab) {
      if (tab) selectTab(tab);
      if (!inspectorOpen()) setSidebarExpanded(true, { keep: true });
    }

    // Open at first when this browser last left it open, or, failing that,
    // on a wide screen (on any screen when the account asks for it).
    function openAtFirst() {
      const stored = remembered().open;
      if (typeof stored === "boolean") return stored;
      if (prefs.diagram_sidebar_collapsed_by_default === false) return true;
      return window.innerWidth >= WIDE_SCREEN;
    }

    // --- Binding -------------------------------------------------------------------

    function bindSidebar() {
      for (const button of tabButtons()) {
        button.addEventListener("click", () =>
          selectTab(button.dataset.inspectorTab),
        );
        button.addEventListener("keydown", tabKey);
      }
      selectTab(remembered().tab);
      setSidebarExpanded(openAtFirst());
      $("#toggleSidebarBtn")?.addEventListener("click", () =>
        setSidebarExpanded(!inspectorOpen(), { keep: true }),
      );
      $("#closeInspectorBtn")?.addEventListener("click", () =>
        setSidebarExpanded(false, { keep: true }),
      );
      $("#diagramSidebar")?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Escape" || ev.defaultPrevented || !overPage()) return;
        ev.preventDefault();
        setSidebarExpanded(false, { keep: true });
      });
      for (const selector of ["#accTitleInput", "#accDescrInput"])
        $(selector)?.addEventListener("change", writeAccessibility);
      $("#accTitleInput")?.addEventListener("keydown", (ev) => {
        if (ev.key !== "Enter") return;
        ev.preventDefault();
        writeAccessibility();
      });

      $("#detailsForm").addEventListener("submit", (ev) => {
        ev.preventDefault();
        if ($("#saveMetaBtn").disabled) return;
        saveDetails().catch((err) => toast(err.message, "error"));
      });
      $("#detailsForm").addEventListener("input", detailsEdited);
      $("#detailsForm").addEventListener("change", detailsEdited);
      $("#folderInput").addEventListener("change", () => {
        folderChosen = true;
        detailsEdited();
      });
      const tags = $("#tagsInput");
      tags.addEventListener("input", renderTagChoices);
      tags.addEventListener("focus", renderTagChoices);
      tags.addEventListener("blur", () =>
        window.setTimeout(
          () => $("#tagSuggestionsMenu")?.classList.add("d-none"),
          180,
        ),
      );

      for (const input of document.querySelectorAll(
        'input[name="commentFilter"]',
      ))
        input.addEventListener("change", () => setCommentFilter(input.value));
      $("#commentForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const body = $("#commentBody").value.trim();
        if (!body) {
          toast("Write a comment first.", "warning");
          return;
        }
        try {
          const elementId = page.selectedElementId || null;
          await api(`/api/v1/diagrams/${encodeURIComponent(id)}/comments`, {
            method: "POST",
            body: { body, element_id: elementId },
          });
          $("#commentBody").value = "";
          if (commentFilter === "resolved") setCommentFilter("open");
          await loadComments();
          toast("Comment added to the diagram.", "success");
          sayUnsaved("#commentUnsavedNote", elementId);
        } catch (err) {
          toast(err.message, "error");
        }
      });
      // Comments still within their Undo are deleted as the page goes.
      window.addEventListener("pagehide", () => {
        for (const key of [...pendingDeletes.keys()])
          commitDelete(key, { keepalive: true });
      });

      $("#entityLinkForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        if (!page.selectedElementId) {
          toast("Select a diagram element first.", "warning");
          return;
        }
        const elementId = page.selectedElementId;
        try {
          await api(`/api/v1/diagrams/${encodeURIComponent(id)}/entity-links`, {
            method: "POST",
            body: {
              element_id: elementId,
              label: $("#entityLabel").value,
              url: $("#entityUrl").value,
            },
          });
          $("#entityLinkForm").reset();
          await loadLinks();
          sayUnsaved("#entityLinkUnsavedNote", elementId);
        } catch (err) {
          if (err.status === 423) page.editLock?.blocked();
          toast(err.message, "error");
        }
      });
      $("#metadataLinkForm").addEventListener("submit", async (ev) => {
        ev.preventDefault();
        try {
          await api(
            `/api/v1/diagrams/${encodeURIComponent(id)}/metadata-links`,
            {
              method: "POST",
              body: {
                label: $("#metadataLabel").value,
                url: $("#metadataUrl").value,
                notes: $("#metadataNotes").value || null,
              },
            },
          );
          $("#metadataLinkForm").reset();
          await loadMetadataLinks();
          toast("Metadata link added.", "success");
        } catch (err) {
          toast(err.message, "error");
        }
      });
    }

    return Object.freeze({
      applyAllDecorations,
      applyRenderedDiagramDecorations,
      bindSidebar,
      currentTab,
      highlightComment,
      loadComments,
      loadFolders,
      loadTagCatalog,
      openInspector,
      renderDetailsForm,
      renderFolderSelect,
      renderAccessibility,
      renderMetadataLinks,
      renderSelection,
      renderTagChoices,
      setBadge,
      setSidebarExpanded,
    });
  }

  window.MIDENA_DIAGRAM_SIDEBAR = Object.freeze({ create });
})();
