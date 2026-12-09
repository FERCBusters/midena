// The Links tab (pages/diagram-sidebar.js): every element link is listed,
// grouped by its element and named by its label on the drawing, with the
// selected element's group first; links whose element the drawing shown
// lacks (added in an unsaved draft, removed, renamed, or a sequence message
// moved down by one inserted above it) are listed under "Not on the
// drawing", where they can be deleted or moved to the selected element; the
// tab's count is always the number listed; and linking or commenting on an
// element the saved version lacks says that others see it once it is
// saved. The page's real markup and scripts run with the vendored CodeMirror
// and Mermaid; only the network is a fixture, answering as
// services/api/app/api/routes/diagrams.py does.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { ID, click, details, editorPage } from "./support/editor-page.mjs";
import { account } from "./support/app-page.mjs";

const FLOWCHART = 'flowchart LR\n  A["Start"] --> B["Ship"]';
const HOSTILE = '<img src=x onerror="window.pwned=1">';

function link(id, elementId, extra = {}) {
  return {
    id,
    element_id: elementId,
    entity_type: "link",
    entity_ref: `ref-${id}`,
    label: `Link ${id}`,
    url: `https://docs.example/${id}`,
    metadata: {},
    ...extra,
  };
}

// The links as the API keeps them, and its answers to the link routes.
function linkApi(links, { refuse = {} } = {}) {
  let next = 100;
  return (method, path, body) => {
    const refused = refuse[`${method} ${path}`];
    if (refused) return [refused[0], { detail: refused[1] }];
    if (path === `/api/v1/diagrams/${ID}/entity-links`) {
      if (method === "POST") {
        const made = link((next += 1), body.element_id, {
          label: body.label,
          url: body.url,
        });
        links.push(made);
        return [200, made];
      }
      return [200, { items: links }];
    }
    const match = path.match(/^\/api\/v1\/entity-links\/(\d+)$/);
    if (match) {
      const at = links.findIndex((l) => l.id === Number(match[1]));
      if (at < 0) return [404, { detail: "Entity link not found" }];
      if (method === "DELETE") {
        links.splice(at, 1);
        return [200, { ok: true }];
      }
      if (method === "PATCH") {
        links[at] = { ...links[at], element_id: body.element_id };
        return [200, links[at]];
      }
    }
    if (path === `/api/v1/diagrams/${ID}/comments`)
      return [200, method === "POST" ? { id: 9 } : { items: [] }];
    return undefined;
  };
}

async function linksPage(t, type, source, links, options = {}) {
  const p = await editorPage(
    t,
    details(type, source, { entity_links: [...links], ...options.diagram }),
    { ...options, api: linkApi(links, options) },
  );
  return { ...p, links };
}

const svgOf = (p, type = "flowchart") =>
  p.$(`${type}Preview`).querySelector("svg");

// Selects an item on the drawing as a click on it does.
async function select(p, elementId, type = "flowchart") {
  const hit = svgOf(p, type).querySelector(
    `[data-midena-rendered-target="${elementId}"]`,
  );
  assert.ok(hit, `no ${elementId} on the drawing`);
  click(p.window, hit);
  await p.settle();
}

// The ids of the items the drawing offers.
const drawnIds = (p, type = "flowchart") => [
  ...new Set(
    [...svgOf(p, type).querySelectorAll("[data-midena-rendered-target]")].map(
      (n) => n.getAttribute("data-midena-rendered-target"),
    ),
  ),
];

// What the Links tab lists: element link rows, by group heading, and the
// rows of links about the whole diagram.
function listing(p) {
  const pane = p.$("inspectorLinks");
  return {
    badge: Number(p.$("linkCount").textContent),
    elementRows: pane.querySelectorAll("[data-entity-link]").length,
    metadataRows: pane.querySelectorAll(
      '#metadataLinks [aria-label="Delete metadata link"]',
    ).length,
    groups: [...pane.querySelectorAll(".entity-link-group")].map((group) => [
      group.querySelector("h3").textContent,
      [...group.querySelectorAll("[data-entity-link]")].map((row) =>
        Number(row.dataset.entityLink),
      ),
    ]),
  };
}

// The tab's count is the number of links it lists.
function assertCountMatchesList(p) {
  const { badge, elementRows, metadataRows } = listing(p);
  assert.equal(
    badge,
    elementRows + metadataRows,
    `the Links tab counts ${badge} and lists ${elementRows + metadataRows}`,
  );
}

const detached = (p) =>
  p.$("inspectorLinks").querySelector(".entity-link-detached");
const moveButton = (p, id) =>
  p.$("inspectorLinks").querySelector(`[data-move-link="${id}"]`);

test("with nothing selected every link is listed by element, and the count is the number listed", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, [
    link(1, "flowchart:A"),
    link(2, "flowchart:B"),
    link(3, "flowchart:A"),
    link(4, "flowchart:Gone"),
  ]);
  assert.deepEqual(drawnIds(p), ["flowchart:A", "flowchart:B"]);
  assert.equal(
    p.$("selectionInfo").textContent,
    "Select a flowchart item to link it or attach comments.",
  );
  assert.deepEqual(listing(p).groups, [
    ["Start", [1, 3]],
    ["Ship", [2]],
    ["Not on the drawing", [4]],
  ]);
  assert.equal(listing(p).badge, 4);
  assertCountMatchesList(p);
  assert.equal(p.$("entityLinkCardTitle").textContent, "Flowchart item links");
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("the count check notices a tab that lists only the selected element's links", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, [
    link(1, "flowchart:A"),
    link(2, "flowchart:Gone"),
  ]);
  assertCountMatchesList(p);
  // As the tab used to be with nothing selected: the count, and no list.
  p.$("entityLinks").replaceChildren();
  p.$("otherEntityLinks").replaceChildren();
  assert.throws(() => assertCountMatchesList(p), /counts 2 and lists 0/);
});

test("the selected element's links come first and marked, and the others stay listed", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, [
    link(1, "flowchart:A"),
    link(2, "flowchart:B"),
    link(3, "flowchart:Gone"),
  ]);
  await select(p, "flowchart:B");
  assert.equal(
    p.$("selectionInfo").textContent,
    "Selected flowchart item: Ship",
  );
  const { groups } = listing(p);
  assert.deepEqual(groups, [
    ["Ship Selected", [2]],
    ["Start", [1]],
    ["Not on the drawing", [3]],
  ]);
  const first = p.$("entityLinks").querySelector(".entity-link-group");
  assert.ok(first.classList.contains("entity-link-group-selected"));
  // The form adds to the selected element.
  p.$("entityLabel").value = "Spec";
  p.$("entityUrl").value = "https://docs.example/spec";
  p.$("entityLinkForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.settle();
  assert.deepEqual(p.sent("POST", `/api/v1/diagrams/${ID}/entity-links`), [
    {
      element_id: "flowchart:B",
      label: "Spec",
      url: "https://docs.example/spec",
    },
  ]);
  assert.deepEqual(listing(p).groups[0], ["Ship Selected", [2, 101]]);
  assertCountMatchesList(p);
});

test("a link whose element the drawing lacks is listed under Not on the drawing and can be deleted", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, [
    link(1, "flowchart:A"),
    link(4, "flowchart:Gone"),
  ]);
  const group = detached(p);
  assert.ok(group);
  assert.equal(group.querySelector("h3").textContent, "Not on the drawing");
  assert.match(
    group.textContent,
    /Its item may be in an unsaved draft, removed, or renamed\./,
  );
  assert.match(group.textContent, /Attached to flowchart:Gone/);
  group.querySelector('[data-delete-link="4"]').click();
  await p.settle();
  assert.deepEqual(p.sent("DELETE", "/api/v1/entity-links/4"), [undefined]);
  assert.equal(detached(p), null);
  assert.deepEqual(listing(p).groups, [["Start", [1]]]);
  assert.equal(listing(p).badge, 1);
  assertCountMatchesList(p);
});

test("Move to selected element sends the selected element and lists the link under it", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, [
    link(4, "flowchart:Gone"),
  ]);
  // Nothing selected: the button says why it waits.
  const waiting = moveButton(p, 4);
  assert.equal(waiting.disabled, true);
  assert.equal(
    waiting.title,
    "Select a flowchart item on the drawing to move this link to it.",
  );
  waiting.click();
  await p.settle();
  assert.deepEqual(p.sent("PATCH", "/api/v1/entity-links/4"), []);

  await select(p, "flowchart:B");
  const ready = moveButton(p, 4);
  assert.equal(ready.disabled, false);
  assert.equal(ready.title, "Move this link to Ship");
  ready.click();
  await p.settle();
  assert.deepEqual(p.sent("PATCH", "/api/v1/entity-links/4"), [
    { element_id: "flowchart:B" },
  ]);
  assert.equal(detached(p), null);
  assert.deepEqual(listing(p).groups, [["Ship Selected", [4]]]);
  assert.ok(
    p
      .toasts()
      .some(([, text]) => text === "Link moved to the selected element."),
  );
  // The drawing marks the element it now belongs to.
  const hit = svgOf(p).querySelector(
    '[data-midena-rendered-target="flowchart:B"]',
  );
  assert.ok(hit.classList.contains("linked"));
});

test("a move refused by the API says why and leaves the link where it was", async (t) => {
  const p = await linksPage(
    t,
    "flowchart",
    FLOWCHART,
    [link(4, "flowchart:Gone")],
    {
      refuse: {
        "PATCH /api/v1/entity-links/4": [
          423,
          "Diagram is locked by another user",
        ],
        "DELETE /api/v1/entity-links/4": [
          423,
          "Diagram is locked by another user",
        ],
      },
    },
  );
  await select(p, "flowchart:A");
  moveButton(p, 4).click();
  await p.settle();
  detached(p).querySelector('[data-delete-link="4"]').click();
  await p.settle();
  const said = p.toasts().filter(([level]) => level === "danger");
  assert.equal(said.length, 2);
  assert.match(said[0][1], /locked by another user/);
  assert.deepEqual(listing(p).groups, [
    ["Start Selected", []],
    ["Not on the drawing", [4]],
  ]);
  // A selected item with no links says so.
  assert.match(p.$("entityLinks").textContent, /No links for this element\./);
});

test("readers see detached links with Move turned off, saying why", async (t) => {
  const p = await linksPage(
    t,
    "flowchart",
    FLOWCHART,
    [link(4, "flowchart:Gone")],
    {
      diagram: { can_write: false },
      me: account("normal", { permissions: [] }),
    },
  );
  await select(p, "flowchart:A");
  const move = moveButton(p, 4);
  assert.equal(move.disabled, true);
  assert.equal(
    move.title,
    "You can view this diagram but not change its links.",
  );
});

test("a sequence message moved down by one inserted above it is listed as detached and moved back", async (t) => {
  const p = await linksPage(t, "sequence", "A->B: Pay\nB->A: Ship", [
    link(7, "sequence:message:2:Ship"),
  ]);
  assert.ok(drawnIds(p, "sequence").includes("sequence:message:2:Ship"));
  assert.equal(detached(p), null);
  assert.deepEqual(listing(p).groups, [["Ship", [7]]]);

  await p.replaceAll("A->B: Pay\nA->B: Check\nB->A: Ship");
  const ids = drawnIds(p, "sequence");
  assert.ok(ids.includes("sequence:message:3:Ship"), ids.join(", "));
  assert.equal(ids.includes("sequence:message:2:Ship"), false);
  assert.deepEqual(listing(p).groups, [["Not on the drawing", [7]]]);
  assertCountMatchesList(p);

  await select(p, "sequence:message:3:Ship", "sequence");
  moveButton(p, 7).click();
  await p.settle();
  assert.deepEqual(p.sent("PATCH", "/api/v1/entity-links/7"), [
    { element_id: "sequence:message:3:Ship" },
  ]);
  assert.deepEqual(listing(p).groups, [["Ship Selected", [7]]]);
});

test("linking or commenting on a node only in the unsaved draft says others see it once saved", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, []);
  const linkNote = p.$("entityLinkUnsavedNote");
  const commentNote = p.$("commentUnsavedNote");
  await select(p, "flowchart:A");
  assert.equal(linkNote.hidden, true);
  assert.equal(commentNote.hidden, true);

  await p.replaceAll(`${FLOWCHART}\n  B --> C["Draft only"]`);
  await select(p, "flowchart:C");
  assert.equal(linkNote.hidden, false);
  assert.equal(
    linkNote.textContent.trim(),
    "This item isn't in a saved version yet. Others see the link once you save.",
  );
  assert.equal(commentNote.hidden, false);

  p.$("entityLabel").value = "Spec";
  p.$("entityUrl").value = "https://docs.example/spec";
  p.$("entityLinkForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.settle();
  p.$("commentBody").value = "Is this right?";
  p.$("commentForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.settle();
  const said = p.toasts().map(([, text]) => text);
  assert.ok(
    said.includes(
      "This item isn't in a saved version yet. Others see the link once you save.",
    ),
  );
  assert.ok(
    said.includes(
      "This item isn't in a saved version yet. Others see the comment on it once you save.",
    ),
  );
  assert.deepEqual(p.sent("POST", `/api/v1/diagrams/${ID}/comments`), [
    { body: "Is this right?", element_id: "flowchart:C" },
  ]);

  // A saved node says nothing, and adding to it says nothing more.
  const before = p.toasts().length;
  await select(p, "flowchart:B");
  assert.equal(linkNote.hidden, true);
  assert.equal(commentNote.hidden, true);
  p.$("entityLabel").value = "Spec";
  p.$("entityUrl").value = "https://docs.example/spec";
  p.$("entityLinkForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.settle();
  assert.equal(
    p
      .toasts()
      .slice(before)
      .filter(([, text]) => /saved version/.test(text)).length,
    0,
  );
});

test("a sequence item is checked against the saved drawing, and nothing is said without one", async (t) => {
  const source = "A->B: Pay";
  const first = await linksPage(t, "sequence", source, []);
  // The drawing of the saved source, as a save would keep it.
  const markup = new first.window.XMLSerializer().serializeToString(
    first.$("sequencePreview").querySelector("svg"),
  );
  // No saved drawing: whether an item is saved cannot be told.
  await first.replaceAll("A->B: Pay\nB->A: Ship");
  await select(first, "sequence:message:2:Ship", "sequence");
  assert.equal(first.$("entityLinkUnsavedNote").hidden, true);

  // The saved drawing names the saved items.
  const p = await linksPage(t, "sequence", source, [], {
    diagram: { svg_xml: markup },
  });
  await select(p, "sequence:message:1:Pay", "sequence");
  assert.equal(p.$("entityLinkUnsavedNote").hidden, true);
  await p.replaceAll("A->B: Pay\nB->A: Ship");
  await select(p, "sequence:message:2:Ship", "sequence");
  assert.equal(p.$("entityLinkUnsavedNote").hidden, false);
});

test("stored link text, addresses and element ids are shown as text", async (t) => {
  const p = await linksPage(t, "flowchart", FLOWCHART, [
    link(1, "flowchart:A", {
      label: HOSTILE,
      url: "javascript:window.pwned=2",
    }),
    link(2, `x"><img src=x onerror="window.pwned=3">`, {
      label: HOSTILE,
      url: 'https://docs.example/"><img src=x onerror="window.pwned=4">',
    }),
  ]);
  await select(p, "flowchart:A");
  const pane = p.$("inspectorLinks");
  assert.equal(pane.querySelectorAll("img").length, 0);
  assert.equal(p.window.pwned, undefined);
  const rows = [...pane.querySelectorAll("[data-entity-link]")];
  assert.equal(rows.length, 2);
  for (const row of rows) assert.match(row.textContent, /<img src=x/);
  // A script address is shown, never linked.
  assert.equal(rows[0].querySelector("a"), null);
  assert.match(detached(p).textContent, /Attached to x"><img src=x/);
  assert.equal(moveButton(p, 2).title, "Move this link to Start");
});

// A BPMN modeller stand-in: elements by id, named as bpmn-js names them,
// and the events the page listens to, fired by the test.
function bpmnModeller(window, elements) {
  const handlers = {};
  window.__bpmnFire = (name, event) =>
    (handlers[name] || []).forEach((fn) => fn(event));
  window.BpmnJS = class {
    constructor() {
      this.services = {
        eventBus: {
          on: (name, fn) => {
            (handlers[name] ||= []).push(fn);
          },
        },
        canvas: {
          resized() {},
          zoom: () => 1,
          addMarker() {},
          removeMarker() {},
        },
        overlays: { add: () => "o", remove() {} },
        elementRegistry: {
          get: (id) => elements.get(id) || null,
          getAll: () => [...elements.values()],
        },
      };
    }
    get(name) {
      return this.services[name];
    }
    async importXML() {}
  };
}

const BPMN = `<?xml version="1.0" encoding="UTF-8"?>
<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="Defs">
  <bpmn:process id="Process_1">
    <bpmn:task id="Task_1" name="Approve" />
  </bpmn:process>
</bpmn:definitions>`;

test("BPMN elements are named by their names, and one the saved XML lacks gets the note", async (t) => {
  const elements = new Map([
    ["Task_1", { id: "Task_1", businessObject: { name: "Approve" } }],
    ["Task_new", { id: "Task_new", businessObject: { name: " " } }],
  ]);
  const links = [link(1, "Task_1"), link(2, "Gone_1")];
  const p = await editorPage(
    t,
    details("bpmn", BPMN, { bpmn_xml: BPMN, entity_links: [...links] }),
    {
      plain: true,
      mermaid: { initialize() {}, render: async () => ({ svg: "<svg/>" }) },
      api: linkApi(links),
      setup: (window) => bpmnModeller(window, elements),
    },
  );
  assert.equal(p.$("entityLinkCardTitle").textContent, "BPMN element links");
  assert.deepEqual(listing(p).groups, [
    ["Approve", [1]],
    ["Not on the drawing", [2]],
  ]);
  const choose = async (id) => {
    p.window.__bpmnFire("selection.changed", {
      newSelection: id ? [elements.get(id)] : [],
    });
    await p.settle();
  };
  await choose("Task_1");
  assert.equal(
    p.$("selectionInfo").textContent,
    "Selected BPMN element: Approve",
  );
  assert.equal(p.$("entityLinkUnsavedNote").hidden, true);
  await choose("Task_new");
  // An element without a name is named by its id.
  assert.equal(
    p.$("selectionInfo").textContent,
    "Selected BPMN element: Task_new",
  );
  assert.equal(p.$("entityLinkUnsavedNote").hidden, false);
  // An element the modeller drops leaves its links detached.
  elements.delete("Task_1");
  p.window.__bpmnFire("commandStack.changed", {});
  await p.settle();
  assert.deepEqual(listing(p).groups, [
    ["Task_new Selected", []],
    ["Not on the drawing", [1, 2]],
  ]);
  assertCountMatchesList(p);
});

test("saved BPMN that cannot be read says nothing about unsaved elements", async (t) => {
  const elements = new Map([["Task_9", { id: "Task_9" }]]);
  const p = await editorPage(
    t,
    details("bpmn", "<definitions", { bpmn_xml: "<definitions" }),
    {
      plain: true,
      mermaid: { initialize() {}, render: async () => ({ svg: "<svg/>" }) },
      api: linkApi([]),
      setup: (window) => bpmnModeller(window, elements),
    },
  );
  p.window.__bpmnFire("selection.changed", {
    newSelection: [elements.get("Task_9")],
  });
  await p.settle();
  assert.equal(
    p.$("selectionInfo").textContent,
    "Selected BPMN element: Task_9",
  );
  assert.equal(p.$("entityLinkUnsavedNote").hidden, true);
});

// --- Flowchart node ids --------------------------------------------------------

test("a flowchart node keeps its id through every drawing, whatever Mermaid's render id", async (t) => {
  const p = await linksPage(
    t,
    "flowchart",
    'flowchart LR\n  my-flowchart-x["Start"] --> B["Ship"]',
    [link(1, "flowchart:my-flowchart-x")],
  );
  // Mermaid names the groups after the drawing's own render id.
  const group = svgOf(p).querySelector("g.node");
  assert.match(
    group.getAttribute("id"),
    /^midena-flowchart-\d+-\d+-flowchart-/,
  );
  assert.deepEqual(drawnIds(p), ["flowchart:my-flowchart-x", "flowchart:B"]);
  // Drawn again under another render id, the link stays on its node.
  await p.replaceAll(
    'flowchart LR\n  my-flowchart-x["Start"] --> B["Shipped"]',
  );
  assert.deepEqual(drawnIds(p), ["flowchart:my-flowchart-x", "flowchart:B"]);
  assert.deepEqual(listing(p).groups, [["Start", [1]]]);
  const read = p.window.MIDENA_RENDERED.flowchartNodeId;
  for (const [domId, nodeId] of [
    [
      "midena-flowchart-1796775614947-53393-flowchart-my-flowchart-x-0",
      "my-flowchart-x",
    ],
    ["midena-flowchart-export-17-5-flowchart-B-1", "B"],
    ["flowchart-A-0", "A"],
    ["mermaid-12-flowchart-A-3", "A"],
    ["midena-flowchart-1-2-label-A", null],
    ["subGraph0", null],
    ["", null],
    [null, null],
  ])
    assert.equal(read(domId), nodeId, String(domId));
});

// The first-party scripts that read a flowchart node's id from Mermaid's
// group ids by hand, rather than through MIDENA_RENDERED.flowchartNodeId.
const publicRoot = new URL("../public/", import.meta.url);
const HAND_ROLLED_NODE_ID = /["'`]flowchart-["'`]|\/\^?\.\*flowchart-/;

function handRolledNodeIdReaders(files) {
  const found = [];
  for (const [name, source] of files)
    if (
      name !== "rendered-diagram-interactions.js" &&
      HAND_ROLLED_NODE_ID.test(source)
    )
      found.push(name);
  return found;
}

async function firstPartyScripts(dir = publicRoot, prefix = "") {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name === "vendor") continue;
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory())
      files.push(
        ...(await firstPartyScripts(
          new URL(`${entry.name}/`, dir),
          `${path}/`,
        )),
      );
    else if (entry.name.endsWith(".js"))
      files.push([path, await readFile(new URL(entry.name, dir), "utf8")]);
  }
  return files;
}

test("flowchart node ids are read in one place", async () => {
  const files = await firstPartyScripts();
  assert.ok(files.some(([name]) => name === "pages/diagram-source.js"));
  assert.deepEqual(handRolledNodeIdReaders(files), []);
  // The check finds a copy such as the source editor once kept.
  const copy =
    'const at = id.lastIndexOf("flowchart-");\nreturn id.slice(at + 10);';
  assert.deepEqual(
    handRolledNodeIdReaders([
      ["pages/diagram-source.js", copy],
      ["pages/other.js", "id.replace(/^.*flowchart-/, '')"],
    ]),
    ["pages/diagram-source.js", "pages/other.js"],
  );
});
