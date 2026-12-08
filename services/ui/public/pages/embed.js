// The embed page: a public diagram framed by another site. It runs no
// account code and makes its one API request without credentials; what it
// draws, and how, is diagram-render.js's read-only view, shared with the
// public page.
(async () => {
  const RENDER = window.MIDENA_DIAGRAM_RENDER;
  const ref = RENDER.publicDiagramRef();
  if (!ref.id || !ref.token) {
    document.body.textContent = "No public diagram token supplied.";
    return;
  }
  const { diagram, status } = await RENDER.fetchPublicDiagram(ref);
  if (!diagram) {
    document.body.textContent =
      status === 404
        ? "Diagram not found or not public."
        : "Failed to load diagram.";
    return;
  }
  await RENDER.showPublicDiagram(document.getElementById("canvas"), diagram, {
    idPrefix: "midena-embed",
  });
})();
