// What the shared converter writes, read by the real Mermaid bundle MIDENA
// vendors: every defect's conversion parses to the diagram its author meant,
// Mermaid's errors map to the user's own line, and what Mermaid draws maps
// back to the statement that drew it.
import test from "node:test";
import assert from "node:assert/strict";
import { mermaidModel, mermaidPage } from "./support/mermaid-page.mjs";
import { DEFECTS } from "./support/sequence-cases.mjs";

const page = await mermaidPage();
test.after(() => page.close());
const { window } = page;
const {
  sequenceToMermaidWithMap,
  describeMermaidError,
  statementForRenderedElement,
  SEQUENCE_SNIPPETS,
  expandSnippet,
} = window.MIDENA_MERMAID_SOURCE;

const plain = (value) => JSON.parse(JSON.stringify(value));

async function model(source) {
  const result = await mermaidModel(
    window,
    sequenceToMermaidWithMap(source).text,
  );
  const names = Object.fromEntries(
    Object.entries(result.LINETYPE).map(([name, value]) => [value, name]),
  );
  return {
    ...plain({ ...result, LINETYPE: undefined }),
    messages: plain(result.messages).map((record) =>
      record.replace(/^\d+/, (type) => names[type]),
    ),
  };
}

test("every defect's conversion parses with Mermaid 12.3.0", async () => {
  for (const [name, source] of DEFECTS) {
    const { text } = sequenceToMermaidWithMap(source);
    await assert.doesNotReject(window.mermaid.parse(text), name);
  }
});

test("Mermaid reads each conversion as its author meant", async () => {
  assert.deepEqual(
    (await model('participant "Long Name" as L\nL->B: hi')).actors,
    ["L=Long Name|participant", "B=B|participant"],
  );
  assert.deepEqual((await model("participant Alice as A\nA->B: hi")).actors, [
    "A=Alice|participant",
    "B=B|participant",
  ]);
  assert.deepEqual(
    (await model("A->B: fix #12, #9829; #lt;b#gt; a#nbsp;b")).messages,
    ["SOLID:A>B:fix #12, ♥ &lt;b&gt; a#nbsp;b"],
  );
  const semicolons = await model(
    "title a; b\nA->B: a; b\nnote over A: c; d\nalt e; f\nA->B: x\nend",
  );
  assert.equal(semicolons.title, "a; b");
  assert.deepEqual(semicolons.messages, [
    "SOLID:A>B:a; b",
    "NOTE:A>A:c; d",
    "ALT_START:>:e; f",
    "SOLID:A>B:x",
    "ALT_END:>:",
  ]);
  assert.deepEqual((await model("A->B: style:#red; ok")).messages, [
    "SOLID:A>B:style:#red; ok",
  ]);
  assert.deepEqual(
    (await model("A->B: cache--xyz\nA->B: f(a-)\nA->B: map a->b")).messages,
    ["SOLID:A>B:cache--xyz", "SOLID:A>B:f(a-)", "SOLID:A>B:map a->b"],
  );
  assert.deepEqual(
    (
      await model(
        "A<->B: a\nA<-->B: b\nA<<--B: c\nA<<-B: d\nBx-A: e\nBx--A: f\nA-)B: g\nB<--A: h",
      )
    ).messages,
    [
      "BIDIRECTIONAL_SOLID:A>B:a",
      "BIDIRECTIONAL_DOTTED:A>B:b",
      "DOTTED_POINT:B>A:c",
      "SOLID_POINT:B>A:d",
      "SOLID_CROSS:A>B:e",
      "DOTTED_CROSS:A>B:f",
      "SOLID_POINT:A>B:g",
      "DOTTED:A>B:h",
    ],
  );
  const keywords = await model(
    "Title Svc->A: x\nLoop Service->DB: q\nNote Svc->A: n\nA->End: e",
  );
  assert.deepEqual(keywords.actors, [
    "P1=Title Svc|participant",
    "A=A|participant",
    "P2=Loop Service|participant",
    "DB=DB|participant",
    "P3=Note Svc|participant",
    "P4=End|participant",
  ]);
  assert.equal(keywords.title, "");
  const destroyed = await model("A->B: x\nB->C: y\ndestroy C\nB->A: z");
  assert.deepEqual(destroyed.destroyed, ["C"]);
  const created = await model("participant A\nparticipant B\nA->*+B: new");
  assert.deepEqual(created.created, ["B"]);
  assert.deepEqual(created.messages, ["SOLID:A>B:new", "ACTIVE_START:B>:"]);
  assert.deepEqual(
    (await model("A->B: x\nnote over A\nfirst; line\nsecond\nend note"))
      .messages[1],
    "NOTE:A>A:first; line<br/>second",
  );
  assert.deepEqual(
    (await model("A->B: x\nB->C: y\n== Phase 2 ==")).messages[2],
    "NOTE:A>C:Phase 2",
  );
  assert.deepEqual(
    (
      await model(
        "participantgroup #lightgreen **Group 1**\nparticipant A\nend\nbox #90ee90 Team\nparticipant C\nend",
      )
    ).boxes,
    ["Group 1|lightgreen|A", "Team|rgb(144, 238, 144)|C"],
  );
  assert.deepEqual(
    (await model("participant:actor U\ndatabase D\nqueue Q")).actors,
    ["U=U|actor", "D=D|database", "Q=Q|queue"],
  );
  const native = await model(
    'sequenceDiagram\nparticipant DB@{ "type": "database" } as Orders\nactor U as User\nU->>DB: q\nC(5)x--U: late',
  );
  assert.deepEqual(native.actors, [
    "DB=Orders|database",
    "U=User|actor",
    "C=C|participant",
  ]);
  assert.deepEqual(native.messages, ["SOLID:U>DB:q", "DOTTED_CROSS:U>C:late"]);
  assert.deepEqual(
    (await model("par p\nA->B: x\nelse q\nA->C: y\nend")).messages,
    [
      "PAR_START:>:p",
      "SOLID:A>B:x",
      "PAR_AND:>:q",
      "SOLID:A>C:y",
      "PAR_END:>:",
    ],
  );
});

test("each snippet parses", async () => {
  const fills = { autonumber: "" };
  for (const snippet of SEQUENCE_SNIPPETS) {
    const { text, cursor } = expandSnippet(snippet);
    const filled =
      text.slice(0, cursor) + (fills[snippet.id] ?? "X") + text.slice(cursor);
    const source = `A->B: start\n${filled}\nB->A: end`;
    const map = sequenceToMermaidWithMap(source);
    assert.deepEqual(
      map.notices.filter((notice) => notice.severity === "error").length,
      0,
      snippet.id,
    );
    await assert.doesNotReject(window.mermaid.parse(map.text), snippet.id);
  }
});

test("Mermaid's errors name the user's line and text", async () => {
  const cases = [
    ["A->B: x\nfoo bar; baz\nA->B: y", 2],
    ["Loop Svc->A: x\n\nparticipant\nA->B: y", 3],
    ["# c\nnote over A\nx\nend note\nA->B: y\nbad line here", 6],
    ["A->B: x\nnote over A,B,C D: x\nmore words here", 3],
  ];
  for (const [source, line] of cases) {
    const map = sequenceToMermaidWithMap(source);
    const error = await window.mermaid.parse(map.text).then(
      () => assert.fail(source),
      (caught) => caught,
    );
    const described = describeMermaidError(error, map, source);
    assert.equal(described.line, line, source);
    assert.equal(described.text, source.split("\n")[line - 1]);
    assert.ok(described.message.startsWith(`Line ${line}: `));
    // Never the text Mermaid read.
    assert.doesNotMatch(described.message, /->>|#59;|P1/);
  }
});

// Mermaid 12.3.0's tagging, pinned against the bundle: what the editor maps
// a click to, and what a Mermaid upgrade must keep.
test("drawn messages, notes, blocks and participants map to their lines", async () => {
  const source = [
    "title T", // 1
    'participant "Long Name" as L', // 2
    "Loop Svc->L: first", // 3
    "note over L: n", // 4
    "autonumber", // 5
    "loop again", // 6
    "L->+B: call", // 7
    "B-->-L: back", // 8
    "end", // 9
    "alt yes", // 10
    "L->B: y", // 11
    "else no", // 12
    "L->B: n", // 13
    "end", // 14
    "== split ==", // 15
    "L->B: last\\nline", // 16
  ].join("\n");
  const map = sequenceToMermaidWithMap(source);
  const { svg } = await window.mermaid.render("sequence-map", map.text);
  // Parsed as MIDENA parses every drawing.
  const doc = new window.DOMParser().parseFromString(svg, "image/svg+xml");
  assert.equal(doc.getElementsByTagName("parsererror").length, 0);
  const tagged = [...doc.querySelectorAll("[data-et]")];
  assert.deepEqual(
    [...new Set(tagged.map((node) => node.getAttribute("data-et")))].sort(),
    ["control-structure", "life-line", "message", "note", "participant"],
  );
  const lines = (kind) =>
    tagged
      .filter((node) => node.getAttribute("data-et") === kind)
      .map((node) => {
        assert.match(
          node.getAttribute("data-id"),
          kind === "participant" || kind === "life-line" ? /^\S/ : /^i\d+$/,
        );
        return statementForRenderedElement(node, map).sourceLine;
      })
      .sort((a, b) => a - b);
  assert.deepEqual(lines("message"), [3, 7, 8, 11, 13, 16]);
  assert.deepEqual(lines("note"), [4, 15]);
  assert.deepEqual(lines("control-structure"), [6, 10]);
  assert.deepEqual(lines("participant"), [2, 3, 7]);
  assert.deepEqual(lines("life-line"), [2, 3, 7]);
  // A participant names its source name, not Mermaid's identifier.
  const loopSvc = doc.querySelector('[data-et="participant"][data-id="P1"]');
  assert.equal(statementForRenderedElement(loopSvc, map).name, "Loop Svc");
  // A message's text, drawn just before its arrow, maps with it; both
  // lines of a two-line message do.
  const texts = [...doc.querySelectorAll("text.messageText")].map((node) => [
    node.textContent,
    statementForRenderedElement(node, map).sourceLine,
  ]);
  assert.deepEqual(texts, [
    ["first", 3],
    ["call", 7],
    ["back", 8],
    ["y", 11],
    ["n", 13],
    ["last", 16],
    ["line", 16],
  ]);
  // Text inside a note or a block maps through its group.
  const noteText = doc.querySelector('[data-et="note"] text');
  assert.equal(statementForRenderedElement(noteText, map).sourceLine, 4);
  const label = doc.querySelector('[data-et="control-structure"] .loopText');
  assert.ok(
    [6, 10].includes(statementForRenderedElement(label, map).sourceLine),
  );
  // A message records its ends by identifier.
  const first = doc.querySelector('[data-et="message"][data-id="i0"]');
  assert.deepEqual(
    [first.getAttribute("data-from"), first.getAttribute("data-to")],
    ["P1", "L"],
  );
});

test("entity codes draw their characters and keep the drawing XML", async () => {
  const map = sequenceToMermaidWithMap(
    "A->B: fix #12; a#nbsp;b #lt;x#gt; 100%",
  );
  const { svg } = await window.mermaid.render("sequence-entities", map.text);
  const doc = new window.DOMParser().parseFromString(svg, "image/svg+xml");
  assert.equal(doc.getElementsByTagName("parsererror").length, 0);
  assert.equal(
    doc.querySelector("text.messageText").textContent,
    "fix #12; a#nbsp;b <x> 100%",
  );
});

// What Mermaid draws, apart from the text: each participant's identifier and
// kind, and each record's kind and ends.
async function drawnStructure(source) {
  const { actors, messages } = await model(source);
  return {
    actors: actors.map(
      (actor) =>
        `${actor.slice(0, actor.indexOf("="))}|${actor.slice(actor.lastIndexOf("|") + 1)}`,
    ),
    records: messages.map((record) => record.split(":").slice(0, 2).join(":")),
  };
}

// The source with `edit` applied.
const edited = (source, edit) =>
  source.slice(0, edit.from) + edit.insert + source.slice(edit.to);

const HOSTILE_LABELS = [
  "a: b",
  "first\nfoo bar",
  "%%{init: {'theme': 'dark'}}%%",
  "# not a comment",
  "a; b",
  "<script>alert(1)</script>",
  'say "hi"',
  "x->y: z",
  "end",
  "note over B: n",
  '@{ "type": "database" }',
  "\\n",
  "alt x",
  "<<create>>",
];

test("a label edited on the drawing changes its text only, however hostile", async () => {
  const { sequenceLabelEdit } = window.MIDENA_MERMAID_SOURCE;
  const source =
    'participant "Long Name" as L\nL->B: one\nnote over B: two\nB->C: three';
  const map = sequenceToMermaidWithMap(source);
  const targets = {
    message: map.statements.find((s) => s.kind === "message"),
    note: map.statements.find((s) => s.kind === "note"),
    declared: map.participants.find((p) => p.name === "L"),
    undeclared: map.participants.find((p) => p.name === "C"),
  };
  const before = await drawnStructure(source);
  for (const [kind, target] of Object.entries(targets))
    for (const label of HOSTILE_LABELS) {
      const what = `${kind} ${JSON.stringify(label)}`;
      const edit = sequenceLabelEdit(source, target, label);
      assert.equal(edit.error, undefined, what);
      const next = edited(source, edit);
      // Only the label's own line changes (an undeclared participant gains
      // its declaration).
      const changed = next
        .split("\n")
        .filter((line) => !source.split("\n").includes(line));
      assert.equal(changed.length, 1, `${what}: ${next}`);
      assert.deepEqual(await drawnStructure(next), before, what);
      // What the server refuses to save stays out.
      assert.doesNotMatch(next, /%%\{|<[A-Za-z/!]/, what);
      // Mermaid shows the label as typed, with a line break for a new line
      // and for "\n", the syntax's line break.
      const drawnText = await model(next);
      const shown =
        kind === "message" || kind === "note"
          ? drawnText.messages.map((record) =>
              record.split(":").slice(2).join(":"),
            )
          : drawnText.actors.map((actor) =>
              actor.slice(actor.indexOf("=") + 1, actor.lastIndexOf("|")),
            );
      const expected = label
        .replace(/<<create>>/, "«create»")
        .replace(/\n|\\n/g, "<br/>")
        .replace(/</g, "&lt;")
        .replace(/&lt;br\/>/g, "<br/>")
        // A participant's quotes are entity codes, which Mermaid keeps until
        // it draws.
        .replace(/"/g, kind === "message" || kind === "note" ? '"' : "&quot;")
        .trim();
      assert.ok(
        shown.includes(expected),
        `${what}: ${JSON.stringify(shown)} lacks ${JSON.stringify(expected)}`,
      );
    }
  // The comparison catches the same labels written in without escaping.
  const naive = (target, label) => {
    const lines = source.split("\n");
    const at = target.sourceLine - 1;
    lines[at] =
      target.kind === "participant"
        ? `participant "${label}" as L`
        : `${lines[at].slice(0, lines[at].indexOf(":") + 1)} ${label}`;
    return lines.join("\n");
  };
  for (const [target, label] of [
    [targets.message, "first\nfoo bar"],
    [targets.declared, "x->y: z"],
    [targets.note, "n\nB->A: injected"],
  ])
    assert.notDeepEqual(
      await drawnStructure(naive(target, label)).catch(() => "refused"),
      before,
      JSON.stringify(label),
    );
});

test("a label written another way is left to the source, and a structural change is refused", () => {
  const { sequenceLabel, sequenceLabelEdit } = window.MIDENA_MERMAID_SOURCE;
  const source = "note over A\nline one\nend note\nparticipant B #red\nA->B: x";
  const map = sequenceToMermaidWithMap(source);
  const note = map.statements.find((s) => s.kind === "note");
  assert.equal(sequenceLabel(source, note), null);
  assert.match(sequenceLabelEdit(source, note, "y").error, /in the source/);
  const styled = map.participants.find((p) => p.name === "B");
  assert.equal(sequenceLabel(source, styled), null);
  const message = map.statements.find((s) => s.kind === "message");
  assert.equal(sequenceLabel(source, message), "x");
  // A message without text gains it.
  const bare = "A->B";
  const edit = sequenceLabelEdit(
    bare,
    sequenceToMermaidWithMap(bare).statements[0],
    "hello",
  );
  assert.equal(edited(bare, edit), "A->B: hello");
  // Nothing outside the source is edited.
  assert.match(
    sequenceLabelEdit(source, { kind: "message", sourceLine: 99 }, "x").error,
    /source/,
  );
  assert.match(sequenceLabelEdit(source, null, "x").error, /source/);
});

test("a flowchart's error line maps to the person's own line, as Mermaid counts it", async () => {
  const { flowchartToMermaidWithMap, describeMermaidError } =
    window.MIDENA_MERMAID_SOURCE;
  for (const [source, line] of [
    ["A-->B\nB-->[", 2],
    ["\n\n  A-->B\nB-->[", 4],
    ["%% one\nA-->B\n%% two\n\n%% three\nB-->[\nC-->D", 6],
    ["flowchart TD\n%% c\n  %% d\n\nA-->B\nB-->[", 6],
    ["%% about\nflowchart TD\n  A[x] --> B(\n", 3],
    ["---\ntitle: x\n---\nflowchart LR\nA-->B\nB-->[", 6],
    ["flowchart LR\nA-->B\n%%{init: {}}%%\n%% note\nB-->[", 5],
  ]) {
    const map = flowchartToMermaidWithMap(source);
    const error = await window.mermaid.parse(map.text).then(
      () => null,
      (err) => err,
    );
    assert.ok(error, JSON.stringify(source));
    assert.equal(
      describeMermaidError(error, map, source).line,
      line,
      `${JSON.stringify(source)}: ${error.message.split("\n")[0]}`,
    );
  }
  // Without a line to name, the flowchart's own words.
  const map = flowchartToMermaidWithMap("A-->B");
  assert.match(
    describeMermaidError(new Error("boom"), map, "A-->B").message,
    /flowchart/,
  );
  assert.equal(map.lineOf(1), null);
  assert.equal(flowchartToMermaidWithMap("").lineOf(1), null);
});
