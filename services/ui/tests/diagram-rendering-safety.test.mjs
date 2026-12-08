// Diagram rendering never turns diagram data into script: stored SVG and
// Mermaid output are inserted as filtered XML, links pass the safe-link rule,
// and Mermaid always runs in its strict mode.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { unscopedDrawingStyles } from "./support/drawing-styles.mjs";
import { loadPage } from "./support/load-page.mjs";

const publicRoot = new URL("../public/", import.meta.url);

async function rendered(t) {
  const page = await loadPage(
    "public-diagram.html",
    "rendered-diagram-interactions.js",
  );
  t.after(page.close);
  return page.window.MIDENA_RENDERED;
}

test("stored SVG loses everything that could run or load", async (t) => {
  const R = await rendered(t);
  const node = R.svgNodeFromMarkup(
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="alert(1)">
       <script>alert(2)</script>
       <foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(3)"/></div></foreignObject>
       <a xlink:href="javascript:alert(4)"><text>link</text></a>
       <use href="https://evil.example/x.svg#a"/><use href="#ok"/>
       <animate attributeName="href" to="javascript:alert(5)"/>
       <set attributeName="onmouseover" to="alert(6)"/>
       <image href="https://evil.example/track.png"/>
       <g onclick="alert(7)"><rect width="1"/></g>
     </svg>`,
  );
  const markup = node.outerHTML;
  for (const bad of [
    "onload",
    "onerror",
    "onclick",
    "<script",
    "foreignObject",
    "javascript:",
    "evil.example",
    "<animate",
    "<set",
    "<image",
  ]) {
    assert.equal(markup.includes(bad), false, bad);
  }
  assert.match(markup, /href="#ok"/);
  assert.match(markup, /<rect width="1"/);
});

test("markup that is not an SVG document gives nothing to insert", async (t) => {
  const R = await rendered(t);
  assert.equal(R.svgNodeFromMarkup("<html><script>x</script></html>"), null);
  assert.equal(R.svgNodeFromMarkup("<svg><unclosed></svg"), null);
  assert.equal(R.svgNodeFromMarkup(""), null);
});

// --- A drawing's style sheets style the drawing alone --------------------

// What Mermaid 12 puts in a drawing: every rule under the drawing's id
// (compileCSS), with its edge-animation keyframes at the top level.
const MERMAID_SHEET =
  "#mermaid-7{font-family:arial;fill:#333;}" +
  "#mermaid-7 .node rect{fill:#ff0000;stroke:#0000ff;}" +
  "#mermaid-7 :root{--mermaid-font-family:arial;}" +
  "@keyframes dash{to{stroke-dashoffset:0;}}" +
  "#mermaid-7 .edge-animation-fast{stroke-dasharray:9,5 !important;animation:dash 20s linear infinite;}";

// Sheets aimed at the page around the drawing.
const HOSTILE_SHEETS = [
  "body{display:none}",
  "*{color:red}",
  ".btn{display:none}",
  "html .btn{display:none}",
  ":root{--bs-body-bg:red}",
  "svg{fill:blue}",
  ".a, .btn, #page-text{display:none}",
  "#mermaid-7 ~ .btn{display:none}",
  "svg + .btn{display:none}",
  "@media screen{.btn{display:none} body{display:none}}",
  "@supports (display:grid){@media all{.btn{color:red}}}",
  "@font-face{font-family:Arial;src:local(Wingdings)}",
  "@keyframes spinner-border{from{opacity:0}}",
  "@layer base{.btn{display:none}}",
  "@container (min-width: 1px){.btn{display:none}}",
  "@page{margin:0}",
];

const drawing = (sheets) =>
  '<svg xmlns="http://www.w3.org/2000/svg" id="mermaid-7" viewBox="0 0 10 10">' +
  sheets.map((sheet) => `<style>${sheet}</style>`).join("") +
  '<g class="node"><rect width="4" height="4"/></g>' +
  '<path class="edge-animation-fast" d="M0 0L1 1"/></svg>';

async function viewportPage(t) {
  const page = await loadPage("embed.html", [
    "rendered-diagram-interactions.js",
    "diagram-viewport.js",
  ]);
  t.after(page.close);
  const { document } = page;
  document.body.insertAdjacentHTML(
    "beforeend",
    '<button class="btn" id="page-button">Save</button><p id="page-text">Text</p><div id="frame"></div>',
  );
  return page;
}

// A browser applies a drawing's sheets to the whole page; jsdom applies only
// the page's own, so each sheet is applied as the page's to see what it
// reaches.
function applySheetsToPage(document, sheets) {
  for (const text of sheets) {
    const style = document.createElement("style");
    style.textContent = text;
    document.head.append(style);
  }
}

test("a drawing's style sheets reach nothing outside it, and Mermaid's still style it", async (t) => {
  const { window, document } = await viewportPage(t);
  const outside = () =>
    ["page-button", "page-text"].map((id) => {
      const style = window.getComputedStyle(document.getElementById(id));
      return [style.display, style.color];
    });
  const before = outside();
  const frame = document.getElementById("frame");
  window.MIDENA_VIEWPORT.attach(frame);
  const svg = window.MIDENA_VIEWPORT.place(
    frame,
    drawing([MERMAID_SHEET, ...HOSTILE_SHEETS]),
  );
  assert.match(svg.id, /^midena-svg-[0-9a-z]+-[0-9a-f]{12}$/);
  assert.deepEqual(unscopedDrawingStyles(document), []);
  const sheets = [...svg.querySelectorAll("style")].map((s) => s.textContent);
  const text = sheets.join("\n");
  for (const gone of [
    /\bbody\b/,
    /\bhtml\b/,
    /:root/,
    /@font-face/,
    /@layer/,
    /@container/,
    /@page/,
    /^#mermaid-7/m,
  ])
    assert.doesNotMatch(text, gone);
  // Keyframes take the drawing's id, and its animations follow them.
  assert.match(text, new RegExp(`@keyframes ${svg.id}-dash `));
  assert.match(text, new RegExp(`animation: ${svg.id}-dash 20s`));
  assert.match(text, new RegExp(`@keyframes ${svg.id}-spinner-border `));
  // A sibling of the drawing is the page's: those selectors stay inside.
  assert.match(text, new RegExp(`#${svg.id} #mermaid-7 ?~ ?\\.btn`));
  assert.match(text, new RegExp(`#${svg.id} svg ?\\+ ?\\.btn`));

  applySheetsToPage(document, sheets);
  assert.deepEqual(outside(), before);
  const rect = svg.querySelector(".node rect");
  assert.equal(window.getComputedStyle(rect).fill, "#ff0000");
  // The same sheets unscoped hide the page: what the rewriting prevents.
  applySheetsToPage(document, HOSTILE_SHEETS);
  assert.notDeepEqual(outside(), before);
  assert.equal(
    window.getComputedStyle(document.getElementById("page-button")).display,
    "none",
  );
});

test("each drawing gets an id of its own, whatever id it carried", async (t) => {
  const { window } = await viewportPage(t);
  const R = window.MIDENA_RENDERED;
  const first = R.svgNodeFromMarkup(drawing([MERMAID_SHEET]));
  const second = R.svgNodeFromMarkup(drawing([MERMAID_SHEET]));
  assert.notEqual(first.id, second.id);
  // A drawing saved with a scoped sheet is scoped again under its new id.
  const again = R.svgNodeFromMarkup(first.outerHTML);
  assert.notEqual(again.id, first.id);
  const sheet = again.querySelector("style").textContent;
  assert.match(sheet, new RegExp(`^#${again.id} \\{`));
  assert.doesNotMatch(sheet, new RegExp(first.id));
  assert.match(sheet, new RegExp(`@keyframes ${again.id}-dash `));
});

test("a drawing's sheet that cannot load anything is all that stays", async (t) => {
  const { window } = await viewportPage(t);
  const svg = window.MIDENA_RENDERED.svgNodeFromMarkup(
    drawing([
      '@import "https://evil.example/x.css"; .btn{display:none}',
      ".n{background:url(https://evil.example/s)}",
      '.i{background:image-set("https://evil.example/i.png" 1x)}',
      '.w{background:-webkit-image-set("https://evil.example/w.png" 1x)}',
      '.s{background-image:src("https://evil.example/s.png")}',
      ".ok{marker-end:url(#arrow)}",
    ]),
  );
  assert.deepEqual(
    [...svg.querySelectorAll("style")].map((s) => s.textContent),
    [`#${svg.id} .ok { marker-end: url(#arrow); }`],
  );
});

test("a drawing's sheets are read in time linear in their size", async (t) => {
  const { window } = await viewportPage(t);
  const R = window.MIDENA_RENDERED;
  // The costliest text for the loading check: url( and three million
  // characters of space that do not end in a fragment. A check that went
  // back over the space for each character of it took three seconds at
  // 80,000 and would take hours here, so the bounds leave room for a slow
  // machine.
  const spaces = " ".repeat(3_000_000);
  let started = Date.now();
  const refused = R.svgNodeFromMarkup(
    drawing([`.n{fill:url(${spaces}x)}`, `.m{fill:url(${spaces}#a)}`]),
  );
  assert.equal(refused.querySelectorAll("style").length, 1);
  assert.ok(Date.now() - started < 10000, `${Date.now() - started} ms`);
  // A long sheet of rules is rebuilt rule by rule.
  const rules = Array.from(
    { length: 20000 },
    (_, i) =>
      `#mermaid-7 .n${i} > rect, svg .m${i}{fill:#ff0000;stroke-width:2px}`,
  ).join("");
  started = Date.now();
  const scoped = R.svgNodeFromMarkup(drawing([rules]));
  const text = scoped.querySelector("style").textContent;
  assert.equal(text.split("\n").length, 20000);
  assert.ok(Date.now() - started < 10000, `${Date.now() - started} ms`);
});

test("without a CSS parser of its own, a browser shows a drawing without its sheets", async (t) => {
  const { window, document } = await viewportPage(t);
  delete window.CSSStyleSheet.prototype.replaceSync;
  const frame = document.getElementById("frame");
  const svg = window.MIDENA_VIEWPORT.place(
    frame,
    drawing([MERMAID_SHEET, ".btn{display:none}"]),
  );
  assert.ok(svg.querySelector(".node rect"));
  assert.equal(svg.querySelectorAll("style").length, 0);
});

test("the scoping check finds a drawing placed without it", async (t) => {
  const { window, document } = await viewportPage(t);
  const frame = document.getElementById("frame");
  // Every way the viewport shows a drawing scopes it.
  window.MIDENA_VIEWPORT.place(frame, drawing(HOSTILE_SHEETS));
  const picture = document.createElement("div");
  document.body.append(picture);
  window.MIDENA_VIEWPORT.showPicture(picture, drawing(HOSTILE_SHEETS), "none");
  assert.deepEqual(unscopedDrawingStyles(document), []);
  // A drawing parsed and inserted any other way is caught.
  const parsed = new window.DOMParser().parseFromString(
    drawing([".btn{display:none}"]),
    "image/svg+xml",
  );
  frame.append(document.importNode(parsed.documentElement, true));
  assert.deepEqual(unscopedDrawingStyles(document), [
    "mermaid-7: drawing has no id of its own",
    "mermaid-7: .btn",
  ]);
});

// SVG markup becomes nodes in one place, svgNodeFromMarkup, which confines
// the drawing's styles; code that measures or rewrites markup it hands on as
// text reads it through MIDENA_RENDERED.readSvgMarkup.
function ownSvgParsing(source) {
  return /parseFromString\([^;]*?["']image\/svg\+xml["']|\.(?:importNode|adoptNode)\s*\(/.test(
    source,
  );
}

test("only the shared rendering script turns SVG markup into nodes", async () => {
  for (const [name, source] of await pageSources()) {
    if (name === "rendered-diagram-interactions.js") continue;
    assert.equal(ownSvgParsing(source), false, name);
  }
  // The check catches the parsing the editor once did itself.
  assert.ok(
    ownSvgParsing(
      'const parsed = new DOMParser().parseFromString(\n  String(svgMarkup || ""),\n  "image/svg+xml",\n);',
    ),
  );
  assert.ok(ownSvgParsing("host.append(document.importNode(root, true));"));
});

test("only web and same-site addresses become links", async (t) => {
  const R = await rendered(t);
  for (const bad of [
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "data:text/html,<script>",
    "vbscript:x",
    "//evil.example/",
    "/\\evil.example",
    "https://ok.example/\u0000",
    "ftp://files.example/",
    "",
  ]) {
    assert.equal(R.safeLinkUrl(bad), "", JSON.stringify(bad));
  }
  assert.equal(R.safeLinkUrl("/diagram.html?id=1"), "/diagram.html?id=1");
  assert.equal(R.safeLinkUrl("https://ok.example/a"), "https://ok.example/a");
});

async function pageSources() {
  const out = [];
  for (const dir of ["", "pages/"]) {
    for (const name of await readdir(new URL(dir, publicRoot))) {
      if (name.endsWith(".js")) {
        out.push([
          dir + name,
          await readFile(new URL(dir + name, publicRoot), "utf8"),
        ]);
      }
    }
  }
  return out;
}

const LOOSE_MERMAID = /securityLevel\s*:\s*['"](?!strict['"])/;
const SVG_AS_HTML = /\.innerHTML\s*=\s*[^;\n]*(?:svg|\.svg\b)/i;

test("every Mermaid render runs in strict mode", async () => {
  for (const [name, source] of await pageSources()) {
    assert.doesNotMatch(source, LOOSE_MERMAID, name);
  }
  // The check catches the setting MIDENA's pages once used.
  assert.match("securityLevel: 'loose'", LOOSE_MERMAID);
});

// Mermaid otherwise draws its "Syntax error in text" picture into a temporary
// element at the end of <body> and leaves it there after a failed render.
function mermaidConfigsWithoutQuietErrors(source) {
  const strict = source.match(/securityLevel\s*:/g) || [];
  const quiet = source.match(/suppressErrorRendering\s*:\s*true\b/g) || [];
  return strict.length - quiet.length;
}

// Mermaid is configured in diagram-render.js alone: one configuration, in
// strict mode with quiet failures, and no page script configures Mermaid
// itself.
function ownMermaidSetUp(source) {
  return /\bmermaid\s*\.\s*initialize\s*\(|securityLevel\s*:|suppressErrorRendering\s*:/.test(
    source,
  );
}

test("Mermaid is configured once, strictly and quietly, for every view", async () => {
  const sources = await pageSources();
  const shared = sources.find(([name]) => name === "diagram-render.js")[1];
  assert.equal(shared.match(/securityLevel\s*:/g).length, 1);
  assert.match(shared, /securityLevel:\s*"strict"/);
  assert.equal(mermaidConfigsWithoutQuietErrors(shared), 0);
  assert.equal(shared.match(/\bmermaid\.initialize\(/g).length, 1);
  for (const [name, source] of sources) {
    if (name === "diagram-render.js") continue;
    assert.equal(ownMermaidSetUp(source), false, name);
  }
  // The checks catch the configuration MIDENA's pages once carried.
  const old =
    'window.mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });';
  assert.equal(mermaidConfigsWithoutQuietErrors(old), 1);
  assert.ok(ownMermaidSetUp(old));
});

test("the shared configuration is what Mermaid is given", async (t) => {
  const page = await loadPage("embed.html", [
    "rendered-diagram-interactions.js",
    "diagram-viewport.js",
    "pages/mermaid-source.js",
    "diagram-render.js",
  ]);
  t.after(page.close);
  const RENDER = page.window.MIDENA_DIAGRAM_RENDER;
  const given = [];
  page.window.mermaid = { initialize: (config) => given.push(config) };
  const theme = RENDER.diagramTheme({
    flowchart: { fill_color: "#ABCDEF", font_size: 99 },
    sequence: { stroke_color: "javascript:x" },
  });
  theme.initMermaid("flowchart", { htmlLabels: true });
  theme.initMermaid("sequence");
  for (const config of given) {
    assert.equal(config.securityLevel, "strict");
    assert.equal(config.suppressErrorRendering, true);
    assert.equal(config.startOnLoad, false);
    // A diagram's directives can change none of these, nor bring CSS of its
    // own: Mermaid's own list (mermaid@12's default) and themeCSS.
    for (const key of [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "suppressErrorRendering",
      "maxEdges",
      "themeCSS",
    ])
      assert.ok(config.secure.includes(key), key);
  }
  // Every key the vendored Mermaid keeps from directives by default stays.
  const bundle = await readFile(
    new URL("vendor/mermaid/mermaid.min.js", publicRoot),
    "utf8",
  );
  const defaults = JSON.parse(bundle.match(/secure:(\[[^\]]*\])/)[1]);
  assert.ok(defaults.includes("securityLevel"));
  for (const key of defaults) assert.ok(given[0].secure.includes(key), key);
  assert.equal(given[0].flowchart.htmlLabels, true);
  assert.equal(given[0].themeVariables.primaryColor, "#abcdef");
  // The theme's values are checked and bounded before Mermaid sees them.
  assert.equal(given[0].themeVariables.fontSize, "28px");
  assert.equal(given[1].themeVariables.actorBorder, "#2563eb");
});

// The behaviours every view shares live in diagram-render.js; a page with
// its own copy would drift from it, as the editor's, the public page's and
// the embed page's copies once did.
const SHARED_RENDERING = [
  "loadScriptOnce",
  "ensureMermaid",
  "ensureBpmnViewer",
  "normaliseDiagramTheme",
  "themeFor",
  "applyDiagramThemeCss",
  "applyDiagramThemeToRenderedSvg",
  "setSvgAttrs",
  "mermaidConfig",
  "mermaidFlowchartConfig",
  "initMermaidSequence",
  "initMermaidFlowchart",
  "parseSvgLength",
  "svgDimensions",
  "ensureWhiteSvgBackground",
  "applySequenceLabelBadges",
  "applyRenderedLinks",
  "applyLinks",
  "refFromPath",
  "publicDiagramRef",
];

function ownRenderingHelpers(source) {
  const found = SHARED_RENDERING.filter((name) =>
    new RegExp(
      `\\bfunction\\s+${name}\\b|\\b${name}\\s*=\\s*(?:async\\s*)?(?:function\\b|\\([^)]*\\)\\s*=>|\\w+\\s*=>)`,
    ).test(source),
  );
  if (/\bDEFAULT_DIAGRAM_THEME\s*=/.test(source))
    found.push("DEFAULT_DIAGRAM_THEME");
  return found;
}

test("only the shared rendering script defines the shared rendering helpers", async () => {
  for (const [name, source] of await pageSources()) {
    if (name === "diagram-render.js") continue;
    assert.deepEqual(ownRenderingHelpers(source), [], name);
  }
  // The check catches the copies the pages once held.
  assert.deepEqual(ownRenderingHelpers("  function initMermaidSequence() {"), [
    "initMermaidSequence",
  ]);
  assert.deepEqual(
    ownRenderingHelpers("const themeFor = (type) => theme[type];"),
    ["themeFor"],
  );
  assert.deepEqual(ownRenderingHelpers("  const DEFAULT_DIAGRAM_THEME = {"), [
    "DEFAULT_DIAGRAM_THEME",
  ]);
  assert.deepEqual(ownRenderingHelpers("RENDER.ensureMermaid();"), []);
});

test("no page assigns SVG markup as HTML", async () => {
  for (const [name, source] of await pageSources()) {
    assert.doesNotMatch(source, SVG_AS_HTML, name);
  }
  // The check catches the assignments the public pages once made.
  assert.match("canvas.innerHTML = svgXml;", SVG_AS_HTML);
  assert.match("preview.innerHTML = result.svg;", SVG_AS_HTML);
});

// bpmn-js's licence requires its bpmn.io watermark to stay fully visible
// wherever the modeller or viewer is shown (exported images leave it out, as
// bpmn-js's own saveSVG does).
function watermarkHidden(css) {
  return /\.bjs-powered-by\b[^{]*\{[^}]*(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0)/.test(
    css,
  );
}

test("the bpmn.io watermark stays visible", async () => {
  const css = await readFile(new URL("styles.css", publicRoot), "utf8");
  assert.equal(watermarkHidden(css), false);
  assert.equal(watermarkHidden(".bjs-powered-by {\n  display: none;\n}"), true);
});
