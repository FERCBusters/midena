// The Templates page: the installation's starting points for new diagrams,
// each with its preview, and for holders of template.manage the actions to
// rename, describe and delete them. The API decides who may change them
// (services/api/app/api/routes/templates.py); this page only chooses what
// to offer. Every value is placed as text, and a preview SVG is shown only as
// an image MIDENA_RENDERED.svgImageFromMarkup builds from cleaned markup, so
// its styles stay inside it.
(async () => {
  const { api, requireAuth, toast, isAdmin, formatDate } = window.MIDENA;
  const me = await requireAuth();
  const canManage =
    isAdmin() || new Set(me?.permissions || []).has("template.manage");
  const TYPE_LABELS = {
    bpmn: "BPMN",
    sequence: "Web sequence diagram",
    flowchart: "Flowchart",
    canvas: "Canvas (free layout)",
  };
  const $ = (id) => document.getElementById(id);
  const editModal = bootstrap.Modal.getOrCreateInstance($("templateEditModal"));
  let templates = [];
  let editing = null;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text ?? "");
    return node;
  }

  function templateUrl(template) {
    return `/api/v1/templates/${encodeURIComponent(template.id)}`;
  }

  async function showPreview(host, template) {
    if (!template.has_preview) {
      host.replaceChildren(
        element(
          "div",
          "small text-body-secondary",
          "No preview: this template was added from source.",
        ),
      );
      return;
    }
    try {
      const detail = await api(templateUrl(template));
      const node = window.MIDENA_RENDERED.svgImageFromMarkup(
        detail?.svg_xml,
        `Preview of ${template.name}`,
      );
      host.replaceChildren(
        node ||
          element(
            "div",
            "small text-body-secondary",
            "The preview cannot be shown.",
          ),
      );
    } catch (_) {
      host.replaceChildren(
        element(
          "div",
          "small text-body-secondary",
          "The preview could not load.",
        ),
      );
    }
  }

  function card(template) {
    const column = element("div", "col-md-6 col-xl-4");
    column.dataset.templateId = template.id;
    const article = element("article", "card h-100");
    const body = element("div", "card-body d-flex flex-column gap-2");
    const title = element("h2", "h6 fw-bold mb-0 text-break", template.name);
    title.dataset.templateName = "";
    const meta = element(
      "div",
      "small text-body-secondary",
      `${TYPE_LABELS[template.diagram_type] || "Diagram"} · Updated ${formatDate(template.updated_at)}`,
    );
    body.append(title, meta);
    if (template.description) {
      const description = element(
        "p",
        "small mb-0 text-break",
        template.description,
      );
      description.dataset.templateDescription = "";
      body.append(description);
    }
    const preview = element("div", "template-preview border rounded p-2");
    preview.dataset.templatePreview = "";
    preview.append(
      element("div", "small text-body-secondary", "Loading preview"),
    );
    body.append(preview);
    article.append(body);
    if (canManage) {
      const footer = element(
        "div",
        "card-footer d-flex gap-2 justify-content-end",
      );
      const edit = element(
        "button",
        "btn btn-sm btn-outline-secondary",
        "Rename or describe",
      );
      edit.type = "button";
      edit.dataset.editTemplate = template.id;
      edit.addEventListener("click", () => openEdit(template));
      const remove = element(
        "button",
        "btn btn-sm btn-outline-danger",
        "Delete",
      );
      remove.type = "button";
      remove.dataset.deleteTemplate = template.id;
      remove.addEventListener("click", () =>
        deleteTemplate(template).catch((err) => toast(err.message, "error")),
      );
      footer.append(edit, remove);
      article.append(footer);
    }
    column.append(article);
    showPreview(preview, template);
    return column;
  }

  function render() {
    const list = $("templateList");
    $("templateCount").textContent =
      templates.length === 1 ? "1 template" : `${templates.length} templates`;
    if (!templates.length) {
      const empty = element(
        "div",
        "col-12 text-body-secondary",
        canManage
          ? "No templates yet. Open a diagram and choose Save as template to add one."
          : "No templates yet.",
      );
      list.replaceChildren(empty);
      return;
    }
    list.replaceChildren(...templates.map(card));
  }

  async function load() {
    const type = $("templateTypeFilter").value;
    const data = await api(
      `/api/v1/templates${type ? `?diagram_type=${encodeURIComponent(type)}` : ""}`,
    );
    templates = Array.isArray(data?.items) ? data.items : [];
    render();
  }

  function openEdit(template) {
    editing = template;
    $("templateEditName").value = template.name || "";
    $("templateEditDescription").value = template.description || "";
    editModal.show();
  }

  async function deleteTemplate(template) {
    if (
      !window.confirm(
        `Delete the template “${template.name}”? Diagrams already made from it keep their content.`,
      )
    )
      return;
    await api(templateUrl(template), { method: "DELETE" });
    toast("Template deleted.", "success");
    await load();
  }

  $("templateEditForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (!editing) return;
    try {
      await api(templateUrl(editing), {
        method: "PATCH",
        body: {
          name: $("templateEditName").value,
          description: $("templateEditDescription").value || null,
        },
      });
      editModal.hide();
      editing = null;
      toast("Template saved.", "success");
      await load();
    } catch (err) {
      toast(err.message, "error");
    }
  });
  $("templateEditCancel").addEventListener("click", () => {
    editing = null;
    editModal.hide();
  });
  $("templateTypeFilter").addEventListener("change", () =>
    load().catch((err) => toast(err.message, "error")),
  );
  if (!canManage)
    $("templatesIntro").textContent +=
      " Template managers and administrators add and change them.";

  try {
    await load();
  } catch (err) {
    toast(err.message, "error");
  }
})();
