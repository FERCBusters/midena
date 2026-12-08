// The diagram page with its real markup and scripts, the vendored
// CodeMirror and (unless a test plays it) the vendored Mermaid; only the
// network is a fixture. Shared by the tests of the source editor and of
// editing a flowchart on its drawing.
import { appPage } from "./app-page.mjs";
import { pageScripts } from "./load-page.mjs";
import { MERMAID_BUNDLE } from "./mermaid-page.mjs";

const publicRoot = new URL("../../public/", import.meta.url);
export const CODEMIRROR = new URL(
  "vendor/codemirror/codemirror.min.js",
  publicRoot,
);
const SCRIPTS = await pageScripts("diagram.html");
export const ID = "aaaaaaaa-0000-4000-8000-000000000009";

export function details(type, source, extra = {}) {
  return {
    id: 1,
    uuid: ID,
    name: "Order flow",
    diagram_type: type,
    visibility: "internal",
    tags: [],
    current_version_number: 1,
    source_text: source,
    [type === "sequence" ? "sequence_text" : "flowchart_text"]: source,
    svg_xml: null,
    entity_links: [],
    metadata_links: [],
    can_write: true,
    can_delete: true,
    can_manage_sharing: true,
    ...extra,
  };
}

// What jsdom lacks for CodeMirror: layout. Measuring is left undone.
export function codeMirrorShims(window) {
  window.requestAnimationFrame = () => 0;
  window.cancelAnimationFrame = () => {};
  const none = () => ({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
  });
  window.Range.prototype.getClientRects = () => [];
  window.Range.prototype.getBoundingClientRect = none;
}

// The diagram page for `diagram`: with CodeMirror unless `plain`, with the
// real Mermaid unless `mermaid` stands in for it.
export async function editorPage(t, diagram, options = {}) {
  const drafts = [];
  const page = await appPage(t, "diagram.html", SCRIPTS, {
    query: `?id=${ID}`,
    me: options.me,
    libraries: [
      ...(options.mermaid ? [] : [MERMAID_BUNDLE]),
      ...(options.plain ? [] : [CODEMIRROR]),
    ],
    api: (method, path, body) => {
      const answer = options.api?.(method, path, body);
      if (answer) return answer;
      if (path === `/api/v1/diagrams/${ID}` && method === "GET")
        return [200, diagram];
      if (path === `/api/v1/diagrams/${ID}/draft`) {
        if (method === "PUT") {
          drafts.push(body.source_text);
          return [200, { updated_at: "2026-12-08T09:41:00" }];
        }
        if (method === "GET") return [404, { detail: "Draft not found" }];
        return [200, { ok: true }];
      }
      if (path === `/api/v1/diagrams/${ID}/lock`)
        return [200, { ok: true, expires_at: "2026-12-08T10:15:00" }];
      return undefined;
    },
    setup(window) {
      codeMirrorShims(window);
      if (options.mermaid) window.mermaid = options.mermaid;
      // The draft's two seconds of quiet and a closing modal's pass at once.
      const wait = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...rest) =>
        wait(fn, ms === 2000 || ms === 400 ? 0 : ms, ...rest);
      options.setup?.(window);
    },
  });
  const type = diagram.diagram_type;
  const CM = page.window.CodeMirror;
  const view = () =>
    CM.EditorView.findFromDOM(
      page.doc.querySelector(`#${type}SourceBody .cm-editor`),
    );
  // Mermaid draws, and the check waits a moment after typing.
  const settle = async (ms = 0) => {
    if (ms) await new Promise((resolve) => setTimeout(resolve, ms));
    for (let i = 0; i < 4; i += 1) {
      await page.wait();
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  await settle();
  return {
    ...page,
    CM,
    drafts,
    view,
    settle,
    text: () => view().state.doc.toString(),
    // Typing, as CodeMirror records it.
    async type(from, to, insert) {
      view().dispatch({
        changes: { from, to, insert },
        userEvent: "input.type",
      });
      await settle(400);
    },
    async replaceAll(insert) {
      await this.type(0, view().state.doc.length, insert);
    },
    lineOf: (offset) => view().state.doc.lineAt(offset).number,
    selectedLine() {
      const { main } = view().state.selection;
      const line = view().state.doc.lineAt(main.from);
      return main.to === line.to && main.from === line.from ? line.number : 0;
    },
    async key(target, init) {
      target.dispatchEvent(
        new page.window.KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
      await settle();
    },
    status: () => page.$(`${type}Validation`),
    stale: () => !page.$(`${type}StaleBadge`).classList.contains("d-none"),
  };
}

export function click(window, target, init = {}) {
  target.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      ...init,
    }),
  );
}

// The drawn element of `kind` (Mermaid's data-et) whose data-id is `id`.
export function drawn(svg, kind, id) {
  return [...svg.querySelectorAll("[data-et]")].find(
    (node) =>
      node.getAttribute("data-et") === kind &&
      (id === undefined || node.getAttribute("data-id") === id),
  );
}
