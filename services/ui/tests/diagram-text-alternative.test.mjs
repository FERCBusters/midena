// A flowchart's or sequence diagram's text alternative: the inspector's
// Details read and write Mermaid's accTitle and accDescr statements in the
// source (pages/mermaid-source.js), as one undoable edit and as text that
// can never become another statement, and Mermaid 12 gives the drawing a
// <title> and <desc> from them.
import test from "node:test";
import assert from "node:assert/strict";
import {
  mermaidFlowchart,
  mermaidModel,
  mermaidPage,
} from "./support/mermaid-page.mjs";
import { assertLinear } from "./support/linear-time.mjs";
import { details, editorPage } from "./support/editor-page.mjs";

const page = await mermaidPage(["pages/mermaid-source.js"]);
const { window } = page;
const SOURCE = window.MIDENA_MERMAID_SOURCE;
const json = (value) => JSON.parse(JSON.stringify(value));

// The changes made in turn, as the plain source editor makes them (from the
// last offset back, in their order where offsets tie).
function applied(text, changes) {
  let out = text;
  for (const { from, to, insert } of [...changes].sort(
    (a, b) => b.from - a.from,
  ))
    out = out.slice(0, from) + insert + out.slice(to);
  return out;
}

const edit = (text, type, wanted) =>
  applied(text, SOURCE.accessibilityEdit(text, type, wanted).changes);

// What Mermaid reads as the drawing's title and description.
async function mermaidAccessibility(text, type) {
  const mermaid =
    type === "sequence"
      ? SOURCE.sequenceToMermaid(text)
      : SOURCE.flowchartToMermaid(text);
  const { db } = await window.mermaid.mermaidAPI.getDiagramFromText(mermaid);
  // Mermaid keeps entity codes as placeholders until it draws.
  const decode = (value) =>
    String(value).replace(/\uFB02\u00B0\u00B0(\d+)\u00B6\u00DF/g, (_, code) =>
      String.fromCodePoint(Number(code)),
    );
  return {
    title: decode(db.getAccTitle()),
    description: decode(db.getAccDescription()),
  };
}

const FLOWCHART = 'flowchart LR\n    A["Start"] --> B["End"]';
const SEQUENCE = "title Ordering\nAlice->Bob: Order\nBob-->Alice: Done";

test("the statements are read as Mermaid reads them: one line, or a block", () => {
  assert.deepEqual(json(SOURCE.accessibility(FLOWCHART, "flowchart")), {
    title: "",
    description: "",
  });
  const flow =
    "---\ntitle: front\n---\nflowchart TD\n  accTitle:  Orders \n  accDescr {\n    How an order\n\n\n    is filled\n  }\n  A --> B";
  assert.deepEqual(json(SOURCE.accessibility(flow, "flowchart")), {
    title: "Orders",
    description: "How an order\n\nis filled",
  });
  // Sequence words are not case-sensitive; flowchart words are.
  assert.deepEqual(
    json(
      SOURCE.accessibility(
        "ACCTITLE: Shout\naccdescr: quiet\nA->B: x",
        "sequence",
      ),
    ),
    { title: "Shout", description: "quiet" },
  );
  assert.equal(
    SOURCE.accessibility("flowchart LR\nACCTITLE: x", "flowchart").title,
    "",
  );
  // The last of each counts; a block may close on its first line.
  assert.deepEqual(
    json(
      SOURCE.accessibility(
        "flowchart LR\naccTitle: one\naccDescr { inline }\naccTitle: two",
        "flowchart",
      ),
    ),
    { title: "two", description: "inline" },
  );
  assert.deepEqual(json(SOURCE.accessibility("x", "bpmn")), {
    title: "",
    description: "",
  });
});

test("an edit adds after the header, rewrites in place and removes, and Mermaid reads the result", async () => {
  const added = edit(FLOWCHART, "flowchart", {
    title: "Order flow",
    description: "From start to end.",
  });
  assert.equal(
    added,
    'flowchart LR\n    accTitle: Order flow\n    accDescr: From start to end.\n    A["Start"] --> B["End"]',
  );
  assert.deepEqual(await mermaidAccessibility(added, "flowchart"), {
    title: "Order flow",
    description: "From start to end.",
  });
  assert.deepEqual(
    (await mermaidFlowchart(window, added)).nodes,
    (await mermaidFlowchart(window, FLOWCHART)).nodes,
  );
  // A description of several lines becomes a block, where it stood.
  const block = edit(added, "flowchart", {
    title: "Order flow",
    description: "Line one\nLine two",
  });
  assert.equal(
    block,
    'flowchart LR\n    accTitle: Order flow\n    accDescr {\n        Line one\n        Line two\n    }\n    A["Start"] --> B["End"]',
  );
  assert.deepEqual(await mermaidAccessibility(block, "flowchart"), {
    title: "Order flow",
    description: "Line one\nLine two",
  });
  // Unchanged text makes no change; empty text removes its statement.
  assert.deepEqual(
    json(
      SOURCE.accessibilityEdit(block, "flowchart", {
        title: "Order flow",
        description: "Line one\nLine two",
      }),
    ),
    { changes: [] },
  );
  assert.equal(
    edit(block, "flowchart", { title: "", description: "" }),
    FLOWCHART,
  );
  // Removing one statement and adding the other at the same place.
  assert.equal(
    edit(added, "flowchart", { title: "", description: "Only this" }),
    'flowchart LR\n    accDescr: Only this\n    A["Start"] --> B["End"]',
  );
  // Earlier duplicates go; the last is rewritten.
  assert.equal(
    edit("flowchart LR\naccTitle: a\nA-->B\naccTitle: b", "flowchart", {
      title: "c",
      description: "",
    }),
    "flowchart LR\nA-->B\naccTitle: c",
  );
  // A header on the last line, a source without one, front matter.
  assert.equal(
    edit("flowchart LR", "flowchart", { title: "T", description: "" }),
    "flowchart LR\n    accTitle: T",
  );
  assert.equal(
    edit("A --> B", "flowchart", { title: "T", description: "" }),
    "accTitle: T\nA --> B",
  );
  assert.equal(
    edit("---\ntitle: x\n---\nA->B: hi", "sequence", {
      title: "T",
      description: "",
    }),
    "---\ntitle: x\n---\naccTitle: T\nA->B: hi",
  );
});

test("a sequence diagram's text alternative passes through the converter", async () => {
  const next = edit(SEQUENCE, "sequence", {
    title: "Orders; 50% done",
    description: "Alice orders\nBob confirms",
  });
  assert.equal(
    next,
    "accTitle: Orders; 50% done\naccDescr {\n    Alice orders\n    Bob confirms\n}\ntitle Ordering\nAlice->Bob: Order\nBob-->Alice: Done",
  );
  assert.deepEqual(await mermaidAccessibility(next, "sequence"), {
    title: "Orders; 50% done",
    description: "Alice orders\nBob confirms",
  });
  const before = await mermaidModel(window, SOURCE.sequenceToMermaid(SEQUENCE));
  const after = await mermaidModel(window, SOURCE.sequenceToMermaid(next));
  assert.deepEqual(after.actors, before.actors);
  assert.deepEqual(after.messages, before.messages);
  assert.equal(after.title, "Ordering");
  // With a header, the statements follow it.
  assert.equal(
    edit("sequenceDiagram\n  A->>B: x", "sequence", {
      title: "T",
      description: "",
    }),
    "sequenceDiagram\n  accTitle: T\n  A->>B: x",
  );
});

test("hostile text stays text: it adds no statement, directive or markup", async () => {
  const hostile = {
    title:
      'x\nB --> C\nclick A call alert(1) %%{init: {"theme":"dark"}}%% <img src=x onerror=alert(1)>',
    description:
      'a }\nZ --> Y\n%%{init: {"securityLevel":"loose"}}%%\n<script>alert(2)</script>\u0000\u001b',
  };
  const next = edit(FLOWCHART, "flowchart", hostile);
  const written = next.slice(0, next.indexOf("    A["));
  assert.doesNotMatch(written, /[<>]|%%|\u0000|\u001b/);
  // One title line; the description block's only "}" is its own.
  assert.equal(next.split("\n").filter((l) => /accTitle/.test(l)).length, 1);
  assert.equal([...next.matchAll(/\}/g)].length, 1);
  const before = await mermaidFlowchart(window, FLOWCHART);
  const after = await mermaidFlowchart(window, next);
  assert.equal(after.error, undefined);
  assert.deepEqual(after.nodes, before.nodes);
  assert.deepEqual(after.edges, before.edges);
  const read = await mermaidAccessibility(next, "flowchart");
  assert.equal(
    read.title,
    'x B -- C click A call alert(1) %init: "theme":"dark"% img src=x onerror=alert(1)',
  );
  assert.match(
    read.description,
    /^a\nZ -- Y\n%init: "securityLevel":"loose"%\nscriptalert\(2\)\/script$/,
  );
  // The same text in a sequence diagram.
  const sequence = edit(SEQUENCE, "sequence", hostile);
  const model = await mermaidModel(window, SOURCE.sequenceToMermaid(sequence));
  const plain = await mermaidModel(window, SOURCE.sequenceToMermaid(SEQUENCE));
  assert.deepEqual(model.messages, plain.messages);
  assert.deepEqual(model.actors, plain.actors);
  // The text is bounded.
  const long = edit(FLOWCHART, "flowchart", {
    title: "t".repeat(1000),
    description: "d".repeat(10000),
  });
  assert.equal(
    SOURCE.accessibility(long, "flowchart").title.length,
    SOURCE.ACCESSIBLE_TITLE_MAX,
  );
  assert.equal(
    SOURCE.accessibility(long, "flowchart").description.length,
    SOURCE.ACCESSIBLE_DESCRIPTION_MAX,
  );
});

test("reading and editing stay linear at the largest source the API accepts", () => {
  const LARGEST = 3_000_000;
  // An unclosed block and lines that almost match, the costliest shapes.
  const make = (size) =>
    `flowchart LR\naccDescr {\n${"accTitle\t\t\t :x\n".repeat(Math.floor((size - 30) / 15))}`.slice(
      0,
      size,
    );
  assertLinear(
    assert,
    make,
    (text) => SOURCE.accessibility(text, "flowchart"),
    LARGEST,
    "accessibility",
  );
  assertLinear(
    assert,
    (size) => `${"accTitle: ".repeat(Math.floor(size / 10))}`,
    (text) =>
      SOURCE.accessibilityEdit(text, "sequence", {
        title: text.slice(0, 1000),
        description: "",
      }),
    LARGEST,
    "accessibilityEdit",
  );
});

test("Mermaid 12 draws the text alternative as the drawing's title and description", async () => {
  const text = edit(FLOWCHART, "flowchart", {
    title: "Order flow",
    description: "From start\nto end",
  });
  const { svg } = await window.mermaid.render(
    "acc-flow",
    SOURCE.flowchartToMermaid(text),
  );
  const node = window.MIDENA_RENDERED
    ? window.MIDENA_RENDERED.svgNodeFromMarkup(svg)
    : new window.DOMParser().parseFromString(svg, "image/svg+xml")
        .documentElement;
  const title = node.querySelector("title");
  const desc = node.querySelector("desc");
  assert.equal(title.textContent, "Order flow");
  assert.equal(desc.textContent, "From start\nto end");
  assert.equal(node.getAttribute("aria-labelledby"), title.id);
  assert.equal(node.getAttribute("aria-describedby"), desc.id);
});

// --- The inspector ---------------------------------------------------------------

test("the inspector's Details write the text alternative into the source, as one step to undo", async (t) => {
  const p = await editorPage(t, details("flowchart", FLOWCHART));
  const section = p.$("accessibilitySection");
  assert.equal(section.classList.contains("d-none"), false);
  const title = p.$("accTitleInput");
  const description = p.$("accDescrInput");
  assert.equal(title.value, "");
  assert.equal(title.readOnly, false);
  title.value = "Order flow";
  title.dispatchEvent(new p.window.Event("change", { bubbles: true }));
  description.value = "From start\nto end";
  description.dispatchEvent(new p.window.Event("change", { bubbles: true }));
  await p.settle(400);
  assert.equal(
    p.text(),
    'flowchart LR\n    accTitle: Order flow\n    accDescr {\n        From start\n        to end\n    }\n    A["Start"] --> B["End"]',
  );
  // The preview carries them, and the edit is a draft like any other.
  const drawn = p.$("flowchartPreview").querySelector("svg");
  assert.equal(drawn.querySelector("title").textContent, "Order flow");
  assert.equal(drawn.querySelector("desc").textContent, "From start\nto end");
  await p.settle(50);
  assert.equal(p.drafts.at(-1), p.text());
  // Typing in the source shows in the fields; a field being typed in keeps
  // its text.
  await p.replaceAll(p.text().replace("Order flow", "Orders"));
  assert.equal(title.value, "Orders");
  description.focus();
  await p.replaceAll(p.text().replace("to end", "to finish"));
  assert.equal(description.value, "From start\nto end");
  description.blur();
  // Enter in the title writes it; undo takes back that one edit.
  title.value = "Orders <b>now</b>";
  title.dispatchEvent(
    new p.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  assert.equal(title.value, "Orders bnow/b");
  assert.match(p.text(), /accTitle: Orders bnow\/b\n/);
  p.CM.undo(p.view());
  assert.match(p.text(), /accTitle: Orders\n/);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("a sequence diagram has the fields too, and those who may only read cannot change them", async (t) => {
  const p = await editorPage(
    t,
    details("sequence", `accTitle: Ordering\n${SEQUENCE}`, {
      can_write: false,
    }),
  );
  assert.equal(p.$("accessibilitySection").classList.contains("d-none"), false);
  assert.equal(p.$("accTitleInput").value, "Ordering");
  assert.equal(p.$("accTitleInput").readOnly, true);
  assert.equal(p.$("accDescrInput").readOnly, true);
  p.$("accTitleInput").value = "Changed";
  p.$("accTitleInput").dispatchEvent(new p.window.Event("change"));
  assert.match(p.text(), /^accTitle: Ordering\n/);
});
