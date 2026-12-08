// The public diagram page: anyone holding a public diagram's link sees it,
// read-only, without signing in. The page makes its one API request without
// credentials; what it draws, and how, is diagram-render.js's read-only
// view, shared with the embed page.
(async () => {
  const RENDER = window.MIDENA_DIAGRAM_RENDER;
  const title = document.getElementById("title");

  // A tag as a pill linking to the diagram list filtered by it (which asks
  // the reader to sign in).
  function tagLink(name) {
    const link = document.createElement("a");
    link.className =
      "badge rounded-pill text-bg-light border text-decoration-none me-1 tag-link-pill";
    link.href = `/index.html?tag=${encodeURIComponent(String(name || "").trim())}`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.title = `Open diagrams tagged ${name}`;
    const icon = document.createElement("i");
    icon.className = "bi bi-box-arrow-up-right ms-1";
    icon.setAttribute("aria-hidden", "true");
    link.append(String(name), icon);
    return link;
  }

  const ref = RENDER.publicDiagramRef();
  if (!ref.id || !ref.token) {
    title.textContent = "No public diagram token supplied";
    return;
  }
  const { diagram } = await RENDER.fetchPublicDiagram(ref);
  if (!diagram) {
    title.textContent = "Diagram not found or not public";
    return;
  }
  title.textContent = diagram.name;
  const tagDisplay = document.getElementById("publicDiagramTags");
  if (tagDisplay) {
    const tags = diagram.tags || [];
    tagDisplay.replaceChildren(...tags.map(tagLink));
    tagDisplay.classList.toggle("d-none", !tags.length);
  }
  await RENDER.showPublicDiagram(document.getElementById("canvas"), diagram, {
    idPrefix: "midena-public",
  });
})();
