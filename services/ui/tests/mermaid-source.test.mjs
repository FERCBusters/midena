// The Mermaid text the editor, the public page and the embed page render for
// a stored source comes from one shared script, which reads hostile source in
// linear time and maps what Mermaid reports and draws back to the source.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { loadPage } from "./support/load-page.mjs";
import { assertLinear } from "./support/linear-time.mjs";
import { DEFECTS } from "./support/sequence-cases.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const MAX_TEXT_SOURCE_CHARS = 1_000_000;

// Values from the page's realm, compared as this realm's plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const same = (actual, expected, message) =>
  assert.deepEqual(plain(actual), expected, message);

async function source(t) {
  const page = await loadPage("embed.html", "pages/mermaid-source.js");
  t.after(() => page.close());
  return page.window.MIDENA_MERMAID_SOURCE;
}

// The Mermaid text after the directive MIDENA adds.
function body(convert, text) {
  const converted = convert(text);
  assert.ok(converted.startsWith("sequenceDiagram\n"), converted);
  return converted.slice("sequenceDiagram\n".length);
}

// The pattern the three pages each carried, kept here as the reference for
// ordinary lines.
const OLD_MESSAGE = /^(\s*)(.+?)\s*(--?>|<--?)\s*(.+?)\s*:\s*(.*)$/;

function oldConvert(raw) {
  const breaks = (text) =>
    text.replace(/\\n\\/g, "<br/>").replace(/\\n/g, "<br/>");
  if (!raw.trim()) return raw;
  if (
    /^\s*(sequenceDiagram|title|participant|actor|autonumber|note\s+(?:left|right|over)|loop|alt|else|opt|par|and|critical|break|rect|end)\b/i.test(
      raw,
    )
  )
    return breaks(raw);
  if (["->>", "-->>", "-x", "--x", "-)", "--)"].some((a) => raw.includes(a)))
    return breaks(raw);
  const match = raw.match(OLD_MESSAGE);
  if (!match) return breaks(raw);
  const [, indent, leftRaw, arrow, rightRaw, messageRaw] = match;
  const left = leftRaw.trim();
  const right = rightRaw.trim();
  const mermaidArrow = arrow.includes("--") ? "-->>" : "->>";
  const message = String(messageRaw)
    .replace(/\\n\\/g, "<br/>")
    .replace(/\\n/g, "<br/>")
    .replace(/\\\\/g, "\\");
  return arrow.startsWith("<")
    ? `${indent}${right}${mermaidArrow}${left}: ${message}`
    : `${indent}${left}${mermaidArrow}${right}: ${message}`;
}

const LINES = [
  "User->MIDENA: Open diagram",
  "  User -> MIDENA : Open diagram",
  "User-->MIDENA: reply",
  "MIDENA<-User: from the right",
  "MIDENA<--User: dashed from the right",
  "A->B: first line\\nsecond line",
  "A->B: time 10:30",
  "A-B->C: hyphenated name",
  "A->>B: already Mermaid",
  "participant User",
  "note over A,B: a note",
  "Alice -> Bob:",
];

test("ordinary lines convert as they did", async (t) => {
  const { sequenceToMermaid } = await source(t);
  for (const line of LINES)
    assert.equal(body(sequenceToMermaid, line), oldConvert(line), line);
  // A message without a colon gains empty text, which Mermaid needs.
  assert.equal(body(sequenceToMermaid, "A->B"), "A->>B: ");
  // A declaration without a name is left for Mermaid to report.
  assert.equal(body(sequenceToMermaid, 'participant ""'), 'participant ""');
});

test("sources gain one directive", async (t) => {
  const { sequenceToMermaid, flowchartToMermaid } = await source(t);
  assert.equal(sequenceToMermaid("A->B: hi"), "sequenceDiagram\nA->>B: hi");
  // The source's own directive keeps its line, so lines still match.
  assert.equal(
    sequenceToMermaid("sequenceDiagram\nA->>B: hi"),
    "sequenceDiagram\n\nA->>B: hi",
  );
  assert.match(sequenceToMermaid(""), /^sequenceDiagram\ntitle MIDENA/);
  assert.equal(flowchartToMermaid("A-->B"), "flowchart LR\nA-->B");
  assert.equal(
    flowchartToMermaid("%% note\nflowchart TD\nA-->B"),
    "%% note\nflowchart TD\nA-->B",
  );
  assert.match(flowchartToMermaid(""), /^flowchart LR\n/);
});

test("every converter defect draws what its author meant", async (t) => {
  const { sequenceToMermaid } = await source(t);
  for (const [name, text, expected] of DEFECTS)
    assert.equal(body(sequenceToMermaid, text), expected, name);
});

test("each Mermaid line maps to its source line", async (t) => {
  const { sequenceToMermaidWithMap } = await source(t);
  const text = [
    "# comment", // 1
    "Loop Svc->A: x", // 2
    "note over A", // 3
    "body", // 4
    "end note", // 5
    "A->B: y", // 6
    "destroy B", // 7
    "loop open", // 8
  ].join("\n");
  const map = sequenceToMermaidWithMap(text);
  same(map.text.split("\n"), [
    "sequenceDiagram",
    "",
    "participant P1 as Loop Svc",
    "participant A",
    "P1->>A: x",
    "note over A: body",
    "",
    "",
    "destroy B",
    "A->>B: y",
    "",
    "loop open",
    "end",
  ]);
  same(map.lines, [0, 1, 2, 2, 2, 3, 4, 5, 7, 6, 7, 8, 8]);
  assert.equal(map.lineOf(1), null);
  assert.equal(map.lineOf(3), 2);
  assert.equal(map.lineOf(9), 7);
  // Past the end (Mermaid's line after the last) is the last line.
  assert.equal(map.lineOf(14), 8);
  assert.equal(map.lineOf(0), null);
  assert.equal(map.lineOf("x"), null);
  // Statements in order, with the Mermaid records each makes.
  same(
    map.statements.map((s) => [
      s.sourceLine,
      s.kind,
      s.firstRecord,
      s.recordCount,
    ]),
    [
      [2, "message", 0, 1],
      [3, "note", 1, 1],
      [6, "message", 2, 1],
      [7, "destroy", -1, 0],
      [8, "fragment", 3, 1],
      [8, "fragment", 4, 1],
    ],
  );
  same(map.records, [0, 1, 2, 4, 5]);
  assert.equal(map.statementForRecord(1).sourceLine, 3);
  assert.equal(map.statementForRecord(99), null);
  assert.equal(map.statements[5].opener, 4);
  same(map.participant("P1"), {
    kind: "participant",
    id: "P1",
    name: "Loop Svc",
    sourceLine: 2,
  });
  assert.equal(map.participant("nobody"), null);
  same(
    map.participants.map((p) => p.name),
    ["Loop Svc", "A", "B"],
  );
  same(
    map.notices.map((n) => [n.line, n.severity]),
    [[8, "warning"]],
  );
});

test("records count every Mermaid record a statement makes", async (t) => {
  const { sequenceToMermaidWithMap } = await source(t);
  const map = sequenceToMermaidWithMap(
    [
      "autonumber", // 1 record
      "participant A", // none
      "A->+B: x", // message and activation
      "activate C", // one
      "loop l", // one
      "B-->-A: y", // message and deactivation
      "else e", // end and a new loop
      "A->B: z",
      "end",
      "title t", // none
      "== d ==", // a note
    ].join("\n"),
  );
  same(
    map.statements.map((s) => [s.sourceLine, s.recordCount]),
    [
      [1, 1],
      [2, 0],
      [3, 2],
      [4, 1],
      [5, 1],
      [6, 2],
      [7, 2],
      [8, 1],
      [9, 1],
      [10, 0],
      [11, 1],
    ],
  );
  assert.equal(map.records.length, 12);
});

test("notices say what is approximated, fixed or refused on save", async (t) => {
  const { sequenceToMermaidWithMap } = await source(t);
  const notices = (text) =>
    sequenceToMermaidWithMap(text).notices.map((n) => [n.line, n.severity]);
  same(notices("A->B: <<create>>"), [[1, "error"]]);
  // A later arrow closes what the server reads as a tag.
  same(notices("A->B: x\nB->A: a <b\nA->B: y"), [[2, "error"]]);
  same(notices("A->B: x\nB->A: a <b"), []);
  same(notices("A->B: x <- y"), []);
  same(notices("A->B: x\nA->B: %%{init}%%"), [[2, "error"]]);
  same(notices("link A: x @ https://x"), [[1, "error"]]);
  same(notices("destroy A"), [[1, "warning"]]);
  same(notices("destroysilent A"), [[1, "info"]]);
  same(notices("else"), [[1, "warning"]]);
  same(notices("end note"), [[1, "warning"]]);
  same(notices("note over A\nx"), [[1, "warning"]]);
  same(notices("autonumber one"), [[1, "warning"]]);
  same(notices("== first =="), [[1, "info"]]);
  same(notices("note over A,B,C: x"), [[1, "info"]]);
  same(notices("note left of A,B: x"), [[1, "info"]]);
  same(notices("participant A\ncreate A\nA->B: x"), [[2, "info"]]);
  same(notices("create X\nA->B: x"), [[1, "info"]]);
  same(notices("A->B: x\nA->*B: y"), [[2, "info"]]);
  same(notices("rparticipant R\nparticipant P #red"), [
    [1, "info"],
    [2, "info"],
  ]);
  same(notices("activate A\ndeactivateafter A"), [[2, "info"]]);
  same(notices("box A\nparticipant A\nend\nloop\nbox B\nend\nend"), [
    [5, "info"],
  ]);
  for (const notice of sequenceToMermaidWithMap(
    "space 1\nexpandable+ x\nend\nalt#red y\nend\nA->(1)B: x\nA-#red>B: y",
  ).notices)
    assert.equal(notice.severity, "info");
});

test("Mermaid errors are reported on the user's own line", async (t) => {
  const { sequenceToMermaidWithMap, describeMermaidError } = await source(t);
  const text = "Loop Svc->A: x\n\nA->B: y\nfoo bar; baz\nA->B: z";
  const map = sequenceToMermaidWithMap(text);
  // The shape Mermaid's parser gives: its own line, and its converted text.
  const parse = new Error(
    "Parse error on line 7:\n...A->>B: y\nfoo bar#59; baz\n----^\nExpecting 'SOLID_ARROW', got 'NEWLINE'",
  );
  parse.hash = { text: "\n", token: "NEWLINE", line: 7 };
  const described = describeMermaidError(parse, map, text);
  assert.equal(described.line, 4);
  assert.equal(described.text, "foo bar; baz");
  assert.equal(
    described.message,
    'Line 4: Mermaid cannot read "foo bar; baz".',
  );
  assert.doesNotMatch(described.message, /->>|#59;|P1/);
  const lexical = new Error("Lexical error on line 6. Unrecognized text.");
  assert.equal(describeMermaidError(lexical, map, text).line, 3);
  // Past the end of the text is the last line.
  assert.equal(
    describeMermaidError(new Error("Parse error on line 99:"), map, text).line,
    5,
  );
  // On the directive line MIDENA adds there is no source line.
  assert.equal(
    describeMermaidError(new Error("Parse error on line 1:"), map, text).line,
    null,
  );
  // Mermaid's own checks name an identifier, which maps to its name.
  const inactive = new Error(
    "Trying to inactivate an inactive participant (P1)",
  );
  same(describeMermaidError(inactive, map, text), {
    line: 1,
    text: "",
    message:
      "Mermaid cannot draw this diagram: Loop Svc is deactivated while it is not active.",
  });
  assert.equal(
    describeMermaidError(
      new Error("Trying to inactivate an inactive participant (Q)"),
      map,
      text,
    ).line,
    null,
  );
  for (const error of [new Error("Something else <b>"), "text", null])
    same(describeMermaidError(error, map, text), {
      line: null,
      text: "",
      message:
        "Mermaid cannot draw this diagram. Check the participants, activations and blocks.",
    });
  // A long line is quoted in part.
  const long = `${"x".repeat(500)}`;
  const longMap = sequenceToMermaidWithMap(long);
  const quoted = describeMermaidError(
    new Error("Parse error on line 2:"),
    longMap,
    long,
  ).message;
  assert.ok(quoted.length < 200, quoted);
  assert.match(quoted, /…"\.$/);
});

test("a drawn element maps back to its statement", async (t) => {
  const page = await loadPage("embed.html", "pages/mermaid-source.js");
  t.after(() => page.close());
  const { sequenceToMermaidWithMap, statementForRenderedElement } =
    page.window.MIDENA_MERMAID_SOURCE;
  const map = sequenceToMermaidWithMap(
    "Loop Svc->A: x\nnote over A: n\nloop l\nA->B: y\nend",
  );
  // The tagging Mermaid 12.3.0 draws (sequence-mermaid.test.mjs pins it
  // against the real bundle).
  const svg = new page.window.DOMParser().parseFromString(
    `<svg xmlns="http://www.w3.org/2000/svg">
      <g data-et="participant" data-id="P1"><rect/><text id="top">Loop Svc</text></g>
      <line data-et="life-line" data-id="A"/>
      <g data-et="note" data-id="i1"><text id="note">n</text></g>
      <g data-et="control-structure" data-id="i4"><text id="loop">[l]</text></g>
      <text id="m0" class="messageText">x</text>
      <line data-et="message" data-id="i0"/>
      <text id="m1" class="messageText">y</text>
      <line id="line1" data-et="message" data-id="i3"/>
      <text id="orphan" class="messageText">z</text>
      <g data-et="note" data-id="i9"/>
      <g data-et="note" data-id="0"/>
      <rect id="plain"/>
    </svg>`,
    "image/svg+xml",
  );
  const at = (id) => statementForRenderedElement(svg.getElementById(id), map);
  assert.equal(at("top").sourceLine, 1);
  assert.equal(at("top").name, "Loop Svc");
  assert.equal(
    statementForRenderedElement(svg.querySelector("[data-et=life-line]"), map)
      .name,
    "A",
  );
  same([at("note").kind, at("note").sourceLine], ["note", 2]);
  same([at("loop").kind, at("loop").sourceLine], ["fragment", 3]);
  same([at("m0").kind, at("m0").sourceLine], ["message", 1]);
  assert.equal(at("m1").sourceLine, 4);
  assert.equal(at("line1").sourceLine, 4);
  assert.equal(at("orphan"), null);
  assert.equal(at("plain"), null);
  assert.equal(
    statementForRenderedElement(svg.querySelector("[data-id=i9]"), map),
    null,
  );
  assert.equal(
    statementForRenderedElement(svg.querySelector("[data-id='0']"), map),
    null,
  );
  assert.equal(statementForRenderedElement(null, map), null);
  assert.equal(statementForRenderedElement(svg.documentElement, null), null);
});

test("stereotypes become guillemets", async (t) => {
  const { replaceStereotypes } = await source(t);
  assert.equal(
    replaceStereotypes("A->*B: <<createRequest>>\nB->A: <<ok>> and <<x>>"),
    "A->*B: «createRequest»\nB->A: «ok» and «x»",
  );
  for (const unchanged of ["a << b", "<<>>", "<<a\nb>>", "<<a<b>>", ""])
    assert.equal(replaceStereotypes(unchanged), unchanged);
  assert.equal(replaceStereotypes("<<<a>>"), "<«a»");
  assert.equal(replaceStereotypes(null), "");
});

test("snippets insert valid syntax with a cursor position", async (t) => {
  const { SEQUENCE_SNIPPETS, SNIPPET_CURSOR, expandSnippet } = await source(t);
  assert.ok(Object.isFrozen(SEQUENCE_SNIPPETS));
  const ids = new Set();
  for (const snippet of SEQUENCE_SNIPPETS) {
    assert.ok(Object.isFrozen(snippet), snippet.id);
    same(Object.keys(snippet), ["id", "label", "insert", "description"]);
    for (const field of Object.values(snippet))
      assert.ok(typeof field === "string" && field.trim(), snippet.id);
    assert.ok(!ids.has(snippet.id), snippet.id);
    ids.add(snippet.id);
    assert.equal(snippet.insert.split(SNIPPET_CURSOR).length, 2, snippet.id);
    assert.doesNotMatch(snippet.description, /\n/);
    const { text, cursor } = expandSnippet(snippet);
    assert.equal(text, snippet.insert.replace(SNIPPET_CURSOR, ""));
    assert.equal(cursor, snippet.insert.indexOf(SNIPPET_CURSOR));
  }
  for (const id of [
    "participant",
    "actor",
    "message",
    "async-message",
    "reply",
    "self-message",
    "note-left",
    "note-right",
    "note-over",
    "alt",
    "opt",
    "loop",
    "par",
    "critical",
    "break",
    "activate",
    "deactivate",
    "autonumber",
    "title",
    "divider",
  ])
    assert.ok(ids.has(id), id);
  same(expandSnippet({ insert: "abc" }), {
    text: "abc",
    cursor: 3,
  });
  same(expandSnippet(null), { text: "", cursor: 0 });
});

test("the syntax help is plain text", async (t) => {
  const { SEQUENCE_HELP } = await source(t);
  assert.ok(Object.isFrozen(SEQUENCE_HELP));
  assert.equal(typeof SEQUENCE_HELP.title, "string");
  same(
    SEQUENCE_HELP.sections.map((section) => section.heading),
    ["Drawn as written", "Drawn approximately", "Not drawn"],
  );
  for (const section of SEQUENCE_HELP.sections) {
    assert.ok(Object.isFrozen(section) && Object.isFrozen(section.items));
    for (const item of section.items) assert.equal(typeof item, "string");
  }
});

// The costliest inputs found for each scan, at the largest size the server
// accepts.
function fill(unit, prefix = "", suffix = "", size = MAX_TEXT_SOURCE_CHARS) {
  const room = size - prefix.length - suffix.length;
  return prefix + unit.repeat(Math.floor(room / unit.length)) + suffix;
}

const fillAt = (size, unit, prefix = "", suffix = "") =>
  fill(unit, prefix, suffix, size);

// Each costly input as a recipe for a size: assertLinear runs it at a quarter
// and at the largest accepted size.
const lines = (size, per, line) =>
  Array.from({ length: Math.floor(size / per) }, (_, i) => line(i)).join("\n");
const COSTLY = [
  // Lines that made the old pattern try every split.
  (n) => fillAt(n, "a->"),
  (n) => fillAt(n, "a ", "", "->"),
  // An arrow search at every character.
  (n) => fillAt(n, "-"),
  (n) => fillAt(n, "x-"),
  (n) => fillAt(n, "Ax-"),
  (n) => fillAt(n, "-#"),
  (n) => fillAt(n, "--#a"),
  (n) => fillAt(n, "/|"),
  (n) => fillAt(n, "x", "A"),
  // Look-aheads after an arrow and at a name's end.
  (n) => fillAt(n, "(", "A->"),
  (n) => fillAt(n, "(1)", "A->"),
  (n) => fillAt(n, "(", "", "->B"),
  (n) => fillAt(n, "+", "A->"),
  // Text escaping.
  (n) => fillAt(n, "#", "A->B: "),
  (n) => fillAt(n, "#1", "A->B: "),
  (n) => fillAt(n, "#a1234", "A->B: "),
  (n) => fillAt(n, ";", "A->B: "),
  (n) => fillAt(n, "\\", "A->B: "),
  (n) => fillAt(n, "\\n", "A->B: "),
  (n) => fillAt(n, "style", "A->B: "),
  (n) => fillAt(n, "%", "A->B: "),
  // Markup and stereotypes.
  (n) => fillAt(n, "<"),
  (n) => fillAt(n, "<a"),
  (n) => fillAt(n, "<<a"),
  // Many statements, participants and blocks.
  (n) => fillAt(n, "\n", "A->B: x"),
  (n) => fillAt(n, "\r", "A->B: x"),
  (n) => fillAt(n, "A->B: x\n"),
  (n) => fillAt(n, "Loop A->B: x\n"),
  (n) => lines(n, 20, (i) => `N${i}->M${i}: x`),
  (n) => lines(n, 25, (i) => `2 N${i}->Loop ${i}: x`),
  (n) => fillAt(n, "loop\n"),
  (n) => fillAt(n, "end\n"),
  (n) => fillAt(n, "else\n", "alt\n"),
  (n) => fillAt(n, "else\n", "loop\n"),
  (n) => fillAt(n, "destroy A\n", "A->B: x\n"),
  (n) => fillAt(n, "destroy A\n"),
  (n) => fillAt(n, "activate A\n"),
  (n) => fillAt(n, "deactivate A\n"),
  (n) => fillAt(n, "A->*B: x\n"),
  (n) => fillAt(n, "x\n", "note over A\n"),
  (n) => fillAt(n, "note over A\n"),
  (n) => fillAt(n, "==x==\n", "A->B: x\n"),
  // Runs of "=" and "." inside a divider and a delay.
  (n) => fillAt(n, "=", "A->B: x\n==a", "b=="),
  (n) => fillAt(n, ".", "A->B: x\n...a", "b..."),
  (n) => fillAt(n, "box A\nparticipant B\n"),
  (n) => fillAt(n, "x\n", "accDescr {\n"),
  (n) => fillAt(n, "x: y\n", "---\n", "---"),
  (n) => fillAt(n, "\n---"),
  // Long names and declarations.
  (n) => fillAt(n, "a", "", "->B: x"),
  (n) => fillAt(n, "a-", "", "->B: x"),
  (n) => fillAt(n, "a ", "", "!->B: x"),
  (n) => fillAt(n, "a-", "", "-x->B: x"),
  (n) => fillAt(n, "ab ", "participant ", "!"),
  (n) => fillAt(n, ",", "note over "),
  (n) => fillAt(n, "a as ", "participant "),
  (n) => fillAt(n, " #a", "participant A"),
  (n) => fillAt(n, "@{", "participant A"),
  (n) => fillAt(n, " #a", "alt"),
  (n) => fillAt(n, '"', '"A', "->B: x"),
];

test("the largest source converts in linear time", async (t) => {
  const {
    sequenceToMermaidWithMap,
    describeMermaidError,
    replaceStereotypes,
    sequenceLabelEdit,
    flowchartToMermaidWithMap,
  } = await source(t);
  const work = (costly) => {
    const map = sequenceToMermaidWithMap(costly);
    describeMermaidError(new Error("Parse error on line 3:"), map, costly);
    replaceStereotypes(costly);
    // Editing a label in place, and a flowchart's line map, read it whole.
    sequenceLabelEdit(costly, { kind: "message", sourceLine: 1 }, costly);
    flowchartToMermaidWithMap(costly).lineOf(3);
  };
  for (const make of COSTLY) {
    const label = JSON.stringify(make(40).slice(0, 20));
    assertLinear(assert, make, work, MAX_TEXT_SOURCE_CHARS, label);
  }
});

// The growth check catches the quadratic pattern the converter once used.
test("the linear-time check catches quadratic work", () => {
  const caught = [];
  const strict = { ok: (value, message) => value || caught.push(message) };
  const quadratic = /^(\s*)(.+?)\s*(--?>|<--?)\s*(.+?)\s*:\s*(.*)$/;
  assertLinear(
    strict,
    (n) => "a->".repeat(Math.floor(n / 3)),
    (text) => quadratic.test(text),
    60_000,
    "old pattern",
  );
  assert.equal(caught.length, 1);
});

// A page carrying its own conversion would drift from the shared one, and
// the copies once held a backtracking pattern.
function ownConversions(text) {
  return /function\s+convertWebSequenceLine\b|\(\.\+\?\)\\s\*\(--\?>/.test(
    text,
  );
}

test("only the shared script converts web sequence lines", async () => {
  for (const name of await readdir(new URL("pages/", publicRoot))) {
    if (!name.endsWith(".js") || name === "mermaid-source.js") continue;
    const text = await readFile(new URL(`pages/${name}`, publicRoot), "utf8");
    assert.equal(ownConversions(text), false, name);
  }
  // The check catches the copies the pages once held.
  assert.ok(ownConversions("  function convertWebSequenceLine(line) {"));
  assert.ok(ownConversions(`raw.match(${OLD_MESSAGE.source})`));
});
