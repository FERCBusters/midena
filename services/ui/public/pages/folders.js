// The Folders page: the design system's folder tree, the same one beside the
// diagram list, for arranging folders, and the chosen folder's description.
(async () => {
  const { api, requireAuth, toast, isAdmin } = window.MIDENA;
  const { mountFolderTree, FOLDER_ALL } = window.mospUi;
  const me = await requireAuth();
  // Who may arrange and describe folders; the server decides, this only
  // chooses what is offered.
  const canManage =
    isAdmin() || new Set(me?.permissions || []).has("folder.manage");
  const UUID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const $ = (id) => document.getElementById(id);
  let folders = [];
  let counts = { all: 0, unfiled: 0 };

  const tree = mountFolderTree({
    panel: $("folderPanel"),
    canManage,
    labels: { tree: "Diagram folders", all: "All diagrams" },
    source: {
      list: async () => {
        const data = await api("/api/v1/folders");
        folders = data?.items || [];
        counts = {
          all: Number(data?.total) || 0,
          unfiled: Number(data?.unfiled_count) || 0,
        };
        return folders.map((folder) => ({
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
      // Diagrams are filed from the diagram list; nothing here drags them.
      file: async () => {},
    },
    removeMessage: (folder) =>
      `Delete the folder “${folder.name}”? The diagrams in it become unfiled. A folder with folders inside it is kept until they are moved out.`,
    notify: (message, tone) =>
      toast(message, tone === "danger" ? "error" : tone),
    onSelect: () => renderDetails(),
    onChange: async () => {
      tree.setCounts(counts);
      renderDetails();
    },
  });
  if (canManage)
    $("folderHint").textContent =
      "Choose a folder to see its details. Drag folders onto a folder to move them; F2 renames and Delete deletes the folder chosen.";

  function chosen() {
    const view = tree.selected();
    return folders.find((folder) => folder.id === view) || null;
  }

  function renderDetails() {
    const folder = chosen();
    $("detailsEmpty").hidden = Boolean(folder);
    $("detailsForm").hidden = !folder;
    $("detailsTitle").textContent = folder ? folder.name : "Folder details";
    $("detailsPath").textContent = folder
      ? tree.pathOf(folder.id).join(" › ")
      : "";
    if (!folder) return;
    $("folderDescription").value = folder.description || "";
    $("openDiagrams").href =
      `/index.html?folder_id=${encodeURIComponent(folder.id)}`;
    $("detailsFields").disabled = !canManage;
    if (!canManage)
      $("descriptionHelp").textContent =
        "Folder managers and administrators change descriptions.";
  }

  $("detailsForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const folder = chosen();
    if (!folder) return;
    try {
      await api(`/api/v1/folders/${encodeURIComponent(folder.id)}`, {
        method: "PATCH",
        body: { description: $("folderDescription").value },
      });
      toast("Description saved.", "success");
      await tree.load();
      tree.setCounts(counts);
      renderDetails();
    } catch (err) {
      toast(err.message, "error");
    }
  });

  try {
    await tree.load();
    tree.setCounts(counts);
    // A link from the diagram list opens its folder here.
    const wanted = new URLSearchParams(window.location.search).get("folder_id");
    tree.select(UUID.test(wanted || "") ? wanted.toLowerCase() : FOLDER_ALL, {
      focusItem: false,
    });
  } catch (err) {
    toast(err.message, "error");
  }
})();
