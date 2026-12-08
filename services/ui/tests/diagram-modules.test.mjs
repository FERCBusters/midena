// The diagram page is classic scripts: the shared rendering, then one
// module per area of the page (pages/diagram-*.js), each a frozen factory on
// window.MIDENA_DIAGRAM_* that pages/diagram.js makes with the page's
// context. Nothing passes between them through hidden globals. Every view
// (the editor, the public page and the embed page) draws through
// diagram-render.js, and whatever drawing a view places keeps its styles
// inside it.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, readdir } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { appPage } from "./support/app-page.mjs";
import { unscopedDrawingStyles } from "./support/drawing-styles.mjs";
import { loadPage, pageScripts } from "./support/load-page.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const lint = createRequire(import.meta.resolve("eslint"));
const espree = lint("espree");
const eslintScope = lint("eslint-scope");

// What a browser page offers every script: the window's own names (with the
// animation frames jsdom leaves out) and Bootstrap, which the page loads
// first.
const BROWSER = (() => {
  const names = new Set([
    "bootstrap",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ]);
  const { window } = new JSDOM("<!doctype html>");
  for (let o = window; o; o = Object.getPrototypeOf(o))
    for (const name of Object.getOwnPropertyNames(o)) names.add(name);
  for (const name of Object.getOwnPropertyNames(globalThis)) names.add(name);
  window.close();
  return names;
})();

// Names a script uses without declaring them that no browser offers, and
// what it puts on window besides its own namespace (`own`, a regular
// expression of the names it may define there).
function hiddenGlobals(source, own) {
  const ast = espree.parse(source, {
    ecmaVersion: "latest",
    sourceType: "script",
    range: true,
  });
  const scopes = eslintScope.analyze(ast, {
    ecmaVersion: 2022,
    sourceType: "script",
  });
  const undeclared = scopes.globalScope.through
    .map((ref) => ref.identifier.name)
    .filter((name) => !BROWSER.has(name));
  const defined = [...source.matchAll(/\bwindow\.([A-Za-z_$][\w$]*)\s*=(?!=)/g)]
    .map(([, name]) => name)
    .filter((name) => !own.test(name));
  return [...new Set([...undeclared, ...defined])];
}

async function moduleFiles() {
  const files = [];
  for (const name of await readdir(new URL("pages/", publicRoot))) {
    if (!/^diagram-.+\.js$/.test(name)) continue;
    const text = await readFile(new URL(`pages/${name}`, publicRoot), "utf8");
    const global = text.match(
      /window\.(MIDENA_DIAGRAM_[A-Z_]+) = Object\.freeze\(\{ create \}\);/,
    );
    if (global) files.push({ path: `pages/${name}`, text, global: global[1] });
  }
  return files;
}

test("each part of the diagram page is a frozen factory the page makes, loaded before it", async () => {
  const modules = await moduleFiles();
  assert.deepEqual(modules.map((m) => m.path).sort(), [
    "pages/diagram-ai.js",
    "pages/diagram-bpmn.js",
    "pages/diagram-export.js",
    "pages/diagram-flowchart-edit.js",
    "pages/diagram-header.js",
    "pages/diagram-share.js",
    "pages/diagram-sidebar.js",
    "pages/diagram-source.js",
    "pages/diagram-versions.js",
  ]);
  const loaded = await pageScripts("diagram.html");
  const controller = await readFile(
    new URL("pages/diagram.js", publicRoot),
    "utf8",
  );
  assert.equal(loaded.at(-1), "pages/diagram.js");
  for (const { path, global } of modules) {
    assert.ok(loaded.includes(path), path);
    assert.match(
      controller,
      new RegExp(`window\\.${global}\\.create\\(page\\)`),
      global,
    );
  }
  assert.match(controller, /Object\.freeze\(page\);/);
});

// The page's modules build what they show with the page's one element
// builder (makeElement, pages/diagram.js), never one of their own.
const OWN_BUILDER = /document\.createElement\(\s*tag\s*\)/;

test("the diagram page's modules share the page's element builder", async () => {
  for (const { path, text } of await moduleFiles())
    assert.doesNotMatch(text, OWN_BUILDER, path);
  const controller = await readFile(
    new URL("pages/diagram.js", publicRoot),
    "utf8",
  );
  assert.match(controller, /function makeElement\(tag,/);
  // The check finds a module's own copy.
  assert.match(
    "function node(tag) { const e = document.createElement(tag); return e; }",
    OWN_BUILDER,
  );
});

test("the diagram page's scripts use no name a browser does not offer and define none but their own", async () => {
  const scripts = new Set([
    ...(await pageScripts("diagram.html")),
    ...(await pageScripts("public-diagram.html")),
    ...(await pageScripts("embed.html")),
  ]);
  for (const path of scripts) {
    const text = await readFile(new URL(path, publicRoot), "utf8");
    assert.deepEqual(
      hiddenGlobals(text, /^MIDENA_[A-Z_]+$/),
      [],
      `${path} shares a name outside its namespace`,
    );
  }
  // The check finds a module reaching for the page's state by its bare
  // name, and one leaving a value on window for another to find.
  const module = (body) =>
    `(() => { function create(page) { ${body} } window.MIDENA_DIAGRAM_X = Object.freeze({ create }); })();`;
  assert.deepEqual(hiddenGlobals(module("return diagram.name;"), /^MIDENA_/), [
    "diagram",
  ]);
  assert.deepEqual(
    hiddenGlobals(module("window.lastSvg = page.svg;"), /^MIDENA_/),
    ["lastSvg"],
  );
  assert.deepEqual(
    hiddenGlobals(module("return page.diagram.name;"), /^MIDENA_/),
    [],
  );
});

// --- Every view keeps a drawing's styles inside it -----------------------

const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz012345";
const HOSTILE_STYLE =
  "<style>body{display:none} .btn{display:none} :root{--bs-body-bg:red}</style>";
const SAVED =
  '<svg xmlns="http://www.w3.org/2000/svg" id="mermaid-1" viewBox="0 0 10 10">' +
  "<style>#mermaid-1 .node rect{fill:#ff0000}</style>" +
  HOSTILE_STYLE +
  '<g class="node" id="flowchart-A-0"><rect width="4" height="4"/><text>Start</text></g></svg>';

// Mermaid as a stand-in that keeps the configuration it is given and draws
// a picture carrying a scoped sheet of its own and one aimed at the page.
function mermaidStandIn(window, configs) {
  window.mermaid = {
    initialize: (config) => configs.push(config),
    render: async (renderId, source) => ({
      svg:
        `<svg xmlns="http://www.w3.org/2000/svg" id="${renderId}" viewBox="0 0 10 10">` +
        `<style>#${renderId} .node rect{fill:#00ff00}</style>${HOSTILE_STYLE}` +
        `<g class="node"><rect width="4" height="4"/><text>${source.split("\n").length} lines</text></g></svg>`,
    }),
  };
}

function assertStrict(configs) {
  assert.ok(configs.length > 0);
  for (const config of configs) {
    assert.equal(config.securityLevel, "strict");
    assert.equal(config.suppressErrorRendering, true);
  }
}

test("the editor's previews keep a drawing's styles inside it, saved or newly rendered", async (t) => {
  const configs = [];
  const diagram = {
    id: 1,
    uuid: ID,
    name: "Expense approval",
    diagram_type: "flowchart",
    visibility: "internal",
    tags: [],
    current_version_number: 1,
    flowchart_text: 'flowchart LR\n    A["Start"]',
    source_text: 'flowchart LR\n    A["Start"]',
    svg_xml: SAVED,
    entity_links: [],
    metadata_links: [],
    can_write: true,
  };
  const page = await appPage(
    t,
    "diagram.html",
    await pageScripts("diagram.html"),
    {
      query: `?id=${ID}`,
      api: (method, path) => {
        if (path === `/api/v1/diagrams/${ID}` && method === "GET")
          return [200, diagram];
        if (path.endsWith("/draft") && method === "GET")
          return [404, { detail: "Draft not found" }];
        return undefined;
      },
      setup: (window) => mermaidStandIn(window, configs),
    },
  );
  const preview = page.$("flowchartPreview");
  const saved = preview.querySelector("svg");
  assert.match(saved.id, /^midena-svg-/);
  assert.match(
    saved.querySelector("style").textContent,
    /#midena-svg-\S+ \.node rect/,
  );
  assert.deepEqual(unscopedDrawingStyles(page.doc), []);
  // Typing draws the source afresh through Mermaid, configured strictly.
  const source = page.$("flowchartSource");
  source.value = 'flowchart LR\n    A["Start"] --> B["End"]';
  source.dispatchEvent(new page.window.Event("input"));
  await new Promise((resolve) => setTimeout(resolve, 400));
  await page.wait();
  assert.match(preview.textContent, /2 lines/);
  assertStrict(configs);
  assert.deepEqual(unscopedDrawingStyles(page.doc), []);
});

for (const [html, prefix] of [
  ["public-diagram.html", "midena-public"],
  ["embed.html", "midena-embed"],
]) {
  test(`${html} draws through the shared view and keeps a drawing's styles inside it`, async (t) => {
    const configs = [];
    const rendered = [];
    const open = async (diagram) => {
      const page = await loadPage(html, await pageScripts(html), {
        url:
          html === "embed.html"
            ? `https://midena.example/embed/${ID}/${TOKEN}`
            : `https://midena.example/public/diagrams/${ID}/${TOKEN}.html`,
        api: async () => [
          200,
          { uuid: ID, name: "Flow", tags: [], entity_links: [], ...diagram },
        ],
        setup: (window) => {
          mermaidStandIn(window, configs);
          const render = window.mermaid.render;
          window.mermaid.render = (renderId, source) => {
            rendered.push(renderId);
            return render(renderId, source);
          };
        },
      });
      t.after(page.close);
      for (let i = 0; i < 10; i += 1) await page.settle();
      return page;
    };
    // The saved drawing, when there is one.
    const saved = await open({
      diagram_type: "flowchart",
      flowchart_text: "A-->B",
      svg_xml: SAVED,
    });
    assert.ok(saved.document.querySelector("#canvas svg .node"));
    assert.deepEqual(unscopedDrawingStyles(saved.document), []);
    assert.deepEqual(rendered, []);
    // Otherwise Mermaid's rendering of the source, configured strictly.
    const fresh = await open({
      diagram_type: "sequence",
      sequence_text: "A->B: hi",
      svg_xml: null,
    });
    assert.match(fresh.document.getElementById("canvas").textContent, /lines/);
    assert.ok(rendered.every((name) => name.startsWith(`${prefix}-`)));
    assertStrict(configs);
    assert.deepEqual(unscopedDrawingStyles(fresh.document), []);
  });
}

test("a source Mermaid refuses is shown as text on the public pages", async (t) => {
  const page = await loadPage("embed.html", await pageScripts("embed.html"), {
    url: `https://midena.example/embed/${ID}/${TOKEN}`,
    api: async () => [
      200,
      {
        uuid: ID,
        name: "Flow",
        diagram_type: "flowchart",
        flowchart_text: 'A["<img src=x onerror=window.pwned=1>"]',
      },
    ],
    setup: (window) => {
      window.mermaid = {
        initialize() {},
        render: async () => {
          throw new Error("Parse error");
        },
      };
    },
  });
  t.after(page.close);
  for (let i = 0; i < 10; i += 1) await page.settle();
  const canvas = page.document.getElementById("canvas");
  assert.match(canvas.textContent, /Could not render flowchart\./);
  assert.match(canvas.querySelector("pre").textContent, /<img src=x/);
  assert.equal(canvas.querySelectorAll("img").length, 0);
  assert.equal(page.window.pwned, undefined);
});

// --- Each area of the page after the split -------------------------------

function details(type, extra = {}) {
  return {
    id: 1,
    uuid: ID,
    name: "Order handling",
    diagram_type: type,
    visibility: "public",
    tags: ["ops"],
    current_version_number: 2,
    embed_url: `/embed/${ID}/${TOKEN}`,
    public_view_url: `/public/diagrams/${ID}/${TOKEN}.html`,
    entity_links: [
      {
        id: 5,
        element_id: "Task_1",
        url: "https://docs.example/",
        label: "Runbook",
      },
    ],
    metadata_links: [],
    can_write: true,
    can_manage_sharing: true,
    ...extra,
  };
}

async function editor(t, diagram, { setup, answers = () => undefined } = {}) {
  const requests = [];
  const page = await appPage(
    t,
    "diagram.html",
    await pageScripts("diagram.html"),
    {
      query: `?id=${ID}`,
      api: (method, path, body) => {
        requests.push([method, path, body]);
        const answer = answers(method, path, body);
        if (answer) return answer;
        if (path === `/api/v1/diagrams/${ID}` && method === "GET")
          return [200, diagram];
        if (path.endsWith("/draft"))
          return [404, { detail: "Draft not found" }];
        if (path.endsWith("/versions"))
          return [
            200,
            {
              items: [
                {
                  id: 7,
                  version_number: 2,
                  diagram_type: diagram.diagram_type,
                  created_at: "2026-12-08T09:00:00",
                  change_summary: "<b>tidied</b>",
                },
              ],
            },
          ];
        if (path.endsWith("/comments"))
          return [
            200,
            {
              items: [
                {
                  id: 3,
                  body: "check <i>this</i>",
                  username: "bea",
                  element_id: "Task_1",
                  created_at: "2026-12-08T09:00:00",
                },
              ],
            },
          ];
        if (path.endsWith("/shares"))
          return [
            200,
            {
              items: [{ id: 1, username: "bea", role: "viewer" }],
              can_manage: true,
            },
          ];
        return undefined;
      },
      setup,
    },
  );
  return { page, requests };
}

test("a BPMN diagram opens in the modeller with its links, versions, comments and sharing", async (t) => {
  const made = [];
  const overlays = [];
  const { page } = await editor(
    t,
    details("bpmn", { bpmn_xml: "<definitions/>" }),
    {
      setup(window) {
        window.BpmnJS = class {
          constructor(options) {
            made.push(options);
            this.services = {
              eventBus: { on() {} },
              canvas: {
                resized() {},
                zoom: () => 1,
                addMarker() {},
                removeMarker() {},
              },
              overlays: {
                add: (id, overlay) => {
                  overlays.push([id, overlay.html]);
                  return `overlay-${overlays.length}`;
                },
                remove() {},
              },
              elementRegistry: {
                get: (id) => (id === "Task_1" ? { id } : null),
                getAll: () => [],
              },
            };
          }
          get(name) {
            return this.services[name];
          }
          async importXML() {}
        };
      },
    },
  );
  assert.equal(made.length, 1);
  assert.equal(page.$("diagramTitle").textContent, "Order handling");
  assert.match(page.$("diagramTagsDisplay").textContent, /ops/);
  // The link's label under its element, and the comment's count beside it.
  const link = overlays.find(([, html]) => html.tagName === "A")[1];
  assert.equal(link.textContent, "Runbook");
  assert.equal(link.getAttribute("href"), "https://docs.example/");
  assert.ok(overlays.some(([, html]) => /1 comment/.test(html.textContent)));
  // Stored text stays text in the sidebar.
  assert.match(page.$("versions").textContent, /<b>tidied<\/b>/);
  assert.equal(page.$("versions").querySelectorAll("b").length, 0);
  assert.match(page.$("comments").textContent, /check <i>this<\/i>/);
  assert.match(page.$("shares").textContent, /bea/);
  assert.equal(page.errors.length, 0, page.errors.map(String).join("\n"));
});

test("a sequence diagram renders in its preview, and its panels and checks answer", async (t) => {
  const configs = [];
  const { page } = await editor(
    t,
    details("sequence", {
      sequence_text: "A->B: hi",
      source_text: "A->B: hi",
      svg_xml: null,
    }),
    {
      setup(window) {
        window.mermaid = {
          initialize: (config) => configs.push(config),
          render: async (renderId) => ({
            svg: `<svg xmlns="http://www.w3.org/2000/svg" id="${renderId}"><g><text class="messageText">hi</text></g></svg>`,
          }),
        };
      },
    },
  );
  assert.ok(page.$("sequencePreview").querySelector("svg .messageText"));
  assertStrict(configs);
  const toggle = page.$("toggleSequenceSourceBtn");
  const before = toggle.textContent;
  toggle.click();
  assert.notEqual(toggle.textContent, before);
  assert.equal(toggle.querySelectorAll("i.bi").length, 1);
  page.$("toggleEditorBtn").click();
  assert.match(page.$("toggleEditorBtn").textContent, /Expand editor/);
  page.$("validateSequenceBtn").click();
  await page.wait();
  assert.match(page.$("sequenceValidation").textContent, /No problems found/);
  assert.equal(page.errors.length, 0, page.errors.map(String).join("\n"));
});

test("the AI chat shows the prompt and the answer as text and puts the code in the editor", async (t) => {
  const code = "flowchart LR\n  A[<img src=x onerror=window.pwned=1>] --> B";
  const { page, requests } = await editor(
    t,
    details("flowchart", {
      flowchart_text: "flowchart LR\n  A --> B",
      source_text: "flowchart LR\n  A --> B",
      svg_xml: null,
    }),
    {
      setup(window) {
        window.mermaid = {
          initialize() {},
          render: async (renderId) => ({
            svg: `<svg xmlns="http://www.w3.org/2000/svg" id="${renderId}"><g class="node"><text>n</text></g></svg>`,
          }),
        };
      },
      answers: (method, path) => {
        if (path === "/api/v1/diagram-ai/status")
          return [200, { enabled: true, allowed: true }];
        if (path === `/api/v1/diagrams/${ID}/ai/generate`)
          return [200, { code }];
        return undefined;
      },
    },
  );
  page.$("askAiFlowchartBtn").click();
  await page.wait();
  page.$("aiPrompt").value = "Add <b>an</b> approval step";
  page.$("sendAiPromptBtn").click();
  await page.wait();
  const log = page.$("aiChatMessages");
  assert.match(log.textContent, /Add <b>an<\/b> approval step/);
  assert.equal(log.querySelector("pre code").textContent, code);
  assert.equal(log.querySelectorAll("b, img").length, 0);
  assert.equal(page.window.pwned, undefined);
  // The send button reads as it did before the request.
  assert.doesNotMatch(page.$("sendAiPromptBtn").textContent, /Asking/);
  assert.equal(page.$("flowchartSource").value, code);
  const sent = requests.find(([, path]) => path.endsWith("/ai/generate"));
  assert.equal(sent[2].diagram_type, "flowchart");
});
