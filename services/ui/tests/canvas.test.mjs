// Canvas diagrams in the browser: draw.io files are read within bounds and
// brought to the stored form with a report of what was left out; the
// editor (the real maxGraph bundle, as the build vendors it) keeps labels
// as text, marks its changes for the personal draft and saves the model with
// a picture; the public and embed pages show the saved picture without
// loading maxGraph; and the vendored bundle turns no text into code.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir, writeFile, mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { appPage } from "./support/app-page.mjs";
import { unnamedButtons } from "./support/accessible-names.mjs";
import { loadPage, pageScripts } from "./support/load-page.mjs";
import {
  MAXGRAPH_VERSION,
  codeEvaluationSites,
  noEvalPlugin,
} from "../scripts/maxgraph-bundle.mjs";

const uiRoot = new URL("../", import.meta.url);
const publicRoot = new URL("../public/", import.meta.url);
const MAXGRAPH = new URL("vendor/maxgraph/maxgraph.min.js", publicRoot);
const ID = "aaaaaaaa-0000-4000-8000-0000000000c1";
const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz012345";
const HOSTILE = '<img src=x onerror="window.pwned=1">Hello';
const json = (value) => JSON.parse(JSON.stringify(value));

function stored(cells = "") {
  return `<mxGraphModel><root><mxCell id="0" /><mxCell id="1" parent="0" />${cells}</root></mxGraphModel>`;
}

const SAVED = stored(
  '<mxCell id="2" parent="1" value="&lt;img src=x onerror=&quot;window.pwned=1&quot;&gt;Hello" style="rounded=1" vertex="1"><mxGeometry x="40" y="40" width="120" height="60" as="geometry" /></mxCell>',
);

// --- The model module on its own ------------------------------------------

async function model(t) {
  const dom = new JSDOM("<!doctype html><body></body>", {
    runScripts: "outside-only",
  });
  t.after(() => dom.window.close());
  // jsdom has no streams engine; the page uses the platform's.
  dom.window.DecompressionStream = DecompressionStream;
  const file = new URL("pages/canvas-model.js", publicRoot);
  new vm.Script(await readFile(file, "utf8"), {
    filename: file.href,
  }).runInContext(dom.getInternalVMContext());
  // The module, with the test's own XML reader in the same realm.
  return Object.assign(Object.create(dom.window.MIDENA_CANVAS_MODEL), {
    parse: (xml) =>
      new dom.window.DOMParser().parseFromString(xml, "application/xml"),
  });
}

// draw.io's compressed page: Base64 of raw DEFLATE of the URI-encoded XML.
async function compress(xml) {
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  writer.write(new TextEncoder().encode(encodeURIComponent(xml)));
  writer.close();
  const chunks = [];
  for await (const chunk of stream.readable) chunks.push(chunk);
  return Buffer.concat(chunks).toString("base64");
}

const PAGE_ONE =
  '<mxGraphModel dx="1000" grid="1"><root><mxCell id="0"/><mxCell id="1" parent="0"/>' +
  '<mxCell id="a" value="&lt;b&gt;Start&lt;/b&gt;&lt;br&gt;here&lt;img src=x onerror=alert(1)&gt;" style="ellipse;whiteSpace=wrap;html=1;fillColor=default;" vertex="1" parent="1"><mxGeometry x="10.123456789" y="20" width="80" height="40" as="geometry"/></mxCell>' +
  '<UserObject label="Docs" link="javascript:alert(1)" tooltip="&lt;img&gt;" owner="ops" id="b"><mxCell style="shape=image;image=https://evil.example/t.png;" vertex="1" parent="1"><mxGeometry x="200" width="60" height="60" as="geometry"/></mxCell></UserObject>' +
  '<mxCell id="c" value="AWS" style="shape=mxgraph.aws4.resourceIcon;getStyle=1;" vertex="1" parent="1" getStyle="boom"><mxGeometry x="300" width="60" height="60" as="geometry"/></mxCell>' +
  '<mxCell id="e" style="edgeStyle=orthogonalEdgeStyle;rounded=0;html=1;endArrow=block;" edge="1" parent="1" source="a" target="b"><mxGeometry relative="1" as="geometry"><Array as="points"><mxPoint x="150" y="1e2"/></Array></mxGeometry></mxCell>' +
  '<mxCell id="orphan" value="x" vertex="1" parent="missing"/>' +
  '<mxCell id="loop1" vertex="1" parent="loop2"/><mxCell id="loop2" vertex="1" parent="loop1"/>' +
  '<mxCell id="bad id!" value="renamed" vertex="1" parent="1"/>' +
  '<mxCell id="e2" edge="1" parent="1" source="bad id!" target="gone"><mxGeometry relative="1" as="geometry"/></mxCell>' +
  "</root></mxGraphModel>";
const PAGE_TWO = stored(
  '<mxCell id="2" parent="1" value="Second" vertex="1"><mxGeometry width="10" height="10" as="geometry" /></mxCell>',
);

test("a compressed draw.io file opens page by page, in the stored form, with a report", async (t) => {
  const M = await model(t);
  const file = `<mxfile host="drawio"><diagram name="Overview" id="p1">${await compress(PAGE_ONE)}</diagram><diagram name="Detail" id="p2">${PAGE_TWO}</diagram></mxfile>`;
  assert.equal(M.looksLikeDrawio(file), true);
  const pages = M.readPages(file);
  assert.deepEqual(json(pages.map((page) => page.name)), [
    "Overview",
    "Detail",
  ]);
  const second = M.normaliseModel(await pages[1].load());
  assert.equal(second.xml, PAGE_TWO);

  const { xml, report } = M.normaliseModel(await pages[0].load());
  const doc = M.parse(xml);
  const cells = [...doc.getElementsByTagName("mxCell")];
  const byId = Object.fromEntries(cells.map((c) => [c.getAttribute("id"), c]));
  // Labels are text: the HTML label's markup is read, never kept.
  assert.equal(byId.a.getAttribute("value"), "Start\nhere");
  assert.equal(
    byId.a.getAttribute("style"),
    "shape=ellipse;perimeter=ellipsePerimeter;whiteSpace=wrap;fillColor=#ffffff",
  );
  assert.equal(
    byId.a.firstElementChild.getAttribute("x"),
    "10.123457",
    "numbers keep six decimals",
  );
  // The wrapper's label stays; its link, tooltip and properties go, and so
  // do the picture and the unknown shape.
  assert.equal(byId.b.getAttribute("value"), "Docs");
  assert.equal(byId.b.getAttribute("style"), null);
  assert.equal(byId.c.getAttribute("getStyle"), null);
  assert.equal(byId.c.getAttribute("style"), null);
  assert.equal(
    byId.e.getAttribute("style"),
    "edgeStyle=orthogonalEdgeStyle;rounded=0;endArrow=block",
  );
  assert.equal(
    byId.e.querySelector("Array > mxPoint").getAttribute("y"),
    "100",
  );
  // Ids outside the stored alphabet are renamed with their references; a
  // reference to a cell that is not kept goes.
  assert.equal(byId.c1.getAttribute("value"), "renamed");
  assert.equal(byId.e2.getAttribute("source"), "c1");
  assert.equal(byId.e2.getAttribute("target"), null);
  for (const gone of ["orphan", "loop1", "loop2"])
    assert.equal(byId[gone], undefined);
  assert.doesNotMatch(xml, /evil\.example|javascript:|onerror=|tooltip|owner/);
  assert.deepEqual(json(report), {
    cells: 8,
    images: 1,
    shapes: 1,
    links: 1,
    tooltips: 1,
    properties: 1,
    htmlLabels: 1,
    settings: 1,
    droppedCells: 3,
  });
  assert.equal(
    M.reportText(report),
    "1 image and 1 custom shape were replaced with rectangles. 1 link, 1 tooltip and 1 set of custom properties were removed. 1 formatted label became plain text. 3 cells that did not belong to the page's tree were left out. 1 style setting MIDENA does not draw was left out.",
  );
  assert.equal(M.reportText(second.report), "");
});

test("the sample draw.io file imports as the API's test fixture holds it", async (t) => {
  // services/api/tests/test_canvas.py checks the API stores this unchanged.
  const M = await model(t);
  const [first, second] = M.readPages(
    await readFile(new URL("fixtures/sample.drawio", import.meta.url), "utf8"),
  );
  assert.equal(second.name, "Contacts");
  const { xml, report } = M.normaliseModel(await first.load());
  const fixture = await readFile(
    new URL("../../api/tests/fixtures/canvas-sample.xml", import.meta.url),
    "utf8",
  );
  assert.equal(xml, fixture.trim());
  assert.equal(
    M.reportText(report),
    "1 image and 1 custom shape were replaced with rectangles. 1 link and 1 tooltip were removed. 7 formatted labels became plain text. 5 style settings MIDENA does not draw were left out.",
  );
  // The stored form reads back as itself.
  const [again] = M.readPages(xml);
  assert.equal(M.normaliseModel(await again.load()).xml, xml);
});

test("a draw.io picture, a bare model and a page without a layer all import", async (t) => {
  const M = await model(t);
  const svg = `<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><svg xmlns="http://www.w3.org/2000/svg" content="${encodeURIComponent(`<mxfile><diagram name="Pic">${PAGE_TWO}</diagram></mxfile>`)}"><rect/></svg>`;
  const [picture] = M.readPages(svg);
  assert.equal(picture.name, "Pic");
  assert.equal(M.normaliseModel(await picture.load()).xml, PAGE_TWO);

  const [bare] = M.readPages(PAGE_TWO);
  assert.equal(bare.name, "Page-1");
  const lonely = M.normaliseModel(
    await M.readPages(
      '<mxGraphModel><root><mxCell id="r"/></root></mxGraphModel>',
    )[0].load(),
  );
  assert.equal(
    lonely.xml,
    '<mxGraphModel><root><mxCell id="r" /><mxCell id="1" parent="r" /></root></mxGraphModel>',
  );
  assert.equal(M.emptyModelXml(), stored());
});

test("what cannot be read safely is refused with a reason", async (t) => {
  const M = await model(t);
  const refused = (text, pattern) =>
    assert.throws(() => M.readPages(text), pattern);
  refused(
    '<!DOCTYPE m [<!ENTITY a "aaaa">]><mxGraphModel><root>&a;</root></mxGraphModel>',
    /declares entities/,
  );
  refused("<mxGraphModel><root>", /not well-formed/);
  refused("<html/>", /not a draw\.io file/);
  refused('<svg xmlns="http://www.w3.org/2000/svg"/>', /no draw\.io diagram/);
  refused("<mxfile/>", /no pages/);
  refused(`<mxfile>${"x".repeat(M.MAX_FILE_BYTES)}</mxfile>`, /larger than/);
  const [junk] = M.readPages(
    '<mxfile><diagram name="J">@@@</diagram></mxfile>',
  );
  await assert.rejects(junk.load(), /neither XML nor its compressed form/);
  const [noRoot] = M.readPages("<mxGraphModel/>");
  const rootless = await noRoot.load();
  assert.throws(() => M.normaliseModel(rootless), /has no root/);
});

test("a compressed page is inflated only up to the stored bound", async (t) => {
  const M = await model(t);
  const bomb = await compress(
    stored(`<mxCell id="2" value="${"a".repeat(M.MAX_INFLATED_BYTES)}"/>`),
  );
  assert.ok(bomb.length < 20000, "the bomb is small before inflating");
  const [page] = M.readPages(
    `<mxfile><diagram name="Bomb">${bomb}</diagram></mxfile>`,
  );
  await assert.rejects(page.load(), /larger than 3 MiB once decompressed/);
  // A page just within the bound still opens.
  const [fine] = M.readPages(
    `<mxfile><diagram>${await compress(PAGE_TWO)}</diagram></mxfile>`,
  );
  assert.equal((await fine.load()).nodeName, "mxGraphModel");
});

test("the browser's style allowlist keeps only what the API stores", async (t) => {
  const M = await model(t);
  const report = {
    settings: 0,
  };
  assert.equal(
    M.styleText(
      [
        ["fillColor", "url(https://evil.example/x)"],
        ["fontFamily", "x;javascript:alert(1)"],
        ["shape", "image"],
        ["image", "https://evil.example/i.png"],
        ["link", "javascript:alert(1)"],
        ["fontSize", "1e9"],
        ["strokeColor", "white"],
        ["rounded", "true"],
        ["opacity", "250"],
        ["shape", "connector"],
      ],
      false,
      report,
    ),
    "fontSize=400;strokeColor=#ffffff;rounded=1;opacity=100",
  );
  assert.equal(report.settings, 5);
});

// --- The vendored bundle ---------------------------------------------------

test("the vendored maxGraph bundle turns no text into code, where the diagram page loads it", async () => {
  const bundle = await readFile(MAXGRAPH, "utf8");
  assert.deepEqual(codeEvaluationSites(bundle), []);
  assert.ok(
    bundle.startsWith(`/*! @maxgraph/core ${MAXGRAPH_VERSION} | Apache-2.0`),
  );
  assert.ok(existsSync(new URL("vendor/maxgraph/LICENSE", publicRoot)));
  const pkg = JSON.parse(
    await readFile(new URL("package.json", uiRoot), "utf8"),
  );
  assert.equal(pkg.dependencies["@maxgraph/core"], MAXGRAPH_VERSION);
  const diagramJs = await readFile(
    new URL("pages/diagram.js", publicRoot),
    "utf8",
  );
  assert.match(
    diagramJs,
    /loadScriptOnce\("\/vendor\/maxgraph\/maxgraph\.min\.js"\)/,
  );
  // The check finds each way of turning text into code.
  for (const code of [
    "a=eval(b)",
    "x = eval (y)",
    "new Function('return 1')",
    "x=Function ('a', 'b')",
    'Function("return this")()',
  ])
    assert.equal(codeEvaluationSites(code).length, 1, code);
  assert.deepEqual(
    codeEvaluationSites("evaluate(x); doEval; Functions(1)"),
    [],
  );
});

test("the build stops when maxGraph's eval is not where it was reviewed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "midena-maxgraph-"));
  try {
    const file = path.join(dir, "utils.js");
    let load;
    noEvalPlugin.setup({ onLoad: (_filter, fn) => (load = fn) });
    await writeFile(
      file,
      "export const doEval = (expression) => { return eval(expression); };",
    );
    assert.deepEqual(json(await load({ path: file })), {
      contents:
        "export const doEval = (expression) => { throw new Error('eval is disabled'); };",
      loader: "js",
    });
    await writeFile(file, "export const doEval = (e) => (0, eval)(e);");
    await assert.rejects(load({ path: file }), /doEval's body was not found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

async function sources() {
  const out = [];
  for (const dir of ["", "pages/"])
    for (const name of await readdir(new URL(dir, publicRoot)))
      if (/\.(js|html)$/.test(name))
        out.push([
          dir + name,
          await readFile(new URL(dir + name, publicRoot), "utf8"),
        ]);
  return out;
}

// Graphs made, or label and tooltip settings changed, anywhere but the
// canvas editor's one shared function.
function handRolledGraphs(name, source) {
  const found = [];
  const pattern =
    /\bnew\s+[\w.$]*\bGraph\s*\(|\.setHtmlLabels\s*\(|\bisHtmlLabel\s*=|\.setTooltips\s*\(|setAllowEval\s*\(/g;
  for (const match of source.matchAll(pattern)) {
    const before = source.slice(0, match.index);
    const inShared =
      name === "pages/canvas-editor.js" &&
      /function (configureGraph|createGraph)\([^)]*\) \{[^}]*$/.test(before);
    if (!inShared) found.push(`${name}: ${match[0]}`);
  }
  return found;
}

test("every maxGraph graph keeps labels plain text through one shared function", async () => {
  const all = await sources();
  assert.deepEqual(
    all.flatMap(([name, source]) => handRolledGraphs(name, source)),
    [],
  );
  const editor = all.find(([name]) => name === "pages/canvas-editor.js")[1];
  assert.equal(editor.match(/\bnew\s+mg\.Graph\s*\(/g).length, 1);
  // The pages that load maxGraph load the editor that holds the function,
  // and the public and embed pages load neither.
  const loaders = all
    .filter(([, source]) => /["']\/vendor\/maxgraph\//.test(source))
    .map(([name]) => name);
  assert.deepEqual(loaders, ["pages/diagram.js"]);
  const html = Object.fromEntries(all);
  assert.match(html["diagram.html"], /src="\/pages\/canvas-editor\.js"/);
  for (const page of ["public-diagram.html", "embed.html"])
    assert.doesNotMatch(html[page], /maxgraph|canvas-editor/i, page);
  // The check finds a graph made elsewhere and labels switched back to HTML.
  assert.equal(
    handRolledGraphs(
      "pages/other.js",
      "const g = new window.MaxGraph.Graph(el); g.setHtmlLabels(true);",
    ).length,
    2,
  );
  assert.equal(
    handRolledGraphs(
      "pages/canvas-editor.js",
      "function open() {\n  graph.isHtmlLabel = () => true;\n}",
    ).length,
    1,
  );
});

// --- The editor on the diagram page ---------------------------------------

const SCRIPTS = await pageScripts("diagram.html");

async function canvasPage(t, options = {}) {
  const w = {
    diagram: {
      id: 1,
      uuid: ID,
      name: "Network map",
      diagram_type: "canvas",
      visibility: "internal",
      tags: [],
      current_version_number: 2,
      locked: false,
      source_text: SAVED,
      bpmn_xml: SAVED,
      svg_xml: null,
      entity_links: [],
      metadata_links: [],
      can_write: true,
      can_delete: true,
      can_manage_sharing: true,
      ...options.diagram,
    },
  };
  const page = await appPage(t, "diagram.html", SCRIPTS, {
    query: `?id=${ID}`,
    libraries: [MAXGRAPH],
    setup(window) {
      window.DecompressionStream = DecompressionStream;
      const wait = window.setTimeout.bind(window);
      window.setTimeout = (fn, ms, ...rest) =>
        wait(fn, ms === 2000 ? 0 : ms, ...rest);
    },
    api: (method, path, body) => {
      if (path === `/api/v1/diagrams/${ID}` && method === "GET")
        return [200, w.diagram];
      if (path === `/api/v1/diagrams/${ID}/lock`)
        return w.diagram.locked
          ? [423, { detail: "Diagram is locked by another user" }]
          : [200, { ok: true, expires_at: "2026-12-08T10:15:00" }];
      if (path === `/api/v1/diagrams/${ID}/draft`) {
        if (method === "GET") return [404, { detail: "Draft not found" }];
        if (method === "PUT")
          return [200, { ...body, updated_at: "2026-12-08T10:00:00" }];
        return [200, { ok: true }];
      }
      if (path === `/api/v1/diagrams/${ID}/save` && method === "POST") {
        // Someone else saved version 3 meanwhile.
        if (options.theirs && body.base_version_number !== 3)
          return [
            409,
            {
              detail: {
                current_version_number: 3,
                updated_by: "bea",
                updated_at: "2026-12-08T09:30:00",
              },
            },
          ];
        w.diagram = {
          ...w.diagram,
          current_version_number: 3,
          source_text: body.source_text,
          svg_xml: body.svg_xml,
        };
        return [200, { id: 9, version_number: 3 }];
      }
      if (path.endsWith("/versions")) return [200, { items: [] }];
      if (path === "/api/v1/diagram-ai/status")
        return [200, { enabled: false, allowed: false }];
      return undefined;
    },
  });
  const graph = () => page.window.MIDENA_CANVAS.graph();
  const drafts = () => page.sent("PUT", `/api/v1/diagrams/${ID}/draft`);
  return { ...page, w, graph, drafts };
}

test("a canvas opens in the editor with its labels as text", async (t) => {
  const p = await canvasPage(t);
  assert.deepEqual(p.errors, []);
  assert.equal(p.$("canvasPane").classList.contains("d-none"), false);
  assert.equal(p.$("canvas").classList.contains("d-none"), true);
  assert.equal(p.$("entityLinkCard").classList.contains("d-none"), true);
  assert.match(p.$("diagramMeta").textContent, /^Canvas · Version 2/);
  // The Export dialog offers the source as a draw.io file.
  await p.click("exportBtn");
  assert.equal(p.$("exportSourceLabel").textContent, "draw.io file (.drawio)");
  p.$("exportModal").classList.remove("show");
  // The shortcuts sheet lists the canvas's own keys.
  p.doc.body.dispatchEvent(
    new p.window.KeyboardEvent("keydown", { key: "?", bubbles: true }),
  );
  const keys = p.doc.querySelector(
    '[data-shortcut-group="Canvas (with the drawing focused)"]',
  );
  assert.match(keys.textContent, /Ctrl\+DDuplicate/);
  assert.match(keys.textContent, /F2orDouble-clickEdit the label/);
  p.$("shortcutsModal").classList.remove("show");
  const container = p.$("canvasGraph");
  assert.equal(container.querySelectorAll("img, foreignObject").length, 0);
  assert.deepEqual(
    json([...container.querySelectorAll("text")].map((n) => n.textContent)),
    ['<img src=x onerror="window.pwned=1">Hello'],
  );
  const cell = p.graph().getDataModel().getCell("2");
  assert.equal(p.graph().isHtmlLabel(cell), false);
  assert.equal(p.window.pwned, undefined);
  // The palette offers the built-in shapes, the zoom tools are those of
  // the other diagrams, and maxGraph's tooltips are not there to show text
  // as HTML.
  assert.deepEqual(
    [...p.doc.querySelectorAll("[data-canvas-shape]")].map(
      (b) => b.dataset.canvasShape,
    ),
    json(p.window.MIDENA_CANVAS.PALETTE.map((item) => item.id)),
  );
  assert.ok(p.$("canvasFrame").querySelector(".midena-viewport-tools"));
  assert.equal(p.graph().getPlugin("TooltipHandler"), undefined);
  // Nothing is a draft until it changes.
  assert.deepEqual(p.drafts(), []);
});

test("a graph without the shared settings would draw an HTML label as markup", async (t) => {
  // The counter-proof for the test above: maxGraph itself renders HTML
  // labels when asked, so the shared settings are what keep them text.
  const p = await canvasPage(t);
  const mg = p.window.MaxGraph;
  const host = p.doc.createElement("div");
  p.doc.body.append(host);
  const loose = new mg.Graph(host);
  loose.setHtmlLabels(true);
  loose.batchUpdate(() =>
    loose.insertVertex({
      parent: loose.getDefaultParent(),
      value: HOSTILE,
      position: [10, 10],
      size: [80, 30],
    }),
  );
  assert.ok(host.querySelector("img"));
  loose.destroy();
});

test("the in-place label editor takes plain text only", async (t) => {
  const p = await canvasPage(t);
  const graph = p.graph();
  const cell = graph.getDataModel().getCell("2");
  graph.startEditingAtCell(cell);
  const field = p.doc.querySelector(".mxCellEditor");
  assert.ok(field);
  field.textContent = "";
  field.focus();
  const range = p.doc.createRange();
  range.selectNodeContents(field);
  p.window.getSelection().removeAllRanges();
  p.window.getSelection().addRange(range);
  const paste = new p.window.Event("paste", {
    bubbles: true,
    cancelable: true,
  });
  paste.clipboardData = {
    getData: (type) =>
      type === "text/plain"
        ? "Pasted text"
        : '<img src=x onerror="window.pwned=2">',
  };
  field.dispatchEvent(paste);
  assert.equal(paste.defaultPrevented, true);
  assert.equal(field.querySelectorAll("img").length, 0);
  assert.equal(field.textContent, "Pasted text");
  graph.stopEditing(false);
  assert.equal(cell.getValue(), "Pasted text");
  assert.equal(p.window.pwned, undefined);
});

test("changes are kept as the draft, and a save sends the model with its picture", async (t) => {
  const p = await canvasPage(t);
  p.window.MIDENA_CANVAS.insert("decision");
  await p.wait();
  const [draft] = p.drafts();
  assert.equal(draft.diagram_type, "canvas");
  assert.equal(draft.base_version_number, 2);
  assert.match(
    draft.source_text,
    /<mxCell id="3" parent="1" style="shape=rhombus;perimeter=rhombusPerimeter;whiteSpace=wrap" vertex="1"><mxGeometry x="\d+" y="\d+" width="110" height="80" as="geometry" \/><\/mxCell><\/root><\/mxGraphModel>$/,
  );
  assert.match(p.$("draftState").textContent, /^Draft saved/);

  // Undo puts the saved version back, so the draft goes.
  await p.click(p.doc.querySelector('[data-canvas-action="undo"]'));
  await p.wait();
  assert.equal(p.sent("DELETE", `/api/v1/diagrams/${ID}/draft`).length, 1);
  await p.click(p.doc.querySelector('[data-canvas-action="redo"]'));

  await p.click("saveBtn");
  p.$("changeSummaryInput").value = "Added a decision";
  p.$("saveVersionForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const [save] = p.sent("POST", `/api/v1/diagrams/${ID}/save`);
  assert.equal(save.diagram_type, "canvas");
  assert.equal(save.change_summary, "Added a decision");
  assert.match(save.source_text, /shape=rhombus/);
  assert.match(save.svg_xml, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.doesNotMatch(save.svg_xml, /foreignObject|<img|<image|<style/);
  assert.match(
    save.svg_xml,
    /<text[^>]*>&lt;img src=x onerror="window\.pwned=1"&gt;Hello<\/text>/,
  );
});

// Every cell the editor writes has an id the API accepts. maxGraph's
// ConnectionHandler adds each connector drawn by dragging with the id "",
// which it keeps (it makes ids only for null ones), so the first drawn
// connector was refused on save with "an id is 1 to 128 letters...".
function storedIds(xml) {
  return [...xml.matchAll(/<mxCell\b[^>]*?\bid="([^"]*)"/g)].map((m) => m[1]);
}

test("connectors drawn by dragging are saved with ids the API accepts", async (t) => {
  const p = await canvasPage(t);
  const C = p.window.MIDENA_CANVAS;
  const graph = p.graph();
  C.insert("rectangle");
  C.insert("ellipse");
  const [a, b, c] = graph.getChildVertices(graph.getDefaultParent());
  const connections = graph.getPlugin("ConnectionHandler");
  // The handler's own path for a drag that ends on a shape.
  const drag = () => new p.window.MouseEvent("mouseup");
  connections.connect(a, b, drag());
  connections.connect(b, c, drag());
  await p.wait();
  const rule = new RegExp(
    `^(?:${p.window.MIDENA_CANVAS_MODEL.RULES.idPattern})$`,
  );
  const ids = storedIds(C.source());
  assert.equal(graph.getChildEdges(graph.getDefaultParent()).length, 2);
  assert.deepEqual(
    ids.filter((id) => !rule.test(id)),
    [],
    ids.join(" "),
  );
  assert.equal(new Set(ids).size, ids.length);
  const [draft] = p.drafts().slice(-1);
  assert.deepEqual(
    storedIds(draft.source_text).filter((id) => !rule.test(id)),
    [],
  );
});

test("the id check catches the empty id maxGraph gives a dragged connector", async (t) => {
  const p = await canvasPage(t);
  const rule = new RegExp(
    `^(?:${p.window.MIDENA_CANVAS_MODEL.RULES.idPattern})$`,
  );
  const ids = storedIds(
    '<mxCell id="0" /><mxCell id="" parent="1" edge="1" />',
  );
  assert.deepEqual(
    ids.filter((id) => !rule.test(id)),
    [""],
  );
  // And maxGraph alone keeps it: without MIDENA's guard the model stores "".
  const mg = p.window.MaxGraph;
  const bare = new mg.Graph(p.doc.createElement("div"));
  const parent = bare.getDefaultParent();
  const x = bare.insertVertex({ parent, position: [0, 0], size: [10, 10] });
  const y = bare.insertVertex({ parent, position: [50, 0], size: [10, 10] });
  const edge = bare
    .getPlugin("ConnectionHandler")
    .insertEdge(parent, "", "", x, y, {});
  assert.equal(edge.getId(), "");
  bare.destroy();
});

test("a canvas save refused for a newer version offers reload or save, without a text comparison", async (t) => {
  const p = await canvasPage(t, { theirs: true });
  p.window.MIDENA_CANVAS.insert("decision");
  await p.wait();
  await p.click("saveBtn");
  p.$("changeSummaryInput").value = "Mine";
  p.$("saveVersionForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.ok(p.$("conflictModal").classList.contains("show"));
  assert.match(
    p.$("conflictText").textContent,
    /^bea saved version 3 at \d\d:\d\d while you were editing\.$/,
  );
  assert.match(p.$("conflictHelp").textContent, /started from version 2/);
  assert.ok(p.$("conflictCompareBtn").classList.contains("d-none"));
  await p.click("conflictOverwriteBtn");
  const saves = p.sent("POST", `/api/v1/diagrams/${ID}/save`);
  assert.deepEqual(
    saves.map((body) => body.base_version_number),
    [2, 3],
  );
  assert.match(p.$("draftState").textContent, /^Saved as version 3/);
});

test("a canvas someone else is editing opens read only", async (t) => {
  const p = await canvasPage(t, {
    diagram: {
      locked: true,
      locked_by: "bea",
      lock_expires_at: "2026-12-08T10:15:00",
      lock_held_by_me: false,
    },
  });
  assert.match(p.$("lockBannerText").textContent, /^bea is editing/);
  assert.ok(p.$("canvasPane").classList.contains("canvas-read-only"));
  assert.equal(p.graph().isCellsLocked(), true);
  p.window.MIDENA_CANVAS.insert("decision");
  await p.wait();
  assert.deepEqual(p.drafts(), []);
  assert.deepEqual(p.sent("POST", `/api/v1/diagrams/${ID}/lock`), []);
});

test("keys and the properties panel change the selection within the allowlist", async (t) => {
  const p = await canvasPage(t);
  const graph = p.graph();
  const key = (keyCode, init = {}) =>
    p.$("canvasFrame").dispatchEvent(
      new p.window.KeyboardEvent("keydown", {
        keyCode,
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  graph.setSelectionCell(graph.getDataModel().getCell("2"));
  assert.equal(p.$("canvasProperties").classList.contains("d-none"), false);
  assert.equal(p.$("canvasLabelInput").value, HOSTILE);
  await p.type("canvasFillInput", "#ff0000", "change");
  await p.type("canvasFontSizeInput", "999", "change");
  p.$("canvasDashedInput").checked = true;
  p.$("canvasDashedInput").dispatchEvent(new p.window.Event("change"));
  await p.type("canvasLabelInput", "Router", "change");
  const style = json(graph.getDataModel().getCell("2").getStyle());
  assert.deepEqual(style, {
    rounded: 1,
    fillColor: "#ff0000",
    fontSize: 96,
    dashed: 1,
  });
  assert.equal(graph.getDataModel().getCell("2").getValue(), "Router");

  key(68, { ctrlKey: true }); // duplicate
  assert.equal(graph.getSelectionCells().length, 1);
  assert.notEqual(graph.getSelectionCell().getId(), "2");
  key(39); // nudge right
  key(46); // delete
  assert.equal(graph.getDataModel().getCell("2").getValue(), "Router");
  assert.equal(graph.getDefaultParent().getChildCount(), 1);
  key(90, { ctrlKey: true }); // undo the delete
  assert.equal(graph.getDefaultParent().getChildCount(), 2);
  // Keys typed into the properties panel stay there.
  p.$("canvasLabelInput").dispatchEvent(
    new p.window.KeyboardEvent("keydown", { keyCode: 46, bubbles: true }),
  );
  assert.equal(graph.getDefaultParent().getChildCount(), 2);
  assert.match(
    p.window.MIDENA_CANVAS.source(),
    /fillColor=#ff0000;fontSize=96;dashed=1/,
  );
});

test("the wheel zooms around the pointer and a drag on empty canvas moves the view", async (t) => {
  const p = await canvasPage(t);
  const view = p.graph().getView();
  view.scaleAndTranslate(1, 0, 0);
  p.$("canvasFrame").dispatchEvent(
    new p.window.WheelEvent("wheel", {
      deltaY: -100,
      clientX: 200,
      clientY: 100,
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.ok(view.scale > 1.2 && view.scale < 1.3, String(view.scale));
  // The point under the pointer stays where it was.
  assert.ok(Math.abs(200 / view.scale - view.translate.x - 200) < 1e-6);
  assert.match(
    p.$("canvasFrame").querySelector(".midena-viewport-readout").textContent,
    /^12\d%$/,
  );

  view.scaleAndTranslate(1, 0, 0);
  const svg = p.$("canvasGraph").querySelector("svg");
  const mouse = (type, x, y) =>
    svg.dispatchEvent(
      new p.window.MouseEvent(type, {
        clientX: x,
        clientY: y,
        button: 0,
        buttons: type === "mouseup" ? 0 : 1,
        bubbles: true,
        cancelable: true,
      }),
    );
  mouse("mousedown", 600, 500);
  mouse("mousemove", 650, 540);
  mouse("mousemove", 700, 560);
  mouse("mouseup", 700, 560);
  assert.deepEqual([view.translate.x, view.translate.y], [100, 60]);
  // Nothing in the drawing moved, so there is no draft.
  await p.wait();
  assert.deepEqual(p.drafts(), []);
});

test("a reader who may not change the canvas sees it without the editing tools", async (t) => {
  const p = await canvasPage(t, { diagram: { can_write: false } });
  assert.ok(p.$("canvasPane").classList.contains("canvas-read-only"));
  const graph = p.graph();
  assert.equal(graph.isCellsLocked(), true);
  assert.equal(p.window.MIDENA_CANVAS.insert("rectangle"), null);
  assert.equal(graph.getDefaultParent().getChildCount(), 1);
});

test("a draw.io file imports into the canvas editor, saying what was left out", async (t) => {
  const p = await canvasPage(t);
  await p.click("importBtn");
  const file = `<mxfile><diagram name="One">${PAGE_TWO}</diagram><diagram name="Two">${await compress(PAGE_ONE)}</diagram></mxfile>`;
  await p.type("importSource", file, "change");
  assert.equal(p.$("importPage").classList.contains("d-none"), false);
  assert.deepEqual(
    [...p.$("importPage").options].map((o) => o.textContent),
    ["One", "Two"],
  );
  p.$("importPage").value = "1";
  await p.click("applyImportBtn");
  await p.wait();
  assert.match(
    p.$("canvasImportReportText").textContent,
    /^Imported “Two” from draw\.io\. 1 image and 1 custom shape were replaced with rectangles\./,
  );
  const [draft] = p.drafts();
  assert.match(draft.source_text, /value="Docs"/);
  assert.doesNotMatch(draft.source_text, /evil\.example|javascript:/);
  await p.click("canvasImportReportClose");
  assert.ok(p.$("canvasImportReport").classList.contains("d-none"));

  // The draw.io export is the model the editor holds, as one page.
  await p.click("exportBtn");
  p.$("exportFormatSource").checked = true;
  p.$("exportForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const [download] = p.record.downloads;
  assert.equal(download.name, "network-map.drawio");
  const text = await p.blobText(p.record.blobs.at(-1));
  assert.match(
    text,
    /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<mxfile host="MIDENA"><diagram id="midena-page-1" name="Page-1"><mxGraphModel><root>/,
  );
});

// --- Public, embed and new-diagram pages ----------------------------------

const PICTURE =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" onload="window.pwned=3"><script>window.pwned=4</script><rect width="40" height="20" fill="#ff0000"/><text>Router</text></svg>';

async function shared(t, html, script, diagram) {
  const page = await loadPage(html, await pageScripts(html), {
    url:
      html === "embed.html"
        ? `https://midena.example/embed/${ID}/${TOKEN}`
        : `https://midena.example/public/diagrams/${ID}/${TOKEN}.html`,
    api: async () => [
      200,
      { uuid: ID, name: "Map", diagram_type: "canvas", tags: [], ...diagram },
    ],
  });
  t.after(page.close);
  for (let i = 0; i < 10; i += 1) await page.settle();
  return page;
}

for (const [html, script] of [
  ["public-diagram.html", "pages/public-diagram.js"],
  ["embed.html", "pages/embed.js"],
]) {
  test(`${html} shows a canvas's saved picture without loading maxGraph`, async (t) => {
    const page = await shared(t, html, script, { svg_xml: PICTURE });
    const host = page.document.getElementById("canvas");
    const svg = host.querySelector(".midena-viewport-stage > svg");
    assert.ok(svg);
    assert.ok(host.querySelector(".midena-viewport-tools"));
    // Its own colours stay, and nothing in it runs.
    assert.equal(svg.querySelector("rect").getAttribute("fill"), "#ff0000");
    assert.equal(svg.querySelector("text").textContent, "Router");
    assert.doesNotMatch(svg.outerHTML, /onload|<script/);
    assert.equal(page.window.pwned, undefined);
    assert.equal(page.window.MaxGraph, undefined);
    assert.equal(page.document.querySelector('script[src*="maxgraph"]'), null);

    const empty = await shared(t, html, script, { svg_xml: null });
    assert.equal(
      empty.document.getElementById("canvas").textContent,
      "This canvas has no saved picture yet.",
    );
  });
}

test("the new-diagram dialog makes a canvas from a draw.io file", async (t) => {
  let created = null;
  const page = await appPage(
    t,
    "index.html",
    ["pages/canvas-model.js", "pages/index.js"],
    {
      setup(window) {
        window.DecompressionStream = DecompressionStream;
      },
      api: (method, path, body) => {
        if (path === "/api/v1/diagrams" && method === "POST") {
          created = body;
          return [201, { uuid: ID }];
        }
        if (path === "/api/v1/templates") return [200, { items: [], total: 0 }];
        if (path === "/api/v1/folders") return [200, { items: [], total: 0 }];
        if (path === "/api/v1/diagrams")
          return [200, { items: [], total: 0, limit: 25, offset: 0 }];
        return undefined;
      },
    },
  );
  assert.ok(
    [...page.$("diagramType").options].some(
      (o) => o.value === "canvas" && o.textContent === "Canvas (free layout)",
    ),
  );
  assert.ok(
    [...page.$("typeFilter").options].some((o) => o.value === "canvas"),
  );
  await page.click("newDiagramBtn");
  page.$("diagramName").value = "Imported map";
  const file = `<mxfile><diagram name="A">${PAGE_TWO}</diagram><diagram name="B">${await compress(PAGE_ONE)}</diagram></mxfile>`;
  await page.type("diagramImportCode", file, "change");
  assert.equal(page.$("diagramType").value, "canvas");
  assert.equal(page.$("diagramImportPage").classList.contains("d-none"), false);
  page.$("diagramImportPage").value = "1";
  page
    .$("diagramForm")
    .dispatchEvent(new page.window.Event("submit", { cancelable: true }));
  await page.wait();
  assert.match(
    page.record.confirms[0],
    /^1 image and 1 custom shape were replaced with rectangles\..* Create the canvas anyway\?$/,
  );
  assert.equal(created.diagram_type, "canvas");
  assert.match(created.source_text, /^<mxGraphModel><root><mxCell id="0" \/>/);
  assert.doesNotMatch(created.source_text, /evil\.example/);
  assert.equal(created.bpmn_xml, undefined);
});

test("the canvas palette and toolbar name every button", async (t) => {
  const p = await canvasPage(t);
  await p.wait();
  assert.ok(p.doc.querySelector("#canvasPalette .canvas-palette-item"));
  assert.deepEqual(unnamedButtons(p.doc), []);
});
