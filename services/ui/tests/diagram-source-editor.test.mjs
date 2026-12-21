// The diagram page's source editing for flowcharts and sequence diagrams:
// the source beside its preview with a splitter the keyboard moves, the
// CodeMirror editor through which every part of the page reads and writes
// the source, problems marked on the person's own lines while the last good
// drawing stays, marked, statements inserted from a menu, the drawing and
// the source pointing at each other, sequence labels edited in place,
// copying as Markdown, and the plain text area when CodeMirror is missing.
// The page's real markup and scripts run with the vendored CodeMirror and
// Mermaid bundles; only the network is a fixture.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import {
  CODEMIRROR,
  click,
  details,
  drawn,
  editorPage,
} from "./support/editor-page.mjs";
import { codeEvaluationSites } from "../scripts/maxgraph-bundle.mjs";
import {
  CODEMIRROR_PACKAGES,
  CODEMIRROR_VERSION,
} from "../scripts/codemirror-bundle.mjs";
import { dockAction } from "./support/feedback.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const uiRoot = new URL("../", import.meta.url);
const ACCOUNT_ID = "00000000-0000-4000-8000-000000000007";
const SPLIT_KEY = `midena.diagram.sourceSplit.${ACCOUNT_ID}`;

const SEQUENCE = "participant A\nA->B: one\nnote over B: two\nB->A: three";
const FLOWCHART = 'flowchart LR\n  A["Start"] --> B\n  B --> C';

// --- Layout ------------------------------------------------------------------

test("the source sits beside the preview, with a splitter the keyboard and pointer move and the account keeps", async (t) => {
  const p = await editorPage(t, details("flowchart", FLOWCHART), {
    setup: (window) => window.localStorage.setItem(SPLIT_KEY, "62"),
  });
  const pane = p.$("flowchartPane");
  const splitter = p.$("flowchartSplitter");
  assert.equal(pane.classList.contains("source-hidden"), false);
  assert.equal(splitter.getAttribute("role"), "separator");
  assert.equal(splitter.getAttribute("aria-controls"), "flowchartSourcePanel");
  // The width this account chose last time.
  assert.equal(splitter.getAttribute("aria-valuenow"), "62");
  assert.equal(pane.style.getPropertyValue("--source-split"), "62%");
  await p.key(splitter, { key: "ArrowLeft" });
  assert.equal(splitter.getAttribute("aria-valuenow"), "57");
  assert.equal(p.window.localStorage.getItem(SPLIT_KEY), "57");
  await p.key(splitter, { key: "End" });
  assert.equal(splitter.getAttribute("aria-valuenow"), "80");
  await p.key(splitter, { key: "Home" });
  assert.equal(splitter.getAttribute("aria-valuenow"), "20");
  await p.key(splitter, { key: "ArrowLeft" });
  assert.equal(splitter.getAttribute("aria-valuenow"), "20");
  // Both panes follow, sequence too.
  assert.equal(
    p.$("sequencePane").style.getPropertyValue("--source-split"),
    "20%",
  );
  // A drag to the middle of the pane, 1200 pixels wide.
  pane.getBoundingClientRect = () => ({ left: 0, top: 0, width: 1200 });
  const pointer = (type, clientX) =>
    splitter.dispatchEvent(
      new p.window.MouseEvent(type, { bubbles: true, button: 0, clientX }),
    );
  pointer("pointerdown", 240);
  pointer("pointermove", 600);
  assert.ok(pane.classList.contains("source-resizing"));
  pointer("pointerup", 600);
  assert.equal(splitter.getAttribute("aria-valuenow"), "50");
  assert.equal(p.window.localStorage.getItem(SPLIT_KEY), "50");
  assert.equal(pane.classList.contains("source-resizing"), false);
  // Hiding the source leaves the preview alone; showing it brings it back.
  const toggle = p.$("toggleFlowchartSourceBtn");
  assert.match(toggle.textContent, /Hide source/);
  toggle.click();
  assert.ok(pane.classList.contains("source-hidden"));
  assert.match(toggle.textContent, /Show source/);
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  toggle.click();
  assert.equal(pane.classList.contains("source-hidden"), false);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("readers see the preview alone until they ask, as do writers who chose so", async (t) => {
  const reader = await editorPage(
    t,
    details("sequence", SEQUENCE, { can_write: false }),
  );
  assert.ok(reader.$("sequencePane").classList.contains("source-hidden"));
  assert.match(reader.$("toggleSequenceSourceBtn").textContent, /Show source/);
  reader.$("toggleSequenceSourceBtn").click();
  assert.equal(
    reader.$("sequencePane").classList.contains("source-hidden"),
    false,
  );
  const chose = await editorPage(t, details("sequence", SEQUENCE), {
    me: {
      id: ACCOUNT_ID,
      username: "ada",
      role: "admin",
      effective_role: "admin",
      csrf_token: "token",
      preferences: { diagram_source_collapsed_by_default: true },
      permissions: [],
      group_ids: [],
      features: { ai_generation: false },
    },
  });
  assert.ok(chose.$("sequencePane").classList.contains("source-hidden"));
});

// --- The editor ----------------------------------------------------------------

test("the editor is CodeMirror, and the page reads and writes the source through it", async (t) => {
  const p = await editorPage(t, details("flowchart", FLOWCHART));
  const field = p.$("flowchartSource");
  // CodeMirror holds the text; the text area keeps it as the form's value.
  assert.ok(p.doc.querySelector("#flowchartSourceBody .cm-editor"));
  assert.equal(field.hidden, true);
  assert.equal(p.text(), FLOWCHART);
  assert.ok(p.doc.querySelector("#flowchartSourceBody .cm-lineNumbers"));
  // Keywords, directions, arrows and labels are told apart.
  const tokens = (kind) =>
    [...p.doc.querySelectorAll(`#flowchartSourceBody .tok-${kind}`)].map(
      (node) => node.textContent,
    );
  assert.deepEqual(tokens("keyword"), ["flowchart"]);
  assert.deepEqual(tokens("atom"), ["LR"]);
  assert.deepEqual(tokens("operator"), ["-->", "-->"]);
  assert.deepEqual(tokens("string"), ['"Start"']);
  // Hostile text is text: nothing it holds becomes an element.
  await p.replaceAll('flowchart LR\n  A["<img src=x onerror=window.pwned=1>"]');
  assert.equal(p.doc.querySelector("#flowchartSourceBody img"), null);
  assert.equal(p.window.pwned, undefined);
  // Typing keeps a draft and the text area's value follows.
  await p.type(p.text().length, p.text().length, "\n  A --> Z");
  assert.equal(field.value, p.text());
  await p.settle(50);
  assert.equal(p.drafts.at(-1), p.text());
  // An import replaces the text as one step of the editor's history.
  const typed = p.text();
  p.$("importBtn").click();
  assert.equal(p.$("importSource").value, typed);
  p.$("importSource").value = "flowchart TD\n  X --> Y";
  await p.click("applyImportBtn");
  await p.click("confirmReplaceBtn");
  await p.settle();
  assert.equal(p.text(), "flowchart TD\n  X --> Y");
  assert.equal(field.value, p.text());
  p.CM.undo(p.view());
  assert.equal(p.text(), typed);
  p.CM.redo(p.view());
  assert.equal(p.text(), "flowchart TD\n  X --> Y");
  // The notice's Undo puts the earlier text back too.
  await p.click(dockAction(p.doc));
  await p.settle();
  assert.equal(p.text(), typed);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("the editor's keys: check now, find and replace, move and copy lines, comment lines", async (t) => {
  const p = await editorPage(
    t,
    details("sequence", "# greeting\nA->B: one\nB->A: two"),
  );
  const content = p.view().contentDOM;
  const tokens = (kind) =>
    [...p.doc.querySelectorAll(`#sequenceSourceBody .tok-${kind}`)].map(
      (node) => node.textContent,
    );
  assert.deepEqual(tokens("comment"), ["# greeting"]);
  assert.deepEqual(tokens("operator"), ["->", "->"]);
  assert.deepEqual(tokens("string"), ["one", "two"]);
  p.view().dispatch({
    changes: { from: 0, to: "# greeting\n".length, insert: "" },
  });
  // Ctrl+Enter checks now.
  await p.key(content, { key: "Enter", ctrlKey: true });
  await p.settle();
  assert.match(p.status().textContent, /No problems found/);
  // Alt+Down moves the line, Shift+Alt+Down copies it.
  p.view().dispatch({ selection: { anchor: 0 } });
  await p.key(content, { key: "ArrowDown", altKey: true });
  assert.equal(p.text(), "B->A: two\nA->B: one");
  await p.key(content, { key: "ArrowDown", altKey: true, shiftKey: true });
  assert.equal(p.text(), "B->A: two\nA->B: one\nA->B: one");
  // Ctrl+/ comments with "#" in a sequence diagram (a moment later, so
  // that it is a step of the history of its own).
  await p.settle(600);
  await p.key(content, { key: "/", ctrlKey: true });
  assert.match(p.text(), /^B->A: two\nA->B: one\n# A->B: one$/);
  // Ctrl+Z and Ctrl+Shift+Z or Ctrl+Y undo and redo.
  await p.key(content, { key: "z", ctrlKey: true });
  assert.equal(p.text(), "B->A: two\nA->B: one\nA->B: one");
  await p.key(content, {
    key: "Z",
    keyCode: 90,
    ctrlKey: true,
    shiftKey: true,
  });
  assert.match(p.text(), /# A->B: one$/);
  await p.key(content, { key: "z", ctrlKey: true });
  await p.key(content, { key: "y", ctrlKey: true });
  assert.match(p.text(), /# A->B: one$/);
  // Ctrl+F finds, Ctrl+H replaces.
  await p.key(content, { key: "f", ctrlKey: true });
  assert.ok(p.doc.querySelector("#sequenceSourceBody .cm-search"));
  await p.key(content, { key: "h", ctrlKey: true });
  assert.equal(p.doc.activeElement?.getAttribute("name"), "replace");
  // The sheet's list names these keys.
  const listed = p.window.MIDENA_DIAGRAM_SOURCE_SHORTCUTS;
  assert.ok(Object.isFrozen(listed) && listed.every(Object.isFrozen));
  assert.deepEqual(
    Array.from(listed, (entry) => String(entry.keys)),
    [
      "Ctrl/Cmd+Enter",
      "Ctrl/Cmd+F",
      "Ctrl/Cmd+H",
      "Ctrl/Cmd+Z",
      "Ctrl/Cmd+Shift+Z or Ctrl+Y",
      "Alt+Up / Alt+Down",
      "Shift+Alt+Up / Shift+Alt+Down",
      "Ctrl/Cmd+/",
      "Ctrl/Cmd+Space",
    ],
  );
});

test("a flowchart comments with %%, and another's lock makes the editor read only", async (t) => {
  const p = await editorPage(t, details("flowchart", FLOWCHART));
  p.view().dispatch({ selection: { anchor: p.text().indexOf("B -->") } });
  await p.key(p.view().contentDOM, { key: "/", ctrlKey: true });
  assert.match(p.text(), /\n {2}%% B --> C$/);
  const locked = await editorPage(
    t,
    details("sequence", SEQUENCE, { locked: true, locked_by: "bea" }),
  );
  assert.equal(locked.view().state.readOnly, true);
  assert.equal(locked.$("sequenceSource").readOnly, true);
  assert.equal(locked.view().contentDOM.getAttribute("aria-readonly"), "true");
  // Inserting a statement is refused and says why.
  locked.$("sequenceSnippetMenu").querySelector("[data-snippet]").click();
  await locked.settle();
  assert.equal(locked.text(), SEQUENCE);
  assert.ok(locked.toasts().some(([, text]) => /bea is editing/.test(text)));
});

// --- Problems on the person's own lines ----------------------------------------

test("a sequence Mermaid refuses is marked on the person's line while the last drawing stays, marked", async (t) => {
  const p = await editorPage(t, details("sequence", SEQUENCE));
  const preview = p.$("sequencePreview");
  assert.ok(preview.querySelector("svg"));
  assert.equal(p.stale(), false);
  // A participant whose name starts with a keyword, a blank line, then a
  // line Mermaid cannot read: line 4 here, 5 in what Mermaid reads.
  await p.replaceAll("Loop Svc->A: x\n\nA->B: y\nfoo bar; baz\nA->B: z");
  const status = p.status();
  assert.match(
    status.textContent,
    /^.*Line 4: Mermaid cannot read "foo bar; baz"\./,
  );
  assert.doesNotMatch(status.textContent, /#59;|->>|P1/);
  assert.ok(status.classList.contains("text-danger"));
  // The editor marks the line, in the gutter and under the text.
  assert.equal(p.CM.diagnosticCount(p.view().state), 1);
  assert.ok(p.doc.querySelector("#sequenceSourceBody .cm-lintRange-error"));
  assert.ok(p.doc.querySelector("#sequenceSourceBody .cm-lint-marker-error"));
  // The last drawing stays, dimmed and marked.
  assert.ok(preview.querySelector("svg"));
  assert.ok(p.stale());
  assert.ok(p.$("sequencePane").classList.contains("source-preview-stale"));
  // The status's line goes to the line.
  status.querySelector("[data-source-line]").click();
  assert.equal(p.selectedLine(), 4);
  // Mended, the drawing is current again and nothing is said.
  await p.replaceAll("A->B: y\nB->A: z");
  assert.equal(p.stale(), false);
  assert.ok(p.status().classList.contains("d-none"));
  assert.equal(p.CM.diagnosticCount(p.view().state), 0);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("a flowchart's problems name the person's line, with or without a directive, comments and blank lines", async (t) => {
  const p = await editorPage(t, details("flowchart", FLOWCHART));
  for (const [source, line] of [
    // MIDENA adds the directive Mermaid needs.
    ["A-->B\nB-->[", 2],
    // Blank lines at the top are trimmed, and Mermaid drops comments.
    ["\n\n%% a note\nA-->B\n\n  %% another\nB-->[", 7],
    // The source's own directive, after a comment.
    ["%% about\nflowchart TD\n  A[x] --> B(\n", 3],
    ["flowchart LR\nA-->B\nB-->[", 3],
  ]) {
    await p.replaceAll(source);
    assert.match(
      p.status().textContent,
      new RegExp(`Line ${line}: Mermaid cannot read`),
      JSON.stringify(source),
    );
    assert.ok(p.stale(), JSON.stringify(source));
  }
  await p.replaceAll(FLOWCHART);
  assert.equal(p.stale(), false);
});

test("what MIDENA will not save is marked with its fix, and approximations are noted", async (t) => {
  const p = await editorPage(t, details("sequence", SEQUENCE));
  await p.replaceAll("A->B: <<create>> it\n== part two ==");
  const status = p.status();
  assert.match(
    status.textContent,
    /Line 1: Text such as <<create>> reads as markup/,
  );
  // The divider's note is in the editor only.
  assert.doesNotMatch(status.textContent, /divider/);
  assert.equal(p.CM.diagnosticCount(p.view().state), 2);
  const fix = [...status.querySelectorAll("button")].find((button) =>
    /Write «…» instead/.test(button.textContent),
  );
  fix.click();
  await p.settle(400);
  assert.equal(p.text(), "A->B: «create» it\n== part two ==");
  assert.doesNotMatch(p.status().textContent, /markup/);
  // One step back undoes the fix.
  p.CM.undo(p.view());
  assert.equal(p.text(), "A->B: <<create>> it\n== part two ==");
});

// --- Statements, help and Markdown ----------------------------------------------

test("statements from the Insert menu go on a line of their own, the cursor at their gap", async (t) => {
  const p = await editorPage(t, details("sequence", "A->B: hi"));
  const menu = p.$("sequenceSnippetMenu");
  const items = [...menu.querySelectorAll("[data-snippet]")];
  assert.equal(
    items.length,
    p.window.MIDENA_MERMAID_SOURCE.SEQUENCE_SNIPPETS.length,
  );
  assert.match(items[0].textContent, /Participant/);
  p.view().dispatch({ selection: { anchor: 3 } });
  menu.querySelector('[data-snippet="note-over"]').click();
  await p.settle(400);
  assert.equal(p.text(), "A->B: hi\nnote over A,B: ");
  assert.equal(p.view().state.selection.main.head, p.text().length);
  // Indented with the line it follows; the cursor after the keyword.
  await p.replaceAll("loop always\n  A->B: hi\nend");
  p.view().dispatch({ selection: { anchor: 15 } });
  menu.querySelector('[data-snippet="alt"]').click();
  await p.settle(400);
  assert.equal(
    p.text(),
    "loop always\n  A->B: hi\n  alt \n    A->B: \n  else otherwise\n    A->B: \n  end\nend",
  );
  assert.equal(
    p.view().state.selection.main.head,
    "loop always\n  A->B: hi\n  alt ".length,
  );
  // Ctrl+Space opens the menu from the editor, its first item focused.
  await p.key(p.view().contentDOM, { key: " ", ctrlKey: true });
  assert.ok(menu.classList.contains("show"));
  assert.equal(p.doc.activeElement, items[0]);
  // The syntax help is text, shown on request.
  const help = p.$("sequenceHelp");
  assert.ok(help.classList.contains("d-none"));
  p.$("sequenceHelpBtn").click();
  assert.equal(help.classList.contains("d-none"), false);
  assert.equal(p.$("sequenceHelpBtn").getAttribute("aria-expanded"), "true");
  assert.match(help.textContent, /Markup such as <<create>>/);
  assert.equal(help.querySelectorAll("script, img, b").length, 0);
});

test("Copy as Markdown copies the Mermaid text the drawing comes from, fenced", async (t) => {
  const copied = [];
  const p = await editorPage(t, details("sequence", "A->B: hi"), {
    setup(window) {
      Object.defineProperty(window.navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (text) => copied.push(text) },
      });
    },
  });
  await p.click("copySequenceMarkdownBtn");
  assert.deepEqual(copied, ["```mermaid\nsequenceDiagram\nA->>B: hi\n```\n"]);
  assert.ok(p.toasts().some(([level]) => level === "success"));
  // A fence longer than any run of backticks inside.
  await p.replaceAll("A->B: ```code````");
  await p.click("copySequenceMarkdownBtn");
  assert.match(copied.at(-1), /^`{5}mermaid\n[\s\S]*\n`{5}\n$/);
  // Without the clipboard interface, through a selected field.
  Object.defineProperty(p.window.navigator, "clipboard", {
    configurable: true,
    value: undefined,
  });
  const commands = [];
  p.doc.execCommand = (name) => {
    commands.push([name, p.doc.activeElement?.value]);
    return true;
  };
  await p.click("copySequenceMarkdownBtn");
  assert.equal(commands[0][0], "copy");
  assert.match(commands[0][1], /^`{5}mermaid\nsequenceDiagram\n/);
  // The field leaves with the copy.
  assert.equal(p.doc.querySelectorAll("body > textarea").length, 0);
});

// --- The drawing and the source -------------------------------------------------

test("a click on the sequence drawing selects its line, and the cursor's line is marked in the drawing", async (t) => {
  const p = await editorPage(t, details("sequence", SEQUENCE));
  const svg = () => p.$("sequencePreview").querySelector("svg");
  // The overlay over a message's label stands for the message.
  const hits = [...svg().querySelectorAll("[data-midena-rendered-target]")];
  const three = hits.find((hit) =>
    /three/.test(hit.getAttribute("data-midena-rendered-target")),
  );
  click(p.window, three);
  assert.equal(p.selectedLine(), 4);
  // A note, an arrow and a participant's box.
  click(p.window, drawn(svg(), "note").querySelector("rect"));
  assert.equal(p.selectedLine(), 3);
  click(p.window, drawn(svg(), "message", "i0"));
  assert.equal(p.selectedLine(), 2);
  click(p.window, drawn(svg(), "participant", "A").querySelector("rect"));
  assert.equal(p.selectedLine(), 1);
  // A drag that moves the view is no click.
  const preview = p.$("sequencePreview");
  p.view().dispatch({ selection: { anchor: 0 } });
  const pointer = (type, x) =>
    preview.dispatchEvent(
      new p.window.MouseEvent(type, {
        bubbles: true,
        button: 0,
        clientX: x,
        clientY: 10,
      }),
    );
  pointer("pointerdown", 10);
  pointer("pointermove", 60);
  pointer("pointerup", 60);
  click(p.window, drawn(svg(), "message", "i0"));
  assert.equal(p.view().state.selection.main.head, 0);
  assert.equal(p.selectedLine(), 0);
  // The cursor on a line marks what it draws, and nothing else.
  const marked = () =>
    [...svg().querySelectorAll(".source-cursor-target")].map(
      (node) => `${node.getAttribute("data-et") || node.getAttribute("class")}`,
    );
  p.view().dispatch({ selection: { anchor: p.text().indexOf("note") } });
  assert.deepEqual(marked(), ["note"]);
  p.view().dispatch({ selection: { anchor: p.text().indexOf("B->A") } });
  assert.deepEqual(marked().sort(), [
    "message",
    "messageText source-cursor-target",
  ]);
  assert.equal(
    drawn(svg(), "message", "i2").classList.contains("source-cursor-target"),
    true,
  );
  p.view().dispatch({ selection: { anchor: 0 } });
  assert.deepEqual(marked(), ["participant"]);
  // A block's label stands for the line that opens it; its lines mark it.
  await p.replaceAll("A->B: x\nloop always\n  B->A: y\nend");
  click(p.window, svg().querySelector(".loopText"));
  assert.equal(p.selectedLine(), 2);
  p.view().dispatch({ selection: { anchor: p.text().length } });
  assert.deepEqual(marked(), ["control-structure"]);
});

test("a click on a flowchart node or connection selects the line that defines it", async (t) => {
  const source =
    'flowchart LR\n  A["Start"] --> B\n  B -->|go| C\n  %% a note\n  C -.-> A\n  B["Choose"]';
  const p = await editorPage(t, details("flowchart", source));
  const svg = p.$("flowchartPreview").querySelector("svg");
  // A node's group, by the identifier Mermaid writes into its id.
  const ref = (group) =>
    group
      .getAttribute("id")
      .replace(/-\d+$/, "")
      .replace(/^.*flowchart-/, "");
  const node = (id) =>
    [...svg.querySelectorAll("g.node")].find((group) => ref(group) === id);
  // A's shape is on line 2; B's label on line 6; C is only named, first on 3.
  click(p.window, node("A").querySelector("*"));
  assert.equal(p.selectedLine(), 2);
  click(p.window, node("B"));
  assert.equal(p.selectedLine(), 6);
  click(p.window, node("C"));
  assert.equal(p.selectedLine(), 3);
  click(p.window, drawn(svg, "edge", "L_C_A_0"));
  assert.equal(p.selectedLine(), 5);
  // A connection's label stands for its connection.
  click(p.window, svg.querySelector('.edgeLabel [data-id="L_B_C_0"]'));
  assert.equal(p.selectedLine(), 3);
  // The cursor on line 3 marks B, C and the connection between them.
  p.view().dispatch({ selection: { anchor: p.text().indexOf("B -->|") } });
  const marked = [...svg.querySelectorAll(".source-cursor-target")].map(
    (n) => n.getAttribute("data-id") || ref(n),
  );
  // The connection's line and its label.
  assert.deepEqual(marked.sort(), ["B", "C", "L_B_C_0", "L_B_C_0"]);
});

test("a sequence label is edited in place, changing only its own text, and Escape leaves it", async (t) => {
  const p = await editorPage(t, details("sequence", SEQUENCE));
  const svg = () => p.$("sequencePreview").querySelector("svg");
  const label = (text) =>
    [...svg().querySelectorAll("text.messageText, text.noteText")].find(
      (node) => node.textContent === text,
    );
  const dblclick = (target) =>
    target.dispatchEvent(
      new p.window.MouseEvent("dblclick", { bubbles: true, cancelable: true }),
    );
  dblclick(label("one"));
  let input = p.doc.querySelector(".source-label-editor");
  assert.equal(input.value, "one");
  assert.equal(p.doc.activeElement, input);
  // The input sits beside the drawing, never inside it.
  assert.equal(input.closest("svg"), null);
  assert.equal(input.parentElement, p.$("sequencePreview").parentElement);
  input.value = "uno: <<dos>>";
  await p.key(input, { key: "Enter" });
  await p.settle(400);
  assert.equal(
    p.text(),
    "participant A\nA->B: uno: «dos»\nnote over B: two\nB->A: three",
  );
  assert.equal(p.doc.querySelector(".source-label-editor"), null);
  assert.ok(label("uno: «dos»"));
  // One step of the history.
  p.CM.undo(p.view());
  assert.equal(p.text(), SEQUENCE);
  await p.settle(400);
  // A note; Escape leaves the source as it was.
  dblclick(label("two"));
  input = p.doc.querySelector(".source-label-editor");
  input.value = "changed";
  await p.key(input, { key: "Escape" });
  assert.equal(p.doc.querySelector(".source-label-editor"), null);
  assert.equal(p.text(), SEQUENCE);
  // A participant's label: the declaration names it, its name stays.
  dblclick(drawn(svg(), "participant", "B").querySelector("text"));
  input = p.doc.querySelector(".source-label-editor");
  assert.equal(input.value, "B");
  input.value = 'Billing "core"';
  input.dispatchEvent(new p.window.Event("blur"));
  await p.settle(400);
  assert.equal(
    p.text(),
    'participant A\nparticipant "Billing #quot;core#quot;" as B\nA->B: one\nnote over B: two\nB->A: three',
  );
  assert.ok(
    [...svg().querySelectorAll("text")].some(
      (node) => node.textContent === 'Billing "core"',
    ),
  );
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

// --- Without CodeMirror ------------------------------------------------------------

test("without CodeMirror the text area is the editor, with the same checks, keys and menu", async (t) => {
  const p = await editorPage(t, details("sequence", "A->B: hi"), {
    plain: true,
  });
  const field = p.$("sequenceSource");
  assert.equal(p.doc.querySelector(".cm-editor"), null);
  assert.equal(field.hidden, false);
  assert.equal(field.value, "A->B: hi");
  assert.ok(p.$("sequencePane").classList.contains("source-plain-editor"));
  // Typing is checked, and the problem names its line.
  field.value = "A->B: hi\nfoo bar; baz";
  field.dispatchEvent(new p.window.Event("input", { bubbles: true }));
  await p.settle(400);
  assert.match(p.status().textContent, /Line 2: Mermaid cannot read/);
  assert.ok(p.stale());
  assert.equal(p.drafts.at(-1), "A->B: hi\nfoo bar; baz");
  p.status().querySelector("[data-source-line]").click();
  assert.equal(field.selectionStart, "A->B: hi\n".length);
  assert.equal(field.selectionEnd, field.value.length);
  // Ctrl+Enter checks now; Ctrl+Space opens the Insert menu.
  field.value = "A->B: hi";
  field.dispatchEvent(new p.window.Event("input", { bubbles: true }));
  await p.key(field, { key: "Enter", ctrlKey: true });
  await p.settle();
  assert.match(p.status().textContent, /No problems found/);
  assert.equal(p.stale(), false);
  await p.key(field, { key: " ", ctrlKey: true });
  assert.ok(p.$("sequenceSnippetMenu").classList.contains("show"));
  field.setSelectionRange(0, 0);
  p.$("sequenceSnippetMenu").querySelector('[data-snippet="activate"]').click();
  await p.settle(400);
  assert.equal(field.value, "A->B: hi\nactivate ");
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

// --- The bundle and the one way in ----------------------------------------------------

test("the vendored CodeMirror bundle is the reviewed release, turns no text into code and loads on the editor's page only", async () => {
  const bundle = await readFile(CODEMIRROR, "utf8");
  assert.deepEqual(codeEvaluationSites(bundle), []);
  assert.ok(
    bundle.startsWith(
      `/*! CodeMirror ${CODEMIRROR_VERSION} (@codemirror/view) | MIT`,
    ),
  );
  assert.ok(existsSync(new URL("vendor/codemirror/LICENSE", publicRoot)));
  const pkg = JSON.parse(
    await readFile(new URL("package.json", uiRoot), "utf8"),
  );
  const lock = JSON.parse(
    await readFile(new URL("package-lock.json", uiRoot), "utf8"),
  );
  for (const [name, version] of Object.entries(CODEMIRROR_PACKAGES)) {
    assert.equal(lock.packages[`node_modules/${name}`]?.version, version, name);
    assert.equal(lock.packages[`node_modules/${name}`]?.license, "MIT", name);
    if (name.startsWith("@codemirror/") || name === "@lezer/highlight")
      assert.equal(pkg.dependencies[name], version, name);
  }
  const html = await readFile(new URL("diagram.html", publicRoot), "utf8");
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(
    ([, src]) => src,
  );
  // Before the page's own scripts, which find it on window.
  assert.ok(
    scripts.indexOf("/vendor/codemirror/codemirror.min.js") <
      scripts.indexOf("/pages/source-editor.js"),
  );
  for (const page of ["public-diagram.html", "embed.html", "index.html"])
    assert.doesNotMatch(
      await readFile(new URL(page, publicRoot), "utf8"),
      /codemirror|source-editor/i,
      page,
    );
});

// Writes to the source's text areas that pass the editor by: the text would
// change under CodeMirror, which would write its own back.
function handWrittenSource(name, source) {
  const pattern =
    /(?:\$\(\s*["'`]#(?:sequence|flowchart)Source["'`]\s*\)|getElementById\(\s*["'`](?:sequence|flowchart)Source["'`]\s*\))\??\.value\s*=(?!=)/g;
  return [...source.matchAll(pattern)].map((match) => `${name}: ${match[0]}`);
}

test("only the source module writes the source; everything else goes through setSourceText", async () => {
  const found = [];
  for (const dir of ["", "pages/"])
    for (const name of await readdir(new URL(dir, publicRoot))) {
      if (
        !name.endsWith(".js") ||
        `${dir}${name}` === "pages/diagram-source.js"
      )
        continue;
      const text = await readFile(new URL(dir + name, publicRoot), "utf8");
      found.push(...handWrittenSource(dir + name, text));
    }
  assert.deepEqual(found, []);
  // The check finds each way of writing the text area by hand.
  assert.equal(
    handWrittenSource("x", '$("#flowchartSource").value = code;').length,
    1,
  );
  assert.equal(
    handWrittenSource("x", "$('#sequenceSource')?.value = code;").length,
    1,
  );
  assert.equal(
    handWrittenSource("x", 'document.getElementById("sequenceSource").value=x')
      .length,
    1,
  );
  assert.deepEqual(
    handWrittenSource("x", 'if ($("#flowchartSource").value === x) read();'),
    [],
  );
});
