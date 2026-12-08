// Editing a flowchart on its drawing (pages/diagram-flowchart-edit.js): a
// click selects a node or connection and its line, a double-click, Enter
// or F2 renames it in place, the toolbar beside it adds, connects, changes
// the shape, labels, reverses, deletes and undoes, and "Add node" adds one.
// Every edit is exactly the expected change to the source, one step of the
// source editor's history, kept as the account's draft and drawn again by
// the live preview. Edits are refused where the source writes what they
// would touch in a way the model does not change, and for readers, while
// someone else holds the lock, while a version is shown and while the
// drawing is stale. The page's real markup and scripts run with the
// vendored CodeMirror and Mermaid; only the network is a fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import {
  ID,
  click,
  details,
  drawn,
  editorPage,
} from "./support/editor-page.mjs";

const publicRoot = new URL("../public/", import.meta.url);

const SOURCE = [
  "flowchart LR",
  '  A["Start"] --> B{"Ok?"} --> C[Done]',
  "  B -- no --> A",
  "  %% a note",
  "  style C fill:#9f6",
].join("\n");

function flowchartPage(t, source = SOURCE, extra = {}, options = {}) {
  return editorPage(t, details("flowchart", source, extra), options);
}

const svgOf = (p) => p.$("flowchartPreview").querySelector("svg");

// A node's drawn group, by the identifier Mermaid writes into its id.
function node(p, id) {
  return [...svgOf(p).querySelectorAll("g.node")].find(
    (group) =>
      group
        .getAttribute("id")
        .replace(/-\d+$/, "")
        .replace(/^.*flowchart-/, "") === id,
  );
}

const edge = (p, id) => drawn(svgOf(p), "edge", id);
const edgeLabel = (p, id) =>
  svgOf(p).querySelector(`.edgeLabel [data-id="${id}"]`);
const bar = (p) => p.$("flowchartEditToolbar");
const action = (p, name) =>
  bar(p).querySelector(`[data-flowchart-edit="${name}"]`);
const status = (p) => p.$("flowchartEditStatus").textContent;
const input = (p) => p.doc.querySelector(".source-label-editor");
const selected = (p) =>
  [...svgOf(p).querySelectorAll(".flowchart-edit-selected")].map(
    (n) =>
      n.getAttribute("data-id") ||
      n
        .getAttribute("id")
        .replace(/-\d+$/, "")
        .replace(/^.*flowchart-/, ""),
  );
// The buttons the toolbar shows for the selection.
const shownActions = (p) =>
  [...bar(p).querySelectorAll("[data-flowchart-edit]")]
    .filter((b) => !b.closest(".d-none"))
    .map((b) => b.dataset.flowchartEdit);

function dblclick(p, target) {
  target.dispatchEvent(
    new p.window.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
  );
}

async function press(p, key, init = {}) {
  const target = init.target || p.$("flowchartPreview");
  const event = new p.window.KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    ...init,
  });
  target.dispatchEvent(event);
  await p.settle(400);
  return event;
}

async function commit(p, value) {
  input(p).value = value;
  await press(p, "Enter", { target: input(p) });
}

const lines = (text) => text.split("\n");

test("a click selects a node or connection and its line; Escape clears it; Tab moves through the nodes in source order", async (t) => {
  const p = await flowchartPage(t);
  click(p.window, node(p, "B"));
  await p.settle();
  assert.deepEqual(selected(p), ["B"]);
  assert.equal(p.selectedLine(), 2);
  assert.equal(bar(p).classList.contains("d-none"), false);
  assert.deepEqual(shownActions(p), [
    "rename",
    "add",
    "connect",
    "shape",
    "delete",
    "undo",
  ]);
  assert.equal(status(p), "Selected “Ok?” (B).");
  // The toolbar sits beside the drawing, never inside it, and says what
  // each button does.
  assert.equal(bar(p).closest("svg"), null);
  for (const button of bar(p).querySelectorAll("[data-flowchart-edit]"))
    assert.ok(button.getAttribute("aria-label"), button.outerHTML);
  // A connection, by its line or its label.
  click(p.window, edge(p, "L_B_A_0"));
  await p.settle();
  assert.equal(p.selectedLine(), 3);
  assert.deepEqual(shownActions(p), ["label", "reverse", "delete", "undo"]);
  assert.match(status(p), /connection from “Ok\?” \(B\) to “Start” \(A\)/);
  click(p.window, edgeLabel(p, "L_B_A_0"));
  assert.equal(p.selectedLine(), 3);
  await press(p, "Escape");
  assert.deepEqual(selected(p), []);
  assert.ok(bar(p).classList.contains("d-none"));
  // Tab and Shift+Tab move the selection through the nodes; past the end
  // the browser moves focus on.
  p.$("flowchartPreview").focus();
  assert.equal((await press(p, "Tab")).defaultPrevented, true);
  assert.deepEqual(selected(p), ["A"]);
  assert.equal(p.selectedLine(), 2);
  await press(p, "Tab");
  assert.deepEqual(selected(p), ["B"]);
  await press(p, "Tab", { shiftKey: true });
  assert.deepEqual(selected(p), ["A"]);
  assert.equal(
    (await press(p, "Tab", { shiftKey: true })).defaultPrevented,
    false,
  );
  assert.deepEqual(selected(p), []);
  // A click on empty space clears the selection too.
  click(p.window, node(p, "C"));
  click(p.window, p.$("flowchartPreview"));
  assert.deepEqual(selected(p), []);
  assert.equal(p.text(), SOURCE);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("a node or connection is renamed in place: Enter makes one undoable change, kept as the draft; Escape leaves it", async (t) => {
  const p = await flowchartPage(t);
  dblclick(p, node(p, "B").querySelector("*") || node(p, "B"));
  assert.equal(input(p).value, "Ok?");
  assert.equal(p.doc.activeElement, input(p));
  // A plain input beside the drawing, never inside it.
  assert.equal(input(p).closest("svg"), null);
  assert.equal(input(p).parentElement, p.$("flowchartPreview").parentElement);
  await commit(p, 'Ready "now"?');
  const renamed = lines(SOURCE);
  // A straight double quote, which Mermaid cannot draw in quotes, curly.
  renamed[1] = '  A["Start"] --> B{"Ready “now”?"} --> C[Done]';
  assert.equal(p.text(), renamed.join("\n"));
  assert.equal(input(p), null);
  assert.equal(p.drafts.at(-1), p.text());
  assert.match(svgOf(p).textContent, /Ready “now”\?/);
  // The selection stays on the renamed node, and focus on the drawing.
  assert.deepEqual(selected(p), ["B"]);
  assert.equal(p.doc.activeElement, p.$("flowchartPreview"));
  assert.equal(status(p), "Renamed B to “Ready “now”?”.");
  // One step of the editor's history.
  p.CM.undo(p.view());
  assert.equal(p.text(), SOURCE);
  await p.settle(400);
  // F2 opens it too; Escape leaves the source as it was.
  click(p.window, node(p, "C"));
  await press(p, "F2");
  assert.equal(input(p).value, "Done");
  input(p).value = "changed";
  await press(p, "Escape", { target: input(p) });
  assert.equal(input(p), null);
  assert.equal(p.text(), SOURCE);
  // A connection's label, written within its line.
  dblclick(p, edgeLabel(p, "L_B_A_0"));
  assert.equal(input(p).value, "no");
  await commit(p, "retry");
  assert.equal(lines(p.text())[2], '  B -- "retry" --> A');
  // The rename button and Enter open it for the selection.
  click(p.window, edge(p, "L_A_B_0"));
  await press(p, "Enter");
  assert.equal(input(p).value, "");
  await commit(p, "go");
  assert.equal(
    lines(p.text())[1],
    '  A["Start"] -->|"go"| B{"Ok?"} --> C[Done]',
  );
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("Add connected node writes the new node after the selection's statement and opens its label; Undo takes each step back", async (t) => {
  const p = await flowchartPage(t);
  click(p.window, node(p, "C"));
  action(p, "add").click();
  await p.settle(400);
  const added = lines(SOURCE);
  added.splice(2, 0, '  C --> N1["New step"]');
  assert.equal(p.text(), added.join("\n"));
  assert.equal(status(p), "Added N1, connected from “Done” (C).");
  // The new node is drawn, selected, and its label open to type over.
  assert.ok(node(p, "N1"));
  assert.deepEqual(selected(p), ["N1"]);
  assert.equal(input(p).value, "New step");
  await commit(p, "Ship");
  added[2] = '  C --> N1["Ship"]';
  assert.equal(p.text(), added.join("\n"));
  assert.equal(p.drafts.at(-1), p.text());
  // The toolbar's Undo, one step at a time.
  action(p, "undo").click();
  await p.settle(400);
  assert.equal(lines(p.text())[2], '  C --> N1["New step"]');
  action(p, "undo").click();
  await p.settle(400);
  assert.equal(p.text(), SOURCE);
  // Ctrl+Enter from the drawing: A's last statement is line 3.
  click(p.window, node(p, "A"));
  await press(p, "Enter", { ctrlKey: true });
  assert.equal(lines(p.text())[3], '  A --> N1["New step"]');
  await press(p, "Escape", { target: input(p) });
  // Ctrl+Z on the drawing undoes too.
  await press(p, "z", { ctrlKey: true });
  assert.equal(p.text(), SOURCE);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("Add node adds an unconnected node at the end of the source and opens its label", async (t) => {
  const p = await flowchartPage(t);
  const add = p.$("flowchartAddNodeBtn");
  assert.equal(add.classList.contains("d-none"), false);
  add.click();
  await p.settle(400);
  assert.equal(p.text(), `${SOURCE}\n  N1["New step"]`);
  assert.equal(input(p).value, "New step");
  await commit(p, "Extra");
  assert.equal(p.text(), `${SOURCE}\n  N1["Extra"]`);
  assert.ok(node(p, "N1"));
  assert.equal(status(p), "Renamed N1 to “Extra”.");
});

test("Connect to… joins the selection to the node clicked next, and Escape stops it", async (t) => {
  const p = await flowchartPage(t);
  click(p.window, node(p, "A"));
  action(p, "connect").click();
  assert.ok(bar(p).classList.contains("d-none"));
  assert.match(status(p), /Connect “Start” \(A\) to: click a node/);
  await press(p, "Escape");
  assert.equal(status(p), "Connecting cancelled.");
  assert.equal(p.text(), SOURCE);
  click(p.window, node(p, "A"));
  action(p, "connect").click();
  click(p.window, node(p, "C"));
  await p.settle(400);
  const joined = lines(SOURCE);
  joined.splice(3, 0, "  A --> C");
  assert.equal(p.text(), joined.join("\n"));
  assert.equal(status(p), "Connected “Start” (A) to “Done” (C).");
  // The new connection is selected once drawn.
  assert.deepEqual(selected(p), ["L_A_C_0"]);
});

test("the shape menu offers the common shapes and changes only the brackets", async (t) => {
  const p = await flowchartPage(t);
  click(p.window, node(p, "C"));
  action(p, "shape").click();
  const menu = p.$("flowchartShapeMenu");
  assert.ok(menu.classList.contains("show"));
  const items = [...menu.querySelectorAll("[data-flowchart-shape]")];
  assert.deepEqual(
    items.map((i) => i.textContent),
    [
      "Process",
      "Rounded",
      "Start or end",
      "Decision",
      "Database",
      "Circle",
      "Subroutine",
      "Preparation",
      "Input or output",
      "Document",
    ],
  );
  assert.equal(menu.querySelector(".active").dataset.flowchartShape, "process");
  menu.querySelector('[data-flowchart-shape="decision"]').click();
  await p.settle(400);
  assert.equal(lines(p.text())[1], '  A["Start"] --> B{"Ok?"} --> C{Done}');
  assert.equal(menu.classList.contains("show"), false);
  assert.equal(status(p), "“Done” (C) is now a decision.");
  action(p, "shape").click();
  menu.querySelector('[data-flowchart-shape="document"]').click();
  await p.settle(400);
  assert.equal(
    lines(p.text())[1],
    '  A["Start"] --> B{"Ok?"} --> C@{ shape: doc, label: "Done" }',
  );
  assert.deepEqual(selected(p), ["C"]);
});

test("deleting a node in a chain keeps the links either side; connections reverse and delete", async (t) => {
  const p = await flowchartPage(t);
  click(p.window, node(p, "B"));
  await press(p, "Delete");
  assert.equal(
    p.text(),
    [
      "flowchart LR",
      '  A["Start"]',
      "  C[Done]",
      "  %% a note",
      "  style C fill:#9f6",
    ].join("\n"),
  );
  assert.equal(status(p), "Deleted “Ok?” (B).");
  assert.equal(node(p, "B"), undefined);
  assert.deepEqual(selected(p), []);
  await press(p, "z", { ctrlKey: true });
  assert.equal(p.text(), SOURCE);
  // A connection reversed, then one deleted from the chain.
  click(p.window, edge(p, "L_B_A_0"));
  action(p, "reverse").click();
  await p.settle(400);
  assert.equal(lines(p.text())[2], "  A -- no --> B");
  // Its line and its label.
  assert.deepEqual(selected(p), ["L_A_B_2", "L_A_B_2"]);
  click(p.window, edge(p, "L_A_B_0"));
  action(p, "delete").click();
  await p.settle(400);
  assert.deepEqual(lines(p.text()).slice(1, 4), [
    '  A["Start"]',
    '  B{"Ok?"} --> C[Done]',
    "  A -- no --> B",
  ]);
  assert.match(
    status(p),
    /^Deleted the connection from “Start” \(A\) to “Ok\?” \(B\)\.$/,
  );
  assert.equal(p.drafts.at(-1), p.text());
});

test("what the model does not change is refused with its reason, and everything else still works", async (t) => {
  const source = [
    "flowchart LR",
    "  A e1@--> B",
    "  C & D --> E",
    "  E --> F",
    "  linkStyle 0 stroke:#f00",
  ].join("\n");
  const p = await flowchartPage(t, source);
  click(p.window, node(p, "A"));
  assert.match(
    status(p),
    /A cannot be changed here: line 2 is written in a way/,
  );
  for (const name of ["rename", "add", "connect", "shape", "delete"])
    assert.equal(action(p, name).disabled, true, name);
  assert.equal(action(p, "undo").disabled, false);
  await press(p, "Delete");
  dblclick(p, node(p, "A"));
  assert.equal(input(p), null);
  assert.equal(p.text(), source);
  // A connection written with others.
  click(p.window, edge(p, "L_C_E_0"));
  assert.match(status(p), /written together with others/);
  assert.equal(action(p, "delete").disabled, true);
  // Connections styled by number: adding one would shift them.
  click(p.window, node(p, "C"));
  action(p, "add").click();
  await p.settle(400);
  assert.equal(p.text(), source);
  assert.match(status(p), /linkStyle/);
  assert.ok(p.toasts().some(([, text]) => /linkStyle/.test(text)));
  // A rename is fine.
  dblclick(p, node(p, "E"));
  await commit(p, "End");
  assert.equal(lines(p.text())[2], '  C & D --> E["End"]');
});

test("readers, another's lock, a version shown and a stale drawing leave the source as it is", async (t) => {
  // Readers select and nothing more.
  const reader = await flowchartPage(t, SOURCE, { can_write: false });
  assert.ok(reader.$("flowchartAddNodeBtn").classList.contains("d-none"));
  click(reader.window, node(reader, "B"));
  assert.deepEqual(selected(reader), ["B"]);
  assert.ok(bar(reader).classList.contains("d-none"));
  dblclick(reader, node(reader, "B"));
  assert.equal(input(reader), null);
  await press(reader, "Delete");
  await press(reader, "Enter", { ctrlKey: true });
  assert.equal(reader.text(), SOURCE);
  assert.match(status(reader), /view this diagram but not change it/);
  // Someone else's lock.
  const locked = await flowchartPage(t, SOURCE, {
    locked: true,
    locked_by: "bea",
  });
  assert.equal(locked.$("flowchartAddNodeBtn").disabled, true);
  click(locked.window, node(locked, "B"));
  assert.ok(bar(locked).classList.contains("d-none"));
  await press(locked, "Delete");
  dblclick(locked, node(locked, "B"));
  assert.equal(input(locked), null);
  assert.equal(locked.text(), SOURCE);
  assert.ok(locked.toasts().some(([, text]) => /bea is editing/.test(text)));
  // A version shown in place of the editor.
  const history = [
    {
      id: 9,
      version_number: 2,
      diagram_type: "flowchart",
      created_at: "2026-12-08T09:00:00",
      created_by_username: "ada",
      change_summary: "Now",
    },
    {
      id: 7,
      version_number: 1,
      diagram_type: "flowchart",
      created_at: "2026-12-01T09:00:00",
      created_by_username: "bea",
      change_summary: "Then",
    },
  ];
  const viewer = await flowchartPage(
    t,
    SOURCE,
    { current_version_number: 2 },
    {
      api: (method, path) => {
        if (path === `/api/v1/diagrams/${ID}/versions`)
          return [200, { items: history }];
        if (path === "/api/v1/diagram-versions/7")
          return [
            200,
            {
              ...history[1],
              source_text: "flowchart LR\n  A --> B",
              svg_xml: null,
            },
          ];
        return undefined;
      },
    },
  );
  click(viewer.window, node(viewer, "B"));
  viewer.doc.querySelector('[data-version="7"]').click();
  await viewer.settle();
  assert.equal(viewer.$("versionView").classList.contains("d-none"), false);
  await press(viewer, "Delete");
  assert.equal(viewer.text(), SOURCE);
  assert.equal(
    status(viewer),
    "Go back to the current version to change the diagram.",
  );
  // A drawing Mermaid could not make from the source as it is.
  const stale = await flowchartPage(t);
  await stale.replaceAll(`${SOURCE}\n  X[`);
  assert.ok(stale.stale());
  click(stale.window, node(stale, "B"));
  await press(stale, "Delete");
  assert.equal(stale.text(), `${SOURCE}\n  X[`);
  assert.match(status(stale), /Fix the source first/);
});

test("the shortcut sheet lists the drawing's keys for a flowchart", async (t) => {
  const p = await flowchartPage(t);
  p.$("shortcutsBtn").click();
  const group = p.doc.querySelector(
    '[data-shortcut-group="Flowchart (with the drawing focused)"]',
  );
  assert.ok(group);
  for (const label of [
    /Select the next or previous node/,
    /Rename the selection/,
    /Add a node connected to the selection/,
    /Delete the selection/,
  ])
    assert.match(group.textContent, label);
});

// --- Contracts ---------------------------------------------------------------

async function firstPartyFiles() {
  const found = [];
  for (const dir of ["", "pages/"])
    for (const name of await readdir(new URL(dir, publicRoot))) {
      if (!/\.(?:js|html|css)$/.test(name)) continue;
      found.push([
        `${dir}${name}`,
        await readFile(new URL(dir + name, publicRoot), "utf8"),
      ]);
    }
  for (const name of ["README.md", "SECURITY.md"])
    found.push([
      name,
      await readFile(new URL(`../../../${name}`, publicRoot), "utf8"),
    ]);
  return found;
}

// What the retired visual editor was called.
const RETIRED =
  /flowchartVisual|FlowchartVisual|FLOWCHART_VISUAL|flowchart-visual|data-flowchart-add-node|toggleFlowchartVisualBtn|parseSource\(|unsupportedFeatures/;

test("the retired visual editor leaves nothing behind", async () => {
  for (const [path, text] of await firstPartyFiles())
    assert.doesNotMatch(text, RETIRED, path);
  // The check finds each of its names.
  for (const sample of [
    'id="toggleFlowchartVisualBtn"',
    "window.MIDENA_DIAGRAM_FLOWCHART_VISUAL",
    '<button data-flowchart-add-node="process">',
    ".flowchart-visual-node {",
  ])
    assert.match(sample, RETIRED);
});

// Writes to the flowchart source from the drawing other than an edit's
// own changes, as pages/flowchart-source.js made them.
function handWrittenEdits(text) {
  return [
    ...text.matchAll(
      /\b(?:editSource|setSourceText|change|changes)\(([^)]*)\)/g,
    ),
  ]
    .map((m) => m[0])
    .filter(
      (call) => call !== 'editSource(result.changes, { type: "flowchart" })',
    );
}

test("edits on the drawing reach the source only as the model's changes", async () => {
  const text = await readFile(
    new URL("pages/diagram-flowchart-edit.js", publicRoot),
    "utf8",
  );
  assert.deepEqual(handWrittenEdits(text), []);
  assert.equal(text.match(/editSource\(/g).length, 1);
  // The check finds a label written into the source by hand.
  assert.deepEqual(
    handWrittenEdits("page.editSource([{ from: 0, to: 0, insert: label }]);"),
    ["editSource([{ from: 0, to: 0, insert: label }])"],
  );
  assert.equal(
    handWrittenEdits('page.setSourceText(`A["${label}"]`)').length,
    1,
  );
});
