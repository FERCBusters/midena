// A page with the real Mermaid bundle MIDENA vendors (12.3.0, copied
// unchanged from the pinned package into public/vendor/ by the build) and the
// shared source converter, initialised as MIDENA initialises Mermaid.
//
// jsdom has no layout, so text measures eight pixels a character: enough for
// Mermaid to draw, and nothing here asserts a position.
import { loadPage } from "./load-page.mjs";

export const MERMAID_BUNDLE = new URL(
  "../../node_modules/mermaid/dist/mermaid.min.js",
  import.meta.url,
);

function measureText(window) {
  const width = (node) => 8 * (node.textContent || "").length;
  window.SVGElement.prototype.getBBox = function getBBox() {
    return { x: 0, y: 0, width: width(this), height: 16 };
  };
  window.SVGElement.prototype.getComputedTextLength =
    function getComputedTextLength() {
      return width(this);
    };
}

// `scripts` are the page's first-party scripts to run beside Mermaid.
export async function mermaidPage(scripts = "pages/mermaid-source.js") {
  const page = await loadPage("embed.html", scripts, {
    libraries: [MERMAID_BUNDLE],
    setup: measureText,
  });
  page.window.mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    suppressErrorRendering: true,
  });
  return page;
}

// What Mermaid made of a diagram: each participant as "id=label|type" and
// each record as "type:from>to:text", entity codes shown as Mermaid keeps
// them until it draws.
export async function mermaidModel(window, text) {
  const diagram = await window.mermaid.mermaidAPI.getDiagramFromText(text);
  const { db } = diagram;
  const decode = (value) =>
    String(value)
      .replace(/\uFB02\u00B0\u00B0(\d+)\u00B6\u00DF/g, (_, code) =>
        String.fromCodePoint(Number(code)),
      )
      .replace(/\uFB02\u00B0(\w+)\u00B6\u00DF/g, "&$1;");
  return {
    title: decode(db.getDiagramTitle?.() || ""),
    actors: [...db.getActors().entries()].map(
      ([id, actor]) => `${id}=${decode(actor.description)}|${actor.type}`,
    ),
    messages: db
      .getMessages()
      .map(
        (record) =>
          `${record.type}:${record.from ?? ""}>${record.to ?? ""}:${
            typeof record.message === "string" ? decode(record.message) : ""
          }`,
      ),
    created: [...db.getCreatedActors().keys()],
    destroyed: [...db.getDestroyedActors().keys()],
    boxes: db
      .getBoxes()
      .map((box) => `${decode(box.name ?? "")}|${box.fill}|${box.actorKeys}`),
    LINETYPE: db.LINETYPE,
  };
}

// Mermaid's flowchart shapes under the names pages/flowchart-source.js
// gives them: bracket shapes and "@{ shape: … }" names alike.
const FLOW_SHAPES = {
  undefined: "process",
  square: "process",
  rect: "process",
  round: "rounded",
  rounded: "rounded",
  stadium: "stadium",
  diamond: "decision",
  diam: "decision",
  cylinder: "database",
  cyl: "database",
  circle: "circle",
  doublecircle: "doublecircle",
  subroutine: "subroutine",
  "fr-rect": "subroutine",
  hexagon: "hexagon",
  hex: "hexagon",
  lean_right: "parallelogram",
  "lean-r": "parallelogram",
  lean_left: "parallelogram-alt",
  trapezoid: "trapezoid",
  inv_trapezoid: "trapezoid-alt",
  odd: "asymmetric",
  doc: "document",
};

// Mermaid's text as the drawing shows it: what its sanitiser wrote as HTML
// entities, then its entity codes; a line break as <br>.
function flowText(value) {
  const named = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" };
  return String(value ?? "")
    .replace(/[ \t]*\n[ \t]*/g, "<br>")
    .replace(/&(quot|amp|lt|gt|apos);/g, (_, name) => named[name])
    .replace(/\uFB02\u00B0\u00B0(\d+)\u00B6\u00DF/g, (_, code) =>
      String.fromCodePoint(Number(code)),
    )
    .replace(/\uFB02\u00B0(\w+)\u00B6\u00DF/g, (whole, name) =>
      Object.hasOwn(named, name) ? named[name] : whole,
    );
}

// What Mermaid made of a flowchart: each node as "id|shape|label", each
// connection as "from>to|type|stroke|label" (sorted, as multisets), and
// each subgraph as "id:title:nodes"; or { error } when it refuses it.
export async function mermaidFlowchart(window, text) {
  let diagram;
  try {
    diagram = await window.mermaid.mermaidAPI.getDiagramFromText(text);
  } catch (err) {
    return { error: String(err?.message || err) };
  }
  const { db } = diagram;
  const subgraphs = db.getSubGraphs();
  const subgraphIds = new Set(subgraphs.map((s) => s.id));
  // Copied out of the page's realm, to compare.
  return JSON.parse(
    JSON.stringify({
      nodes: [...db.getVertices().values()]
        .filter((v) => !subgraphIds.has(v.id))
        .map(
          (v) => `${v.id}|${FLOW_SHAPES[v.type] || v.type}|${flowText(v.text)}`,
        )
        .sort(),
      edges: db
        .getEdges()
        .map(
          (e) =>
            `${e.start}>${e.end}|${e.type}|${e.stroke}|${flowText(e.text)}`,
        )
        .sort(),
      subgraphs: subgraphs.map(
        (s) => `${s.id}:${flowText(s.title)}:${[...s.nodes].sort()}`,
      ),
    }),
  );
}
