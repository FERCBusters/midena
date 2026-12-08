// The diagram list: search, folders, a list or grid of the diagrams this
// account may read, the diagrams it opened lately, and the New diagram
// dialog, which creates a diagram in one click from a type or a template.
// Names, descriptions and tags are placed as text or escaped; a drawing
// (a grid thumbnail or a template preview) is shown only as an image that
// MIDENA_RENDERED.svgImageFromMarkup builds. The API decides who may read
// and create what; this page only chooses what to offer.
(async () => {
  const {
    api,
    requireAuth,
    toast,
    escapeHtml,
    formatDate,
    isAdmin,
    fillFolderSelect,
    runBusy,
    recentDiagrams,
    rememberDiagram,
    replaceRecentDiagrams,
  } = window.MIDENA;
  // The design system's folder tree (mosp-shell.js runs first: this script
  // is deferred after it).
  const { mountFolderTree, FOLDER_ALL, FOLDER_UNFILED } = window.mospUi;
  const me = await requireAuth();
  const permissions = new Set(me?.permissions || []);
  // Who may arrange folders; the server decides, this only chooses what is offered.
  const canManageFolders = isAdmin() || permissions.has("folder.manage");
  // Who may create diagrams, likewise.
  const canCreate = isAdmin() || permissions.has("diagram.write");
  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const $ = (id) => document.getElementById(id);
  const state = {
    offset: 0,
    limit: 50,
    folders: [],
    // The folder the tree has open: FOLDER_ALL, FOLDER_UNFILED or a folder's UUID.
    view: FOLDER_ALL,
    selectedTags: new Set(),
    tags: [],
    tagMap: new Map(),
    // The diagrams the list shows now.
    items: [],
  };
  const newDiagramAi = { type: null, messages: [], lastCode: "", status: null };
  // The templates offered for each diagram type, as the API lists them.
  const templatesByType = new Map();
  // Each type's name in the list and the colour of its badge.
  const TYPE_BADGES = {
    bpmn: ["BPMN", "text-bg-primary"],
    sequence: ["Web sequence", "text-bg-info"],
    flowchart: ["Flowchart", "text-bg-success"],
    canvas: ["Canvas", "text-bg-warning"],
  };
  // The types a diagram can be started as, in the order they are offered.
  const TYPES = [
    {
      type: "flowchart",
      label: "Flowchart",
      untitled: "Untitled flowchart",
      icon: "bi-diagram-3",
      about: "Boxes and arrows, written as text or drawn.",
    },
    {
      type: "sequence",
      label: "Web sequence",
      untitled: "Untitled web sequence diagram",
      icon: "bi-arrow-left-right",
      about: "Messages between people and systems over time.",
    },
    {
      type: "bpmn",
      label: "BPMN",
      untitled: "Untitled BPMN diagram",
      icon: "bi-bezier2",
      about: "Business processes in BPMN 2.0.",
    },
    {
      type: "canvas",
      label: "Canvas (free layout)",
      untitled: "Untitled canvas",
      icon: "bi-easel",
      about: "Shapes and connectors placed freely.",
    },
  ];
  const TYPE_INFO = new Map(TYPES.map((info) => [info.type, info]));
  const modal = new bootstrap.Modal($("diagramModal"));

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text ?? "");
    return node;
  }

  function icon(name) {
    const node = element("i", `bi ${name}`);
    node.setAttribute("aria-hidden", "true");
    return node;
  }

  function diagramHref(id) {
    return `/diagram.html?id=${encodeURIComponent(id)}`;
  }

  function tagKey(value) {
    return String(value || "")
      .trim()
      .toLowerCase();
  }

  function tagColour(name) {
    return state.tagMap.get(tagKey(name))?.color || "#f8f9fa";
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

  function tagSearchUrl(name) {
    return `/index.html?tag=${encodeURIComponent(String(name || "").trim())}`;
  }

  function tagBadge(name, extra = "") {
    const color = tagColour(name);
    const textColor = textColourForBackground(color);
    return `<span class="badge rounded-pill me-1 ${extra}" style="background-color:${escapeHtml(color)}; color:${textColor};">${escapeHtml(name)}</span>`;
  }

  function tagLinkBadge(name, extra = "") {
    const color = tagColour(name);
    const textColor = textColourForBackground(color);
    const label = escapeHtml(name);
    return `<a class="badge rounded-pill me-1 tag-link-pill ${extra}" href="${tagSearchUrl(name)}" target="_blank" rel="noopener noreferrer" title="Open diagrams tagged ${label}" style="background-color:${escapeHtml(color)}; color:${textColor};">${label}<i class="bi bi-box-arrow-up-right ms-1" aria-hidden="true"></i></a>`;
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
  }

  function appendTagToInput(input, tag) {
    setTagsOnInput(input, [...tagsFromInput(input), tag]);
    input.focus();
    renderDiagramTagChoices();
  }

  function replaceCurrentTag(input, tag) {
    const parts = input.value.split(",");
    parts[parts.length - 1] = ` ${tag}`;
    setTagsOnInput(input, parts);
    input.focus();
    renderDiagramTagChoices();
  }

  function currentTagQuery(input) {
    return String(input.value.split(",").pop() || "")
      .trim()
      .toLowerCase();
  }

  function renderDiagramTagSuggestions() {
    const menu = document.getElementById("diagramTagSuggestionsMenu");
    const input = document.getElementById("diagramTags");
    if (!menu || !input) return;
    const query = currentTagQuery(input);
    const selected = new Set(tagsFromInput(input).map(tagKey));
    const matches = query
      ? state.tags
          .filter(
            (tag) =>
              tag.name.toLowerCase().includes(query) &&
              !selected.has(tagKey(tag.name)),
          )
          .slice(0, 12)
      : [];
    menu.classList.toggle("d-none", !matches.length);
    menu.innerHTML = matches
      .map(
        (tag) =>
          `<button class="tag-choice" type="button" data-suggest-tag="${escapeHtml(tag.name)}" style="--tag-color:${escapeHtml(tag.color)}">${escapeHtml(tag.name)}</button>`,
      )
      .join("");
    menu
      .querySelectorAll("[data-suggest-tag]")
      .forEach((btn) =>
        btn.addEventListener("click", () =>
          replaceCurrentTag(input, btn.dataset.suggestTag),
        ),
      );
  }

  function renderDiagramTagChoices() {
    const host = document.getElementById("diagramTagChoices");
    const input = document.getElementById("diagramTags");
    if (!host || !input) return;
    const selected = tagsFromInput(input);
    host.innerHTML =
      selected
        .map(
          (tag) =>
            `${tagBadge(tag, "tag-selected-pill")}<button class="tag-remove" type="button" aria-label="Remove ${escapeHtml(tag)}" data-remove-input-tag="${escapeHtml(tag)}"><i class="bi bi-x"></i></button>`,
        )
        .join("") ||
      '<span class="small text-body-secondary">No tags selected. Type to create or choose an existing tag.</span>';
    host.querySelectorAll("[data-remove-input-tag]").forEach((btn) =>
      btn.addEventListener("click", () => {
        setTagsOnInput(
          input,
          tagsFromInput(input).filter(
            (tag) => tagKey(tag) !== tagKey(btn.dataset.removeInputTag),
          ),
        );
        renderDiagramTagChoices();
      }),
    );
    renderDiagramTagSuggestions();
  }

  function bindDiagramTagInput() {
    const input = document.getElementById("diagramTags");
    if (!input || input.dataset.tagEditorBound) return;
    input.dataset.tagEditorBound = "1";
    input.addEventListener("input", renderDiagramTagChoices);
    input.addEventListener("focus", renderDiagramTagChoices);
    input.addEventListener("blur", () =>
      window.setTimeout(
        () =>
          document
            .getElementById("diagramTagSuggestionsMenu")
            ?.classList.add("d-none"),
        180,
      ),
    );
  }

  async function loadTagCatalog() {
    const data = await api("/api/v1/tags");
    state.tags = data.items || [];
    state.tagMap = new Map(state.tags.map((tag) => [tagKey(tag.name), tag]));
    const datalist = document.getElementById("tagSuggestions");
    if (datalist)
      datalist.innerHTML = state.tags
        .map((tag) => `<option value="${escapeHtml(tag.name)}"></option>`)
        .join("");
    renderDiagramTagChoices();
  }

  // The folder tree beside the list: choosing a folder lists what is filed
  // in it, and folder managers arrange folders and drag diagrams onto them.
  let restoring = false;
  const folderTree = mountFolderTree({
    panel: document.getElementById("folderPanel"),
    canManage: canManageFolders,
    labels: { tree: "Diagram folders", all: "All diagrams" },
    source: {
      list: async () => {
        const data = await api("/api/v1/folders");
        state.folders = data?.items || [];
        state.counts = {
          all: Number(data?.total) || 0,
          unfiled: Number(data?.unfiled_count) || 0,
        };
        return state.folders.map((folder) => ({
          ...folder,
          count: folder.diagram_count,
        }));
      },
      create: (body) => api("/api/v1/folders", { method: "POST", body }),
      update: (folder, body) =>
        api(`/api/v1/folders/${encodeURIComponent(folder.id)}`, {
          method: "PATCH",
          body,
        }),
      remove: (folder) =>
        api(`/api/v1/folders/${encodeURIComponent(folder.id)}`, {
          method: "DELETE",
        }),
      file: (diagram, folderId) =>
        api(`/api/v1/diagrams/${encodeURIComponent(diagram.id)}`, {
          method: "PATCH",
          body: { folder_id: folderId },
        }),
    },
    removeMessage: (folder) =>
      `Delete the folder “${folder.name}”? The diagrams in it become unfiled. A folder with folders inside it is kept until they are moved out.`,
    notify: (message, tone) =>
      toast(message, tone === "danger" ? "error" : tone),
    onSelect: (view) => {
      state.view = view;
      state.offset = 0;
      renderFolderPath();
      syncFolderUrl(!restoring);
      loadDiagrams().catch((err) => toast(err.message, "error"));
    },
    onChange: async () => {
      fillDiagramFolderSelect();
      await loadDiagrams();
    },
  });
  if (canManageFolders) {
    folderTree.attachItemRows(document.getElementById("diagramRows"));
    folderTree.attachItemRows(document.getElementById("diagramGrid"));
    document.getElementById("folderHint").textContent =
      "Choose a folder to see what is filed in it. Drag diagrams and folders onto a folder to move them.";
    document.getElementById("folderDetailsLink").hidden = false;
  }

  function fillDiagramFolderSelect() {
    fillFolderSelect(document.getElementById("diagramFolder"), state.folders);
  }

  // The address of a view, so a folder can be bookmarked and Back returns.
  function viewHref(view) {
    const params = new URLSearchParams(window.location.search || "");
    params.delete("folder_id");
    params.delete("unfiled");
    if (view === FOLDER_UNFILED) params.set("unfiled", "1");
    else if (view) params.set("folder_id", view);
    const query = params.toString();
    return `${window.location.pathname || "/index.html"}${query ? `?${query}` : ""}`;
  }

  function viewFromUrl() {
    const params = new URLSearchParams(window.location.search || "");
    if (params.get("unfiled") === "1") return FOLDER_UNFILED;
    const folder = params.get("folder_id") || "";
    return UUID.test(folder) ? folder.toLowerCase() : FOLDER_ALL;
  }

  function syncFolderUrl(push = false) {
    const url = viewHref(state.view);
    if (url === `${window.location.pathname}${window.location.search}`) return;
    try {
      window.history[push ? "pushState" : "replaceState"]({}, "", url);
    } catch (_) {}
  }

  // "All diagrams › Operations › Onboarding", each folder a button that opens it.
  function renderFolderPath() {
    const crumb = (text, target, current) => {
      const li = document.createElement("li");
      li.className = `breadcrumb-item${current ? " active" : ""}`;
      if (current) {
        li.setAttribute("aria-current", "location");
        li.textContent = text;
      } else {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn btn-link btn-sm p-0 align-baseline";
        button.textContent = text;
        button.addEventListener("click", () => folderTree.select(target));
        li.append(button);
      }
      return li;
    };
    const list = document.createElement("ol");
    list.className = "breadcrumb small mb-0";
    list.append(crumb("All diagrams", FOLDER_ALL, state.view === FOLDER_ALL));
    if (state.view === FOLDER_UNFILED)
      list.append(crumb("Unfiled", FOLDER_UNFILED, true));
    const trail = folderTree.trail(state.view);
    trail.forEach((folder, at) =>
      list.append(crumb(folder.name, folder.id, at === trail.length - 1)),
    );
    document.getElementById("folderPath").replaceChildren(list);
    // What the open folder holds, as its managers describe it.
    const open = state.folders.find((folder) => folder.id === state.view);
    const about = document.getElementById("folderAbout");
    about.textContent = open?.description || "";
    about.hidden = !open?.description;
    document.getElementById("folderDetailsLink").href = open
      ? `/folders.html?folder_id=${encodeURIComponent(open.id)}`
      : "/folders.html";
  }

  async function loadFolders() {
    await folderTree.load();
    fillDiagramFolderSelect();
  }

  // The folder panel can be put away, as in KEEN; the choice is kept.
  const FOLDERS_KEY = "midena.index.folders";
  function showFolders(open) {
    document.getElementById("folderColumn").hidden = !open;
    document.getElementById("showFolders").hidden = open;
    // Without the folders the list takes the whole row.
    document
      .getElementById("diagramListColumn")
      .classList.toggle("col-xl-9", open);
  }
  function remembered() {
    try {
      return window.localStorage.getItem(FOLDERS_KEY) !== "hidden";
    } catch (_) {
      return true;
    }
  }
  showFolders(remembered());
  for (const [id, open] of [
    ["hideFolders", false],
    ["showFolders", true],
  ])
    document.getElementById(id).addEventListener("click", () => {
      showFolders(open);
      try {
        window.localStorage.setItem(FOLDERS_KEY, open ? "shown" : "hidden");
      } catch (_) {}
      // The keyboard follows to the button that undoes the change.
      document.getElementById(open ? "hideFolders" : "showFolders").focus();
    });

  function tagPillStyle(color) {
    const textColor = textColourForBackground(color);
    return `background-color:${escapeHtml(color)}; color:${textColor}; border-color:${escapeHtml(color)};`;
  }

  function tagCountBadgeStyle(color) {
    const textColor = textColourForBackground(color);
    const badgeBg =
      textColor === "#ffffff" ? "rgba(255,255,255,.22)" : "rgba(0,0,0,.08)";
    return `background-color:${badgeBg}; color:${textColor};`;
  }

  function renderSelectedTags() {
    const host = document.getElementById("selectedTags");
    const tags = Array.from(state.selectedTags).sort((a, b) =>
      a.localeCompare(b),
    );
    host.innerHTML =
      tags
        .map(
          (tag) =>
            `<button class="btn btn-sm rounded-pill tag-filter-pill tag-filter-selected" style="${tagPillStyle(tagColour(tag))}" type="button" data-remove-tag="${escapeHtml(tag)}">${escapeHtml(tag)} <i class="bi bi-x"></i></button>`,
        )
        .join("") ||
      '<span class="small text-body-secondary">No tag filters selected.</span>';
    host.querySelectorAll("[data-remove-tag]").forEach((btn) =>
      btn.addEventListener("click", () => {
        state.selectedTags.delete(btn.dataset.removeTag);
        renderSelectedTags();
        loadTagCloud().catch(() => {});
        reload();
      }),
    );
  }

  async function loadTagCloud() {
    const data = await api("/api/v1/diagram-tags");
    const host = document.getElementById("tagCloud");
    host.innerHTML =
      (data.items || [])
        .map((item) => {
          const selected = state.selectedTags.has(item.tag);
          const color = item.color || tagColour(item.tag);
          return `<a class="btn btn-sm rounded-pill me-1 mb-1 tag-filter-pill ${selected ? "tag-filter-selected" : ""}" style="${tagPillStyle(color)}" href="${tagSearchUrl(item.tag)}" target="_blank" rel="noopener noreferrer" title="Open diagrams tagged ${escapeHtml(item.tag)}">${escapeHtml(item.tag)} <span class="badge" style="${tagCountBadgeStyle(color)}">${item.count}</span><i class="bi bi-box-arrow-up-right ms-1" aria-hidden="true"></i></a>`;
        })
        .join("") ||
      '<span class="small text-body-secondary">No tags yet.</span>';
  }

  function visibilityBadge(visibility) {
    const tone =
      visibility === "public"
        ? "text-bg-success"
        : visibility === "internal"
          ? "text-bg-info"
          : "text-bg-secondary";
    return `<span class="badge ${tone}">${escapeHtml(window.MIDENA.visibilityLabel(visibility))}</span>`;
  }

  // -- Searching and filtering ----------------------------------------------

  // The filters in the collapsible panel (the search box is always shown).
  function panelFilterCount() {
    return (
      ($("typeFilter").value ? 1 : 0) +
      ($("visibilityFilter").value ? 1 : 0) +
      state.selectedTags.size
    );
  }

  function filtersActive() {
    return Boolean($("q").value.trim()) || panelFilterCount() > 0;
  }

  function showFilterCount() {
    const count = panelFilterCount();
    const badge = $("filterCount");
    badge.textContent = String(count);
    badge.hidden = !count;
  }

  function bindSearchFiltersToggle() {
    const filters = $("searchFiltersBody");
    const button = $("searchFiltersToggle");
    const setExpanded = (expanded) =>
      button.setAttribute("aria-expanded", expanded ? "true" : "false");
    filters.addEventListener("shown.bs.collapse", () => setExpanded(true));
    filters.addEventListener("hidden.bs.collapse", () => setExpanded(false));
    setExpanded(filters.classList.contains("show"));
  }

  function reload() {
    state.offset = 0;
    showFilterCount();
    loadDiagrams().catch((err) => toast(err.message, "error"));
  }

  // Clears the search and every filter, keeping the open folder.
  function clearFilters() {
    $("q").value = "";
    $("typeFilter").value = "";
    $("visibilityFilter").value = "";
    state.selectedTags.clear();
    const params = new URLSearchParams(window.location.search || "");
    if (params.has("tag") || params.has("tags")) {
      params.delete("tag");
      params.delete("tags");
      const query = params.toString();
      try {
        window.history.replaceState(
          {},
          "",
          `${window.location.pathname}${query ? `?${query}` : ""}`,
        );
      } catch (_) {}
      document.title = "MIDENA · Diagrams";
    }
    renderSelectedTags();
    loadTagCloud().catch(() => {});
    reload();
    $("q").focus();
  }

  // -- Thumbnails -------------------------------------------------------------

  // Drawings load a few at a time, and grid cards ask for theirs as they come
  // into view.
  const THUMBNAIL_CONCURRENCY = 4;
  const THUMBNAIL_CACHE_SIZE = 200;
  const thumbnailQueue = [];
  let thumbnailsLoading = 0;
  // Answers by diagram and update time, so a reload asks again only for
  // diagrams that changed.
  const thumbnailCache = new Map();
  const templatePreviews = new Map();
  let thumbnailObserver = null;
  const thumbnailFor = new WeakMap();

  function limited(task) {
    return new Promise((resolve, reject) => {
      thumbnailQueue.push({ task, resolve, reject });
      pumpThumbnails();
    });
  }

  function pumpThumbnails() {
    while (thumbnailsLoading < THUMBNAIL_CONCURRENCY && thumbnailQueue.length) {
      const { task, resolve, reject } = thumbnailQueue.shift();
      thumbnailsLoading += 1;
      Promise.resolve()
        .then(task)
        .then(resolve, reject)
        .finally(() => {
          thumbnailsLoading -= 1;
          pumpThumbnails();
        });
    }
  }

  function thumbnailUrl(id) {
    return `/api/v1/diagrams/${encodeURIComponent(id)}/thumbnail`;
  }

  function placeholder(type) {
    const node = element("span", "diagram-thumb-empty");
    node.append(icon(TYPE_INFO.get(type)?.icon || "bi-file-earmark"));
    return node;
  }

  // The drawing as an image, or the type's icon where there is none.
  function paintDrawing(host, svg, type) {
    const image = svg
      ? window.MIDENA_RENDERED?.svgImageFromMarkup?.(svg)
      : null;
    host.replaceChildren(image || placeholder(type));
    host.dataset.drawn = image ? "true" : "false";
  }

  async function loadThumbnail(host) {
    const diagram = thumbnailFor.get(host);
    if (!diagram) return;
    const key = `${diagram.uuid}|${diagram.updated_at || ""}`;
    let answer = thumbnailCache.get(key);
    if (answer === undefined) {
      try {
        // A card that left the page before its turn asks for nothing.
        answer = await limited(() =>
          host.isConnected ? api(thumbnailUrl(diagram.uuid)) : undefined,
        );
      } catch (_) {
        answer = null;
      }
      if (answer === undefined) return;
      if (thumbnailCache.size >= THUMBNAIL_CACHE_SIZE) thumbnailCache.clear();
      if (answer) thumbnailCache.set(key, answer);
    }
    if (host.isConnected) paintDrawing(host, answer?.svg, diagram.diagram_type);
  }

  function watchThumbnails(hosts) {
    thumbnailObserver?.disconnect();
    thumbnailObserver = null;
    if (typeof window.IntersectionObserver !== "function") {
      hosts.forEach((host) => loadThumbnail(host));
      return;
    }
    thumbnailObserver = new window.IntersectionObserver(
      (entries, observer) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          observer.unobserve(entry.target);
          loadThumbnail(entry.target);
        }
      },
      { rootMargin: "200px" },
    );
    hosts.forEach((host) => thumbnailObserver.observe(host));
  }

  // -- Recently opened --------------------------------------------------------

  function recentCard(entry) {
    const link = element("a", "recent-card card text-decoration-none");
    link.href = diagramHref(entry.id);
    link.dataset.openDiagram = entry.id;
    link.dataset.diagramName = entry.name;
    const thumb = element("span", "diagram-thumb recent-thumb");
    paintDrawing(thumb, entry.svg, entry.type);
    const body = element("span", "card-body p-2 d-block");
    body.append(
      element(
        "span",
        "recent-name fw-semibold d-block text-truncate",
        entry.name,
      ),
      element(
        "span",
        "small text-body-secondary d-block",
        TYPE_INFO.get(entry.type)?.label || "Diagram",
      ),
    );
    link.title = entry.name;
    link.append(thumb, body);
    return link;
  }

  // The diagrams this account opened lately, each checked against the API:
  // one it may no longer read is forgotten, and one that could not be
  // checked now is kept without being shown.
  async function showRecent() {
    const entries = recentDiagrams?.() || [];
    const section = $("recentSection");
    if (!entries.length) {
      section.hidden = true;
      return;
    }
    const answers = await Promise.all(
      entries.map((entry) =>
        limited(() => api(thumbnailUrl(entry.id))).then(
          (answer) => ({ entry, answer }),
          (error) => ({ entry, error }),
        ),
      ),
    );
    const kept = [];
    const shown = [];
    for (const { entry, answer, error } of answers) {
      if (error?.status === 404) continue;
      if (error || !answer || typeof answer !== "object") {
        kept.push(entry);
        continue;
      }
      const name = String(answer.name || entry.name || "");
      kept.push({ id: entry.id, name });
      shown.push({
        id: entry.id,
        name,
        type: answer.diagram_type,
        svg: answer.svg,
      });
    }
    replaceRecentDiagrams?.(kept);
    $("recentList").replaceChildren(...shown.map(recentCard));
    section.hidden = !shown.length;
  }

  // -- The list ---------------------------------------------------------------

  // A diagram this account may change, and nobody else has locked, can be
  // filed: dragged onto a folder, or moved from its row.
  function movable(d) {
    return (
      Boolean(d.can_write) &&
      !(d.locked && d.locked_by && d.locked_by !== me?.username)
    );
  }

  function folderLabelOf(d) {
    // Where it is filed, from the top level down, when the tree knows the folder.
    const path = d.folder_id ? folderTree.pathOf(d.folder_id) : [];
    return path.length ? path.join(" › ") : d.folder_name || "—";
  }

  function rowHtml(d) {
    const folderLabel = folderLabelOf(d);
    const folderCell = d.folder_id
      ? `<button type="button" class="btn btn-link btn-sm p-0 text-start" data-open-folder="${escapeHtml(d.folder_id)}"><i class="bi bi-folder2 me-1" aria-hidden="true"></i>${escapeHtml(folderLabel)}</button>`
      : '<span class="text-body-secondary">Unfiled</span>';
    const canMove = movable(d);
    const moveButton = canMove
      ? `<button class="btn btn-outline-secondary" type="button" data-move-diagram="${escapeHtml(d.uuid)}" title="Move to a folder"><i class="bi bi-folder-symlink" aria-hidden="true"></i><span class="visually-hidden">Move to a folder</span></button>`
      : "";
    const [diagramTypeLabel, diagramTypeClass] =
      TYPE_BADGES[d.diagram_type] || TYPE_BADGES.bpmn;
    const diagramTypeBadge = `<span class="badge ${diagramTypeClass}">${diagramTypeLabel}</span>`;
    const lockLabel = d.locked
      ? `Locked${d.locked_by ? ` by ${d.locked_by}` : ""}`
      : "Unlocked";
    const href = diagramHref(d.uuid);
    return `<tr${canMove ? ` draggable="true" data-folder-item="${escapeHtml(d.uuid)}"` : ""}>
        <td data-sort="${escapeHtml(d.name || "")}"><a class="fw-semibold" href="${href}" data-open-diagram="${escapeHtml(d.uuid)}" data-diagram-name="${escapeHtml(d.name || "")}">${escapeHtml(d.name)}</a><div class="small text-body-secondary">${escapeHtml((d.description || "").slice(0, 120))}</div><div class="small">${(d.tags || []).map((t) => tagLinkBadge(t)).join("")}</div></td>
        <td data-sort="${escapeHtml(folderLabel)}">${folderCell}</td>
        <td data-sort="${escapeHtml(diagramTypeLabel)}">${diagramTypeBadge}</td>
        <td data-sort="${Number(d.current_version_number || 0)}">${d.current_version_number ? `v${d.current_version_number}` : "—"}</td>
        <td data-sort="${escapeHtml(d.visibility || "")}">${visibilityBadge(d.visibility)}</td>
        <td data-sort="${escapeHtml(lockLabel)}">${d.locked ? `<span class="badge text-bg-warning">Locked${d.locked_by ? ` by ${escapeHtml(d.locked_by)}` : ""}</span>` : '<span class="text-body-secondary">Unlocked</span>'}</td>
        <td data-sort="${escapeHtml(d.updated_at || "")}">${escapeHtml(formatDate(d.updated_at))}</td>
        <td class="text-end text-nowrap"><div class="btn-group btn-group-sm"><a class="btn btn-outline-primary" href="${href}" data-open-diagram="${escapeHtml(d.uuid)}" data-diagram-name="${escapeHtml(d.name || "")}">Open</a><button class="btn btn-outline-secondary" type="button" data-clone-diagram="${escapeHtml(d.uuid)}"><i class="bi bi-files me-1"></i>Clone</button>${moveButton}</div></td>
      </tr>`;
  }

  function gridCard(d) {
    const card = element("li", "diagram-tile card h-100");
    if (movable(d)) {
      card.draggable = true;
      card.dataset.folderItem = d.uuid;
    }
    const thumb = element("a", "diagram-thumb");
    thumb.href = diagramHref(d.uuid);
    thumb.tabIndex = -1;
    thumb.setAttribute("aria-hidden", "true");
    thumb.dataset.thumbnail = d.uuid;
    thumb.dataset.openDiagram = d.uuid;
    thumb.dataset.diagramName = d.name || "";
    thumb.append(placeholder(d.diagram_type));
    thumbnailFor.set(thumb, d);
    const body = element("div", "card-body p-2 d-flex flex-column gap-1");
    const title = element("a", "fw-semibold text-break", d.name);
    title.href = diagramHref(d.uuid);
    title.dataset.openDiagram = d.uuid;
    title.dataset.diagramName = d.name || "";
    const [typeLabel, typeClass] =
      TYPE_BADGES[d.diagram_type] || TYPE_BADGES.bpmn;
    const meta = element(
      "div",
      "small d-flex flex-wrap gap-1 align-items-center",
    );
    meta.append(
      element("span", `badge ${typeClass}`, typeLabel),
      element(
        "span",
        "text-body-secondary",
        window.MIDENA.visibilityLabel(d.visibility),
      ),
    );
    const updated = element(
      "div",
      "small text-body-secondary",
      `Updated ${formatDate(d.updated_at)}`,
    );
    body.append(title, meta, updated);
    const actions = element(
      "div",
      "card-footer p-1 d-flex gap-1 justify-content-end",
    );
    const clone = element("button", "btn btn-sm btn-outline-secondary");
    clone.type = "button";
    clone.dataset.cloneDiagram = d.uuid;
    clone.title = "Clone";
    clone.append(icon("bi-files"), element("span", "visually-hidden", "Clone"));
    actions.append(clone);
    if (movable(d)) {
      const move = element("button", "btn btn-sm btn-outline-secondary");
      move.type = "button";
      move.dataset.moveDiagram = d.uuid;
      move.title = "Move to a folder";
      move.append(
        icon("bi-folder-symlink"),
        element("span", "visually-hidden", "Move to a folder"),
      );
      actions.append(move);
    }
    card.append(thumb, body, actions);
    return card;
  }

  // -- Layout: list or grid, remembered in this browser ----------------------

  const LAYOUT_KEY = "midena.index.view";
  let layout = (() => {
    try {
      return window.localStorage.getItem(LAYOUT_KEY) === "grid"
        ? "grid"
        : "list";
    } catch (_) {
      return "list";
    }
  })();

  function renderGrid() {
    const grid = $("diagramGrid");
    if (layout !== "grid") {
      thumbnailObserver?.disconnect();
      grid.replaceChildren();
      return;
    }
    grid.replaceChildren(...state.items.map(gridCard));
    watchThumbnails([...grid.querySelectorAll("[data-thumbnail]")]);
  }

  function showLayout() {
    const any = state.items.length > 0;
    $("diagramTable").hidden = !any || layout !== "list";
    $("diagramGrid").hidden = !any || layout !== "grid";
    markLayout();
  }

  function markLayout() {
    for (const button of document.querySelectorAll("[data-list-view]")) {
      const on = button.dataset.listView === layout;
      button.setAttribute("aria-pressed", on ? "true" : "false");
      button.classList.toggle("active", on);
    }
  }

  function setLayout(next) {
    if (next === layout) return;
    layout = next;
    try {
      window.localStorage.setItem(LAYOUT_KEY, layout);
    } catch (_) {}
    renderGrid();
    showLayout();
  }

  // -- Empty states -------------------------------------------------------------

  function emptyButton(className, label, iconName, data) {
    const button = element("button", className);
    button.type = "button";
    button.append(icon(`${iconName} me-1`), document.createTextNode(label));
    Object.assign(button.dataset, data);
    return button;
  }

  // What an empty list says: no match for the search (with a way back), a
  // folder with nothing in it, or an account with no diagram at all.
  function renderEmpty() {
    const host = $("diagramEmpty");
    host.hidden = state.items.length > 0;
    if (state.items.length) {
      delete host.dataset.empty;
      host.replaceChildren();
      return;
    }
    if (filtersActive()) {
      host.dataset.empty = "no-match";
      host.replaceChildren(
        element("h2", "h5", "No diagrams match"),
        element(
          "p",
          "text-body-secondary",
          "Nothing here matches the search and filters.",
        ),
        emptyButton(
          "btn btn-outline-primary align-self-start",
          "Clear filters",
          "bi-x-circle",
          {
            clearFilters: "",
          },
        ),
      );
      return;
    }
    if (state.view !== FOLDER_ALL) {
      host.dataset.empty = "folder";
      host.replaceChildren(
        element("h2", "h5", "Nothing is filed here yet"),
        ...(canCreate
          ? [
              emptyButton(
                "btn btn-outline-primary align-self-start",
                "New diagram here",
                "bi-plus-lg",
                {
                  newDiagram: "",
                },
              ),
            ]
          : []),
      );
      return;
    }
    host.dataset.empty = "first";
    if (!canCreate) {
      host.replaceChildren(
        element("h2", "h5", "No diagrams yet"),
        element(
          "p",
          "text-body-secondary mb-0",
          "Diagrams shared with you appear here.",
        ),
      );
      return;
    }
    const cards = element("div", "type-cards");
    cards.append(...typeCards());
    host.replaceChildren(
      element("h2", "h5", "Create your first diagram"),
      element(
        "p",
        "text-body-secondary",
        "Choose a type to start a blank diagram, visible only to you until you share it.",
      ),
      cards,
      emptyButton(
        "btn btn-link align-self-start px-0 mt-2",
        "Templates, import and more",
        "bi-grid",
        {
          newDiagram: "",
        },
      ),
    );
  }

  async function loadDiagrams() {
    const params = new URLSearchParams({
      limit: String(state.limit),
      offset: String(state.offset),
    });
    const q = $("q").value.trim();
    const visibility = $("visibilityFilter").value;
    const type = $("typeFilter").value;
    if (q) params.set("q", q);
    if (state.view === FOLDER_UNFILED) params.set("unfiled", "true");
    else if (state.view) params.set("folder_id", state.view);
    if (visibility) params.set("visibility", visibility);
    if (type) params.set("diagram_type", type);
    if (state.selectedTags.size)
      params.set("tags", Array.from(state.selectedTags).join(","));
    const data = await api(`/api/v1/diagrams?${params}`);
    state.items = data?.items || [];
    folderTree.setItems(
      state.items.filter(movable).map((d) => ({
        id: d.uuid,
        name: d.name,
        folder_id: d.folder_id,
      })),
    );
    folderTree.setCounts(state.counts);
    $("diagramRows").innerHTML = state.items.map(rowHtml).join("");
    renderGrid();
    renderEmpty();
    showLayout();
    const total = Number(data?.total) || 0;
    // (d-none: the pager's d-flex would outrank the hidden attribute.)
    $("diagramPager").classList.toggle("d-none", !total);
    $("pagerInfo").textContent = total
      ? `${data.offset + 1}-${Math.min(data.offset + data.limit, total)} of ${total}`
      : "0 of 0";
    $("prevPage").disabled = state.offset <= 0;
    $("nextPage").disabled = state.offset + state.limit >= total;
  }

  async function cloneDiagram(ref) {
    if (!window.confirm("Clone this diagram into a new editable diagram?"))
      return;
    const cloned = await api(
      `/api/v1/diagrams/${encodeURIComponent(ref)}/clone`,
      {
        method: "POST",
      },
    );
    rememberDiagram?.(cloned.uuid, cloned.name);
    toast("Diagram cloned.", "success");
    window.location.href = diagramHref(cloned.uuid);
  }

  function applyInitialFiltersFromUrl() {
    const params = new URLSearchParams(window.location.search || "");
    const rawValues = [params.get("tag"), params.get("tags")].filter(Boolean);
    rawValues
      .flatMap((value) => String(value).split(","))
      .forEach((value) => {
        const tag = value.trim();
        if (tag) state.selectedTags.add(tag);
      });
    state.view = viewFromUrl();
    if (state.selectedTags.size) {
      $("searchFiltersBody").classList.add("show");
      $("searchFiltersToggle").setAttribute("aria-expanded", "true");
      document.title = `${Array.from(state.selectedTags).join(", ")} · MIDENA diagrams`;
    }
    showFilterCount();
  }

  // -- The New diagram dialog -------------------------------------------------

  const dialog = { tab: "gallery", creating: false };

  function currentType() {
    return TYPE_INFO.has($("diagramType").value)
      ? $("diagramType").value
      : TYPES[0].type;
  }

  function untitled(type) {
    return TYPE_INFO.get(type)?.untitled || "Untitled diagram";
  }

  // The folder a new diagram goes in: the one the tree has open, if any.
  function newFolderId() {
    return state.view || null;
  }

  function describeWhere() {
    const trail = folderTree.trail(state.view).map((folder) => folder.name);
    $("newDiagramWhere").textContent = trail.length
      ? `A new diagram goes in ${trail.join(" › ")} and is visible only to you and the people you share it with. More options changes this.`
      : "A new diagram is unfiled and visible only to you and the people you share it with. More options changes this.";
  }

  function syncCreateButton() {
    $("newDiagramCreateBtn").hidden =
      dialog.tab === "gallery" && $("newDiagramMore").hidden;
  }

  function showMore(open) {
    $("newDiagramMore").hidden = !open;
    const button = $("newDiagramMoreBtn");
    button.setAttribute("aria-expanded", open ? "true" : "false");
    const chevron = button.querySelector("i");
    chevron.classList.toggle("bi-chevron-down", open);
    chevron.classList.toggle("bi-chevron-right", !open);
    syncCreateButton();
  }

  function showTab(name) {
    for (const button of document.querySelectorAll("[data-new-tab]")) {
      const on = button.dataset.newTab === name;
      button.classList.toggle("active", on);
      button.setAttribute("aria-selected", on ? "true" : "false");
      button.tabIndex = on ? 0 : -1;
      $(button.getAttribute("aria-controls")).hidden = !on;
    }
    dialog.tab = name;
    // Importing and asking AI need a name and a type, so their details show.
    if (name !== "gallery") showMore(true);
    else syncCreateButton();
    if (name === "ai")
      refreshNewDiagramAiPanel().catch((err) => toast(err.message, "error"));
  }

  // One type is chosen at a time: the template pills and the Type field
  // follow each other.
  function chooseType(type) {
    if (!TYPE_INFO.has(type)) return;
    $("diagramType").value = type;
    for (const pill of document.querySelectorAll("[data-template-type]")) {
      const on = pill.dataset.templateType === type;
      pill.classList.toggle("active", on);
      pill.setAttribute("aria-pressed", on ? "true" : "false");
    }
    $("diagramName").placeholder = untitled(type);
    refreshNewDiagramAiPanel().catch((err) => toast(err.message, "error"));
    fillTemplateChoices().catch((err) => toast(err.message, "error"));
  }

  function setCreating(busy) {
    dialog.creating = busy;
    for (const button of document.querySelectorAll(
      "[data-create-type], [data-create-template]",
    ))
      if (!button.hasAttribute("aria-busy")) button.disabled = busy;
  }

  // Creates a diagram from one click and opens it: private, in the open
  // folder.
  async function quickCreate(body, button) {
    if (dialog.creating) return;
    try {
      await runBusy(button, "Creating…", async () => {
        setCreating(true);
        try {
          const diagram = await api("/api/v1/diagrams", {
            method: "POST",
            body: {
              ...body,
              folder_id: newFolderId(),
              visibility: "private",
              api_access: false,
            },
          });
          rememberDiagram?.(diagram.uuid, diagram.name || body.name);
          modal.hide();
          window.location.href = diagramHref(diagram.uuid);
        } finally {
          setCreating(false);
        }
      });
    } catch (err) {
      toast(err.message, "error");
    }
  }

  function typeCards() {
    return TYPES.map((info) => {
      const button = element("button", "type-card btn text-start");
      button.type = "button";
      button.dataset.createType = info.type;
      button.append(
        icon(`${info.icon} type-card-icon`),
        element("span", "type-card-title fw-semibold d-block", info.label),
        element(
          "span",
          "type-card-about small text-body-secondary d-block",
          info.about,
        ),
      );
      button.addEventListener("click", () =>
        quickCreate({ name: info.untitled, diagram_type: info.type }, button),
      );
      return button;
    });
  }

  async function showTemplatePreview(host, template) {
    let svg = templatePreviews.get(template.id);
    if (svg === undefined) {
      try {
        const detail = await limited(() =>
          api(`/api/v1/templates/${encodeURIComponent(template.id)}`),
        );
        svg = typeof detail?.svg_xml === "string" ? detail.svg_xml : null;
        templatePreviews.set(template.id, svg);
      } catch (_) {
        svg = null;
      }
    }
    if (host.isConnected) paintDrawing(host, svg, template.diagram_type);
  }

  function templateCard(template) {
    const button = element("button", "template-card card text-start");
    button.type = "button";
    button.dataset.createTemplate = template.id;
    const preview = element("span", "diagram-thumb");
    preview.append(placeholder(template.diagram_type));
    const body = element("span", "card-body p-2 d-block");
    body.append(
      element("span", "fw-semibold d-block text-break", template.name),
    );
    if (template.description)
      body.append(
        element(
          "span",
          "small text-body-secondary d-block text-break",
          template.description,
        ),
      );
    button.append(preview, body);
    if (template.has_preview) showTemplatePreview(preview, template);
    button.addEventListener("click", () =>
      quickCreate(
        {
          name:
            String(template.name || "").slice(0, 240) ||
            untitled(template.diagram_type),
          diagram_type: template.diagram_type,
          template_id: template.id,
        },
        button,
      ),
    );
    return button;
  }

  function renderTemplateCards(type) {
    const templates = templatesByType.get(type) || [];
    const host = $("newDiagramTemplates");
    host.replaceChildren(
      ...(templates.length
        ? templates.map(templateCard)
        : [
            element(
              "p",
              "small text-body-secondary mb-0",
              `No ${TYPE_INFO.get(type)?.label || ""} templates yet.`,
            ),
          ]),
    );
  }

  // The templates of the chosen type, in the gallery and as the "Start from"
  // choices: Blank, then each template by name, as text.
  async function fillTemplateChoices() {
    const type = currentType();
    const select = $("diagramTemplate");
    if (!templatesByType.has(type)) {
      $("newDiagramTemplates").replaceChildren(
        element("p", "small text-body-secondary mb-0", "Loading templates…"),
      );
      let data;
      try {
        data = await api(
          `/api/v1/templates?diagram_type=${encodeURIComponent(type)}`,
        );
      } catch (err) {
        if (currentType() === type) {
          select.replaceChildren(new Option("Blank", ""));
          $("newDiagramTemplates").replaceChildren(
            element(
              "p",
              "small text-body-secondary mb-0",
              "Templates could not be listed.",
            ),
          );
        }
        throw err;
      }
      templatesByType.set(type, Array.isArray(data?.items) ? data.items : []);
    }
    // The type may have changed while the list was on its way.
    if (currentType() !== type) return;
    const blank = new Option("Blank", "");
    const options = templatesByType.get(type).map((template) => {
      const option = new Option(String(template.name ?? ""), template.id);
      if (template.description) option.title = String(template.description);
      return option;
    });
    select.replaceChildren(blank, ...options);
    renderTemplateCards(type);
  }

  // A draw.io file or diagram in the import field becomes a canvas: the
  // page to import is chosen when the file has several, and what MIDENA
  // leaves out of it is said before the diagram is made.
  const CANVAS_MODEL = window.MIDENA_CANVAS_MODEL;
  const BPMN_NS = "http://www.omg.org/spec/BPMN/20100524/MODEL";

  // The type imported code is written in, where it says so plainly.
  function importedType(text) {
    if (CANVAS_MODEL.looksLikeDrawio(text)) return "canvas";
    const head = String(text || "")
      .trimStart()
      .slice(0, 4000);
    if (/^(?:flowchart|graph)\b/.test(head)) return "flowchart";
    if (/^sequenceDiagram\b/.test(head)) return "sequence";
    if (head.startsWith("<") && head.includes(BPMN_NS)) return "bpmn";
    return null;
  }

  function followImport(text) {
    const select = $("diagramImportPage");
    let importPages = [];
    const type = importedType(text);
    if (type === "canvas") {
      try {
        importPages = CANVAS_MODEL.readPages(text);
      } catch (_) {
        importPages = [];
      }
    }
    if (type && type !== currentType()) chooseType(type);
    select.replaceChildren(
      ...importPages.map((page, index) => new Option(page.name, String(index))),
    );
    const several = importPages.length > 1;
    select.classList.toggle("d-none", !several);
    $("diagramImportPageLabel").classList.toggle("d-none", !several);
  }

  // The import field's draw.io page in the stored form, once its author has
  // agreed to what is left out; null when they have not.
  async function canvasImportSource(text) {
    const pages = CANVAS_MODEL.readPages(text);
    const chosen = pages[Number($("diagramImportPage").value) || 0] || pages[0];
    const { xml, report } = CANVAS_MODEL.normaliseModel(await chosen.load());
    const left = CANVAS_MODEL.reportText(report);
    if (left && !window.confirm(`${left} Create the canvas anyway?`))
      return null;
    return xml;
  }

  function openNewDiagram() {
    $("diagramForm").reset();
    newDiagramAi.type = null;
    newDiagramAi.messages = [];
    newDiagramAi.lastCode = "";
    $("newDiagramAiPrompt").value = "";
    $("diagramImportPage").replaceChildren();
    $("diagramImportPage").classList.add("d-none");
    $("diagramImportPageLabel").classList.add("d-none");
    renderNewDiagramAiChat();
    // A new diagram is filed in the folder the tree has open.
    fillFolderSelect($("diagramFolder"), state.folders, {
      value: state.view || "",
    });
    renderDiagramTagChoices();
    describeWhere();
    showMore(false);
    showTab("gallery");
    chooseType(currentType());
    modal.show();
  }

  function currentNewDiagramAiType() {
    const type = currentType();
    return ["sequence", "flowchart"].includes(type) ? type : null;
  }

  function newDiagramAiTypeLabel(type = currentNewDiagramAiType()) {
    return type === "flowchart" ? "flowchart" : "web sequence diagram";
  }

  function resetNewDiagramAiChat() {
    newDiagramAi.messages = [];
    newDiagramAi.lastCode = "";
    renderNewDiagramAiChat();
  }

  function ensureNewDiagramAiType() {
    const type = currentNewDiagramAiType();
    if (newDiagramAi.type !== type) {
      newDiagramAi.type = type;
      newDiagramAi.messages = [];
      newDiagramAi.lastCode = "";
    }
    return type;
  }

  function renderNewDiagramAiChat() {
    const log = document.getElementById("newDiagramAiChatMessages");
    if (!log) return;
    const type = currentNewDiagramAiType();
    if (!type) {
      log.innerHTML =
        '<div class="text-body-secondary small p-2">Choose Web sequence diagram or Flowchart to use AI generation.</div>';
      document.getElementById("newDiagramUseAiCodeBtn").disabled = true;
      return;
    }
    if (!newDiagramAi.messages.length) {
      log.innerHTML = `<div class="text-body-secondary small p-2">Describe the ${escapeHtml(newDiagramAiTypeLabel(type))} you want. Follow up after each response to refine the code.</div>`;
    } else {
      log.innerHTML = newDiagramAi.messages
        .map((msg) => {
          const role = msg.role === "assistant" ? "AI code" : "You";
          const body =
            msg.role === "assistant"
              ? `<pre class="ai-code-block mb-0"><code>${escapeHtml(msg.content)}</code></pre>`
              : `<div>${escapeHtml(msg.content)}</div>`;
          return `<div class="ai-chat-message ai-chat-${escapeHtml(msg.role)} mb-2"><div class="small fw-semibold text-body-secondary mb-1">${role}</div>${body}</div>`;
        })
        .join("");
      log.scrollTop = log.scrollHeight;
    }
    document.getElementById("newDiagramUseAiCodeBtn").disabled =
      !newDiagramAi.lastCode;
  }

  async function loadNewDiagramAiStatus() {
    if (newDiagramAi.status) return newDiagramAi.status;
    try {
      newDiagramAi.status = await api("/api/v1/diagram-ai/status");
    } catch (err) {
      newDiagramAi.status = {
        enabled: false,
        error: err.message || String(err),
      };
    }
    return newDiagramAi.status;
  }

  async function refreshNewDiagramAiPanel() {
    const type = ensureNewDiagramAiType();
    const status = await loadNewDiagramAiStatus();
    const warning = document.getElementById("newDiagramAiConfigWarning");
    const canUse = Boolean(type && status?.allowed);
    warning.classList.toggle("d-none", canUse);
    if (!type)
      warning.textContent =
        "Choose Web sequence diagram or Flowchart before asking AI for diagram code.";
    else
      warning.textContent = status?.allowed
        ? ""
        : window.MIDENA.aiUnavailableMessage(status);
    document.getElementById("newDiagramSendAiPromptBtn").disabled = !canUse;
    renderNewDiagramAiChat();
  }

  async function sendNewDiagramAiPrompt() {
    const type = ensureNewDiagramAiType();
    if (!type) {
      toast("Choose Web sequence diagram or Flowchart first.", "warning");
      return;
    }
    const promptEl = document.getElementById("newDiagramAiPrompt");
    const promptText = String(promptEl.value || "").trim();
    if (!promptText) {
      toast("Describe what you want the diagram to show.", "warning");
      return;
    }
    newDiagramAi.messages.push({ role: "user", content: promptText });
    promptEl.value = "";
    renderNewDiagramAiChat();
    const sendBtn = document.getElementById("newDiagramSendAiPromptBtn");
    const oldSendText = sendBtn.innerHTML;
    sendBtn.disabled = true;
    document.getElementById("newDiagramUseAiCodeBtn").disabled = true;
    sendBtn.innerHTML =
      '<span class="spinner-border spinner-border-sm me-1" aria-hidden="true"></span>Asking…';
    try {
      const data = await api("/api/v1/diagram-ai/generate", {
        method: "POST",
        body: {
          diagram_type: type,
          messages: newDiagramAi.messages,
          current_source:
            document.getElementById("diagramImportCode").value || "",
        },
      });
      const code = String(data?.code || "").trim();
      if (!code)
        throw new Error("The AI provider returned empty diagram code.");
      newDiagramAi.lastCode = code;
      newDiagramAi.messages.push({ role: "assistant", content: code });
      document.getElementById("diagramImportCode").value = code;
      renderNewDiagramAiChat();
      toast(
        "AI code inserted into the import field. Create the diagram to persist it.",
        "success",
      );
    } catch (err) {
      toast(err.message || String(err), "error");
    } finally {
      const status = await loadNewDiagramAiStatus();
      sendBtn.disabled = !(currentNewDiagramAiType() && status?.allowed);
      sendBtn.innerHTML = oldSendText;
      document.getElementById("newDiagramUseAiCodeBtn").disabled =
        !newDiagramAi.lastCode;
    }
  }

  // -- Wiring -----------------------------------------------------------------

  applyInitialFiltersFromUrl();
  $("newDiagramTypeCards").replaceChildren(...typeCards());

  $("searchForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    reload();
  });
  // Clearing the search box (its own clear button, or Escape) lists again.
  $("q").addEventListener("search", () => {
    if (!$("q").value) reload();
  });
  for (const id of ["typeFilter", "visibilityFilter"])
    $(id).addEventListener("change", reload);
  for (const button of document.querySelectorAll("[data-list-view]"))
    button.addEventListener("click", () => setLayout(button.dataset.listView));
  $("prevPage").addEventListener("click", () => {
    state.offset = Math.max(0, state.offset - state.limit);
    loadDiagrams().catch((err) => toast(err.message, "error"));
  });
  $("nextPage").addEventListener("click", () => {
    state.offset += state.limit;
    loadDiagrams().catch((err) => toast(err.message, "error"));
  });
  $("newDiagramBtn").addEventListener("click", openNewDiagram);

  // The list's own controls, wherever a row, card or empty state puts them.
  document.querySelector("main").addEventListener("click", (ev) => {
    const target = ev.target.closest?.(
      "[data-open-folder], [data-move-diagram], [data-clone-diagram], [data-open-diagram], [data-clear-filters], [data-new-diagram]",
    );
    if (!target) return;
    const data = target.dataset;
    if (data.openFolder !== undefined) folderTree.select(data.openFolder);
    else if (data.moveDiagram !== undefined)
      folderTree.moveItem(data.moveDiagram);
    else if (data.cloneDiagram !== undefined)
      cloneDiagram(data.cloneDiagram).catch((err) =>
        toast(err.message, "error"),
      );
    else if (data.openDiagram !== undefined)
      rememberDiagram?.(data.openDiagram, data.diagramName || "");
    else if (data.clearFilters !== undefined) clearFilters();
    else if (data.newDiagram !== undefined) openNewDiagram();
  });

  // Back and Forward open the folder their address names, without adding
  // another entry.
  window.addEventListener("popstate", () => {
    restoring = true;
    try {
      folderTree.select(viewFromUrl(), { focusItem: false });
    } finally {
      restoring = false;
    }
  });
  bindDiagramTagInput();
  bindSearchFiltersToggle();

  // The dialog's tabs, with the arrow keys moving between them.
  const tabs = [...document.querySelectorAll("[data-new-tab]")];
  for (const tab of tabs) {
    tab.addEventListener("click", () => showTab(tab.dataset.newTab));
    tab.addEventListener("keydown", (ev) => {
      if (ev.key !== "ArrowRight" && ev.key !== "ArrowLeft") return;
      const shown = tabs.filter((t) => !t.classList.contains("d-none"));
      const at = shown.indexOf(tab);
      const next =
        shown[
          (at + (ev.key === "ArrowRight" ? 1 : -1) + shown.length) %
            shown.length
        ];
      ev.preventDefault();
      showTab(next.dataset.newTab);
      next.focus();
    });
  }
  $("newDiagramMoreBtn").addEventListener("click", () =>
    showMore($("newDiagramMore").hidden),
  );
  for (const pill of document.querySelectorAll("[data-template-type]"))
    pill.addEventListener("click", () => chooseType(pill.dataset.templateType));
  $("diagramType").addEventListener("change", () =>
    chooseType($("diagramType").value),
  );

  // AI is offered only to accounts that may use it; the API checks again.
  loadNewDiagramAiStatus().then((status) => {
    $("newDiagramAskAiBtn").classList.toggle("d-none", !status?.allowed);
  });
  $("diagramImportCode").addEventListener("change", (ev) =>
    followImport(ev.target.value),
  );
  $("diagramImportFile").addEventListener("change", async (ev) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    if (file.size > CANVAS_MODEL.MAX_FILE_BYTES) {
      toast("That file is too large to import.", "warning");
      return;
    }
    const text = await file.text();
    $("diagramImportCode").value = text;
    followImport(text);
  });
  $("newDiagramSendAiPromptBtn").addEventListener("click", () =>
    sendNewDiagramAiPrompt(),
  );
  $("newDiagramClearAiChatBtn").addEventListener("click", () => {
    resetNewDiagramAiChat();
    $("newDiagramAiPrompt").focus();
  });
  $("newDiagramUseAiCodeBtn").addEventListener("click", () => {
    if (!newDiagramAi.lastCode) return;
    $("diagramImportCode").value = newDiagramAi.lastCode;
    toast("Latest AI code inserted into the import field.", "success");
  });
  $("newDiagramAiPrompt").addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
      ev.preventDefault();
      sendNewDiagramAiPrompt();
    }
  });
  $("diagramForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      const diagramType = currentType();
      const importCode = $("diagramImportCode").value.trim();
      const templateId = $("diagramTemplate").value;
      if (templateId && importCode) {
        toast(
          "Choose Blank to import code, or clear the import code to start from the template.",
          "warning",
        );
        return;
      }
      const body = {
        name: $("diagramName").value.trim() || untitled(diagramType),
        diagram_type: diagramType,
        // Folders are named by their UUID.
        folder_id: $("diagramFolder").value || null,
        description: $("diagramDescription").value,
        tags: $("diagramTags")
          .value.split(",")
          .map((x) => x.trim())
          .filter(Boolean),
        visibility: $("diagramVisibility").value || "private",
        api_access: $("diagramApiAccess").checked,
      };
      if (templateId) body.template_id = templateId;
      else if (importCode) {
        if (diagramType === "canvas") {
          body.source_text = CANVAS_MODEL.looksLikeDrawio(importCode)
            ? await canvasImportSource(importCode)
            : importCode;
          if (!body.source_text) return;
        } else if (diagramType === "sequence") body.sequence_text = importCode;
        else if (diagramType === "flowchart") body.flowchart_text = importCode;
        else body.bpmn_xml = importCode;
      }
      const diagram = await api("/api/v1/diagrams", { method: "POST", body });
      rememberDiagram?.(diagram.uuid, diagram.name || body.name);
      modal.hide();
      window.location.href = diagramHref(diagram.uuid);
    } catch (err) {
      toast(err.message, "error");
    }
  });

  // Until the first answer the table says it is loading.
  markLayout();
  showRecent().catch(() => {});
  try {
    await Promise.all([loadFolders(), loadTagCatalog()]);
    renderSelectedTags();
    // Open the folder the address names, which lists its diagrams; an
    // address naming a folder that no longer exists opens All diagrams.
    restoring = true;
    try {
      folderTree.select(state.view, { focusItem: false });
    } finally {
      restoring = false;
    }
    await loadTagCloud();
  } catch (err) {
    toast(err.message, "error");
  }
})();
