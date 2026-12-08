// The flowchart model the diagram page edits on its drawing
// (pages/flowchart-source.js): Mermaid source read with where everything is
// written, and edits that change only the spans they name. Reading and
// printing gives the source back unchanged; every edit leaves the rest of
// the text as it was, still parses with the vendored Mermaid 12.3.0, and
// changes exactly what it says; labels, however hostile, stay labels; what
// the model does not read is kept and refused, not rewritten; and reading
// and editing take linear time at the largest source the server accepts.
import test from "node:test";
import assert from "node:assert/strict";
import { assertLinear } from "./support/linear-time.mjs";
import { mermaidFlowchart, mermaidPage } from "./support/mermaid-page.mjs";

// services/api/app/api/routes/diagrams.py
const MAX_TEXT_SOURCE_CHARS = 1_000_000;

const page = await mermaidPage("pages/flowchart-source.js");
test.after(() => page.close());
const { window } = page;
const F = window.MIDENA_FLOWCHART;
// Values made in the page's realm, copied into this one to compare.
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
// A label's line breaks as <br>, as Mermaid's reading shows them here.
const flat = (label) => label.replace(/[ \t]*\n[ \t]*/g, "<br>");
const mermaid = (text) => mermaidFlowchart(window, text);

// What the server refuses in flowchart source (_validate_text_source).
function serverRefuses(text) {
  const lower = text.toLowerCase();
  return (
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text) ||
    ["<script", "javascript:", "<?xml", "<!doctype"].some((bad) =>
      lower.includes(bad),
    )
  );
}

const CORPUS = [
  'flowchart LR\n  A["Start"] --> B{"Ok?"} --> C[Done]',
  "flowchart TD\n  a --> b & c --> d",
  [
    "flowchart LR",
    "  A -- yes --> B",
    "  A -. maybe .-> C",
    "  A == sure ==> D",
    "  E --o F",
    "  E --x G",
    "  H <--> I",
    "  J ~~~ K",
    "  L --- M",
    "  N -->|plain| O",
    '  N -->|"quoted|pipe"| P',
  ].join("\n"),
  [
    "flowchart LR",
    '  A@{ shape: doc, label: "Report" } --> B(Rounded) --> C([Stadium])',
    "  C --> D[[Sub]] --> E[(DB)] --> F((Circle)) --> G{{Hex}}",
    "  G --> H[/In/] --> I>Flag] --> J[\\Out\\] --> K(((Stop)))",
  ].join("\n"),
  [
    "%% The order flow",
    "flowchart TB",
    "  classDef warn fill:#f96,stroke:#333",
    "  subgraph S1 [Checkout]",
    "    direction LR",
    '    cart["Cart"]:::warn --> pay{"Paid?"}',
    "  end",
    "  pay -->|yes| ship",
    "  pay -->|no| cart",
    "  class ship warn",
    "  style pay fill:#9f6",
    '  click ship "https://example.com/ship"',
    "  linkStyle default stroke:#999",
  ].join("\n"),
  "graph LR;\r\n  A-->B;B-->C;\r\n  C --> A\r\n",
  '---\ntitle: Plan\n---\nflowchart LR\n  A["one\n  two"] --> B',
];

// Sources with what the model does not read, kept byte for byte.
const UNREAD = [
  "flowchart LR\n  A e1@--> B\n  B --> C",
  "flowchart LR\n  A[a(b)] --> B\n  C --> D",
  "flowchart LR\n  A --> B C\n  D --> E",
  "flowchart LR\n  A@{ shape: doc,\n  label: 'x' }\n  B --> C",
  "%%{init: {'theme': 'base'}}%%\nflowchart LR\n  A --> B",
  "flowchart LR\n  accDescr {\n    About\n  }\n  A --> B",
  'flowchart LR\n  A["unclosed --> B\n  C --> D',
  "",
  "   \n\n",
  "flowchart LR\n  A[x] -- open text\n  B --> C",
];

test("reading and printing gives the source back unchanged, statement by statement", () => {
  for (const source of [...CORPUS, ...UNREAD]) {
    const model = F.parseFlowchart(source);
    assert.equal(F.printFlowchart(model), source, source);
    let at = 0;
    for (const statement of model.statements) {
      assert.ok(statement.from >= at && statement.end >= statement.from);
      at = statement.end;
    }
    assert.equal(F.applyChanges(source, []), source);
  }
});

test("nodes, shapes, labels and connections are read as Mermaid reads them", async () => {
  for (const source of CORPUS) {
    const model = F.parseFlowchart(source);
    const drawn = await mermaid(source);
    assert.equal(drawn.error, undefined, drawn.error);
    assert.deepEqual(
      plain(
        model.nodes.map((n) => `${n.id}|${n.shape}|${flat(n.label)}`),
      ).sort(),
      drawn.nodes,
      source,
    );
    assert.deepEqual(
      plain(model.edges.map((e) => `${e.from}>${e.to}`)).sort(),
      drawn.edges.map((e) => e.split("|")[0]),
      source,
    );
    assert.deepEqual(
      plain(model.edges.map((e) => e.label)).sort(),
      drawn.edges.map((e) => e.split("|").slice(3).join("|")).sort(),
      source,
    );
  }
  const model = F.parseFlowchart(CORPUS[4]);
  assert.deepEqual(plain(model.statements.map((s) => s.kind)), [
    "comment",
    "header",
    "decoration",
    "subgraph",
    "decoration",
    "chain",
    "end",
    "chain",
    "chain",
    "decoration",
    "decoration",
    "decoration",
    "decoration",
  ]);
  assert.equal(model.nodeMap.get("cart").subgraph.id, "S1");
  assert.equal(model.nodeMap.get("ship").subgraph, null);
  assert.equal(model.numberedLinkStyle, false);
  // Mermaid's identifiers for connections, a second one between the same
  // nodes counted as Mermaid counts it.
  assert.deepEqual(
    plain(
      F.parseFlowchart("flowchart LR\nA-->B\nA-->B & C\nA-->B").edges.map(
        (e) => `${e.line}:${e.id}`,
      ),
    ),
    ["2:L_A_B_0", "3:L_A_B_2", "3:L_A_C_0", "4:L_A_B_3"],
  );
});

test("where each node and connection is written, for the editor to point at", () => {
  const source = [
    "flowchart LR",
    '  A["Start [here]"] -->|go| B{"Choose"}',
    "  B --> C & D",
    "  %% C --> Z",
    "  C -.-> A",
    "  D -- some text --> A; A --- E((e))",
    "  class A important",
    "  E-->F",
    "  F==>G:::hot",
    "  G-. late .->H",
    "  B --> C",
  ].join("\n");
  const model = F.parseFlowchart(source);
  assert.deepEqual(plain(model.edges.map((e) => `${e.line}:${e.id}`)), [
    "2:L_A_B_0",
    "3:L_B_C_0",
    "3:L_B_D_0",
    "5:L_C_A_0",
    "6:L_D_A_0",
    "6:L_A_E_0",
    "8:L_E_F_0",
    "9:L_F_G_0",
    "10:L_G_H_0",
    "11:L_B_C_2",
  ]);
  // A node's lines: those giving it a shape or label, else where it is
  // first named; never a comment or a keyword line.
  const lines = (id) => plain(model.nodeMap.get(id)?.lines || []);
  assert.deepEqual(lines("A"), [2]);
  assert.deepEqual(lines("E"), [6]);
  assert.deepEqual(lines("C"), [3]);
  assert.deepEqual(lines("Z"), []);
  const [a] = model.nodeMap.get("A").defs;
  assert.equal(source.slice(a.from, a.to), 'A["Start [here]"]');
  assert.equal(
    source.slice(a.def.label.from, a.def.label.to),
    '"Start [here]"',
  );
});

// The lines an edit may touch: those of the statements naming what it
// changes, and the line after the statement it adds to.
function allowedLines(model, ids) {
  const lines = new Set();
  for (const statement of model.statements) {
    const named =
      statement.kind === "chain"
        ? statement.groups.some((g) => g.refs.some((r) => ids.includes(r.id)))
        : statement.kind === "decoration" &&
          statement.targets.some((t) => ids.includes(t.id));
    if (!named) continue;
    const last = model.text.slice(0, statement.end).split("\n").length;
    for (let line = statement.line; line <= last; line += 1) lines.add(line);
  }
  return lines;
}

function changedLines(text, changes) {
  const lineOf = (at) => text.slice(0, at).split("\n").length;
  return changes.flatMap((c) => {
    // Removing the last line takes the line break before it.
    const from =
      !c.insert && "\r\n".includes(text[c.from]) ? c.from + 1 : c.from;
    const first = lineOf(from);
    const last = lineOf(Math.max(c.from, c.to - 1));
    return Array.from({ length: last - first + 1 }, (_, i) => first + i);
  });
}

// Each edit of every node and connection in the corpus, with how Mermaid's
// reading of the source should change.
function editsOf(source) {
  const model = F.parseFlowchart(source);
  const edits = [];
  const nodeKey = (n, shape = n.shape, label = n.label) =>
    `${n.id}|${shape}|${flat(label)}`;
  const relabel = (entry, label) =>
    `${entry.split("|").slice(0, 3).join("|")}|${label}`;
  for (const n of model.nodes) {
    edits.push({
      name: `rename ${n.id}`,
      ids: [n.id],
      run: () => F.renameNode(source, n.id, `Renamed ${n.id}`),
      expect: (s) => ({
        ...s,
        nodes: s.nodes.map((k) =>
          k === nodeKey(n)
            ? nodeKey(n, n.defs.length ? n.shape : "process", `Renamed ${n.id}`)
            : k,
        ),
      }),
    });
    for (const shape of ["decision", "document", "database"])
      edits.push({
        name: `shape ${n.id} ${shape}`,
        ids: [n.id],
        run: () => F.setNodeShape(source, n.id, shape),
        expect: (s) => ({
          ...s,
          nodes: s.nodes.map((k) => (k === nodeKey(n) ? nodeKey(n, shape) : k)),
        }),
      });
    edits.push({
      name: `add after ${n.id}`,
      ids: [n.id],
      insertsAfter: true,
      run: () => F.addConnectedNode(source, n.id),
      expect: (s, result) => ({
        ...s,
        nodes: [...s.nodes, `${result.select.id}|process|New step`],
        edges: [...s.edges, `${n.id}>${result.select.id}|arrow_point|normal|`],
      }),
    });
    edits.push({
      name: `delete ${n.id}`,
      ids: [n.id],
      run: () => F.deleteNode(source, n.id),
      expect: (s) => ({
        ...s,
        nodes: s.nodes.filter((k) => k !== nodeKey(n)),
        edges: s.edges.filter((k) => {
          const [from, to] = k.split("|")[0].split(">");
          return from !== n.id && to !== n.id;
        }),
      }),
    });
  }
  for (const e of model.edges) {
    const ids = [e.from, e.to];
    const kind = (s) =>
      s.edges.find(
        (k) =>
          k.split("|")[0] === `${e.from}>${e.to}` && k.endsWith(`|${e.label}`),
      );
    edits.push({
      name: `label ${e.id}`,
      ids,
      shared: e.shared,
      run: () => F.setEdgeLabel(source, e.id, `about ${e.id}`),
      expect: (s) => {
        const old = kind(s);
        const at = s.edges.indexOf(old);
        const edges = [...s.edges];
        edges[at] = relabel(old, `about ${e.id}`);
        return { ...s, edges };
      },
    });
    edits.push({
      name: `unlabel ${e.id}`,
      ids,
      shared: e.shared,
      run: () => F.setEdgeLabel(source, e.id, ""),
      expect: (s) => {
        const old = kind(s);
        const edges = [...s.edges];
        edges[s.edges.indexOf(old)] = relabel(old, "");
        return { ...s, edges };
      },
    });
    edits.push({
      name: `reverse ${e.id}`,
      ids,
      shared: e.shared || e.from === e.to,
      run: () => F.reverseEdge(source, e.id),
      expect: (s) => {
        const old = kind(s);
        const edges = [...s.edges];
        edges[s.edges.indexOf(old)] = old.replace(
          `${e.from}>${e.to}|`,
          `${e.to}>${e.from}|`,
        );
        return { ...s, edges };
      },
    });
    edits.push({
      name: `delete ${e.id}`,
      ids,
      shared: e.shared,
      run: () => F.deleteEdge(source, e.id),
      expect: (s) => {
        const edges = [...s.edges];
        edges.splice(s.edges.indexOf(kind(s)), 1);
        return { ...s, edges };
      },
    });
  }
  const [first, last] = [model.nodes[0], model.nodes.at(-1)];
  if (first && last)
    edits.push({
      name: `connect ${last.id} to ${first.id}`,
      ids: [last.id, first.id],
      insertsAfter: true,
      run: () => F.connect(source, last.id, first.id, { label: "back" }),
      expect: (s) => ({
        ...s,
        edges: [...s.edges, `${last.id}>${first.id}|arrow_point|normal|back`],
      }),
    });
  edits.push({
    name: "add a node",
    ids: [],
    atEnd: true,
    run: () => F.addNode(source),
    expect: (s, result) => ({
      ...s,
      nodes: [...s.nodes, `${result.select.id}|process|New step`],
    }),
  });
  return { model, edits };
}

const sortAll = (s) => ({
  nodes: [...s.nodes].sort(),
  edges: [...s.edges].sort(),
  subgraphs: s.subgraphs.map((g) => g.split(":").slice(0, 2).join(":")),
});

test("every edit changes only what it names, and Mermaid reads exactly that change", async () => {
  let made = 0;
  for (const source of CORPUS) {
    const { model, edits } = editsOf(source);
    const before = await mermaid(source);
    for (const edit of edits) {
      const result = plain(edit.run());
      if (edit.shared) {
        assert.ok(result.error, `${edit.name} in ${source}`);
        continue;
      }
      assert.equal(result.error, undefined, `${edit.name}: ${result.error}`);
      const next = F.applyChanges(source, result.changes);
      assert.equal(next, result.text, edit.name);
      // The rest of the text is as it was: every change is on a line of a
      // statement naming what the edit changes, or a new line after one.
      const lines = allowedLines(model, edit.ids);
      const lineCount = source.split("\n").length;
      for (const line of changedLines(source, result.changes)) {
        const ok =
          lines.has(line) ||
          (edit.insertsAfter && lines.has(line - 1)) ||
          (edit.atEnd && line >= lineCount - 1);
        assert.ok(
          ok,
          `${edit.name} changed line ${line} of\n${source}\n→\n${next}`,
        );
      }
      const after = await mermaid(next);
      assert.equal(
        after.error,
        undefined,
        `${edit.name}: ${after.error}\n${next}`,
      );
      assert.deepEqual(
        sortAll(after),
        sortAll(edit.expect(before, result)),
        `${edit.name}\n${source}\n→\n${next}`,
      );
      made += 1;
    }
  }
  assert.ok(made > 300, `${made} edits`);
});

test("each edit writes exactly this", () => {
  const source = [
    "flowchart LR",
    '  A["Start"] --> B{Ok?} --> C[Done]',
    "  B -- no --> A",
    "  subgraph S [Group]",
    "    X --> Y",
    "  end",
  ].join("\n");
  const run = (result) => {
    assert.equal(result.error, undefined, result.error);
    return F.applyChanges(source, plain(result.changes));
  };
  const line = (text, n) => text.split("\n")[n - 1];
  assert.equal(
    line(run(F.renameNode(source, "B", "Ready?")), 2),
    '  A["Start"] --> B{"Ready?"} --> C[Done]',
  );
  assert.equal(
    line(run(F.renameNode(source, "X", "In")), 5),
    '    X["In"] --> Y',
  );
  assert.equal(
    line(run(F.setNodeShape(source, "C", "stadium")), 2),
    '  A["Start"] --> B{Ok?} --> C([Done])',
  );
  assert.equal(
    line(run(F.setNodeShape(source, "A", "document")), 2),
    '  A@{ shape: doc, label: "Start" } --> B{Ok?} --> C[Done]',
  );
  assert.deepEqual(
    run(F.addConnectedNode(source, "X")).split("\n").slice(4, 7),
    ["    X --> Y", '    X --> N1["New step"]', "  end"],
  );
  assert.equal(run(F.addNode(source)), `${source}\n  N1["New step"]`);
  assert.equal(
    line(run(F.connect(source, "C", "A", { label: "again" })), 3),
    '  C -->|"again"| A',
  );
  // A node in the middle of a chain: the links either side go with it, the
  // nodes either side stay.
  assert.equal(
    run(F.deleteNode(source, "B")),
    [
      "flowchart LR",
      '  A["Start"]',
      "  C[Done]",
      "  subgraph S [Group]",
      "    X --> Y",
      "  end",
    ].join("\n"),
  );
  assert.equal(
    line(run(F.deleteEdge(source, "L_A_B_0")), 3),
    "  B{Ok?} --> C[Done]",
  );
  assert.equal(
    line(run(F.setEdgeLabel(source, "L_B_A_0", "retry")), 3),
    '  B -- "retry" --> A',
  );
  assert.equal(
    line(run(F.setEdgeLabel(source, "L_B_A_0", "")), 3),
    "  B --> A",
  );
  assert.equal(
    line(run(F.setEdgeLabel(source, "L_B_C_0", "yes")), 2),
    '  A["Start"] --> B{Ok?} -->|"yes"| C[Done]',
  );
  assert.equal(
    line(run(F.reverseEdge(source, "L_B_A_0")), 3),
    "  A -- no --> B",
  );
  assert.deepEqual(
    run(F.reverseEdge(source, "L_A_B_0")).split("\n").slice(1, 4),
    ['  A["Start"]', "  B --> A", "  B{Ok?} --> C[Done]"],
  );
  // A label unchanged is no change.
  assert.deepEqual(plain(F.renameNode(source, "A", "Start").changes), []);
  // New identifiers are fresh.
  assert.equal(
    plain(F.addNode("flowchart LR\n  N1 --> N2\n  style N3 fill:#fff").select)
      .id,
    "N4",
  );
});

// Labels written to break out of their place: brackets and quotes, new
// statements and lines, directives, links, classes, markup and what the
// server refuses.
const HOSTILE = [
  '"] --> X["pwned',
  'a"]\nclick B "javascript:alert(1)"',
  '%%{init: {"theme":"dark"}}%%',
  "|; B --> C",
  "x:::warn",
  "end\nsubgraph S",
  "<img src=x onerror=alert(1)>",
  "<script>alert(1)</script>",
  "javascript:alert(1)",
  "`**md**`",
  "#quot; #35; &amp; \\ #",
  "style B fill:#f00;",
  "classDef x fill:#f00;",
  "a\r\nB --> C",
  '<?xml version="1.0"?>',
  "<!DOCTYPE x>",
  "x\u0000y\u0007z",
  "%% comment",
  "A --> B; C",
  "]])}}>]",
  "click B call alert()",
  'a: "b" # c; style',
];
// Labels whose characters stay as typed in quotes; a naive insertion
// changes nothing about them either.
const INERT = new Set([
  "|; B --> C",
  "x:::warn",
  "A --> B; C",
  "]])}}>]",
  "click B call alert()",
  "%% comment",
  "end\nsubgraph S",
  "a\r\nB --> C",
]);

// Labels refused, saying why: settings, what the server refuses, Markdown,
// and lines Mermaid would cut short.
const REFUSED = new Set([
  'a"]\nclick B "javascript:alert(1)"',
  '%%{init: {"theme":"dark"}}%%',
  "javascript:alert(1)",
  "`**md**`",
  "style B fill:#f00;",
  "classDef x fill:#f00;",
  "#quot; #35; &amp; \\ #",
]);

const HOST = 'flowchart LR\n  A["Start"] --> B["Old"]\n  B -->|go| C';

// What a label becomes in the drawing: on one line, without control
// characters, a straight double quote curly (Mermaid cannot draw one
// inside quotes).
const shown = (label) =>
  label
    .replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/g, "<br>")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .trim()
    .replace(/"/g, (_, at, text) =>
      at === 0 || /[\s([{<]/.test(text[at - 1]) ? "\u201c" : "\u201d",
    );

test("a hostile label stays a label, where a naive insertion would not", async () => {
  const before = await mermaid(HOST);
  for (const label of HOSTILE) {
    for (const [name, result, expected] of [
      [
        "rename",
        plain(F.renameNode(HOST, "B", label)),
        {
          ...before,
          nodes: before.nodes.map((k) =>
            k.startsWith("B|") ? `B|process|${shown(label)}` : k,
          ),
        },
      ],
      [
        "edge label",
        plain(F.setEdgeLabel(HOST, "L_B_C_0", label)),
        {
          ...before,
          edges: before.edges.map((k) =>
            k.startsWith("B>C|") ? k.replace(/\|go$/, `|${shown(label)}`) : k,
          ),
        },
      ],
      [
        "connected node",
        plain(F.addConnectedNode(HOST, "A", { label, edgeLabel: label })),
        {
          ...before,
          nodes: [...before.nodes, `N1|process|${shown(label)}`],
          edges: [...before.edges, `A>N1|arrow_point|normal|${shown(label)}`],
        },
      ],
    ]) {
      if (REFUSED.has(label)) {
        assert.ok(result.error, `${name} ${JSON.stringify(label)} is written`);
        continue;
      }
      assert.equal(
        result.error,
        undefined,
        `${name} ${JSON.stringify(label)}: ${result.error}`,
      );
      const next = F.applyChanges(HOST, result.changes);
      // One line more at most, and nothing the server refuses.
      assert.ok(next.split("\n").length <= HOST.split("\n").length + 1, next);
      assert.equal(serverRefuses(next), false, next);
      assert.equal(next.includes("%%{"), false, next);
      const after = await mermaid(next);
      assert.equal(
        after.error,
        undefined,
        `${name} ${JSON.stringify(label)}: ${after.error}\n${next}`,
      );
      assert.deepEqual(
        sortAll(after),
        sortAll(expected),
        `${name} ${JSON.stringify(label)}\n${next}`,
      );
    }
    // The same label put between the quotes as typed.
    if (INERT.has(label)) continue;
    const naive = HOST.replace('B["Old"]', `B["${label}"]`);
    const drawn = await mermaid(naive);
    const caught =
      Boolean(drawn.error) ||
      serverRefuses(naive) ||
      naive.includes("%%{") ||
      JSON.stringify(sortAll(drawn)) !==
        JSON.stringify(
          sortAll({
            ...before,
            nodes: before.nodes.map((k) =>
              k.startsWith("B|") ? `B|process|${shown(label)}` : k,
            ),
          }),
        );
    assert.ok(
      caught,
      `a naive insertion of ${JSON.stringify(label)} goes unnoticed`,
    );
  }
});

test("a line break and plain text are written as they read, and labels are bounded", () => {
  assert.equal(F.escapeLabel("one<br>two<BR/>three"), "one<br>two<BR/>three");
  assert.equal(F.escapeLabel("a\nb"), "a<br>b");
  assert.equal(
    F.escapeLabel("Plain words, 1-2: ok? 50% & #1"),
    "Plain words, 1-2: ok? 50% & #1",
  );
  assert.equal(F.escapeLabel('say "hi" (or "bye")'), "say “hi” (or “bye”)");
  assert.equal(F.escapeLabel("<b> a<c"), "#lt;b> a#lt;c");
  for (const label of HOSTILE)
    if (!REFUSED.has(label))
      assert.equal(F.decodeLabel(`"${F.escapeLabel(label)}"`), shown(label));
  assert.match(
    plain(F.renameNode(HOST, "B", "x".repeat(F.MAX_LABEL + 1))).error,
    /at most/,
  );
  assert.match(plain(F.renameNode(HOST, "B", "  ")).error, /needs a label/);
});

test("what the model does not read is refused where an edit would touch it, and everything else still works", () => {
  const cases = [
    // Syntax it does not read locks the nodes it names.
    ["flowchart LR\n  A e1@--> B\n  C --> D", "A", "C"],
    ["flowchart LR\n  A[a(b)] --> B\n  C --> D", "B", "D"],
    // A node that is a subgraph.
    [
      "flowchart LR\n  subgraph S1 [T]\n    A --> B\n  end\n  A --> S1\n  C --> D",
      "S1",
      "C",
    ],
    // A shape written in a way it does not change.
    ["flowchart LR\n  A@{ shape: doc, label: 'x' }\n  C --> D", "A", "D"],
  ];
  for (const [source, locked, free] of cases) {
    const refused = plain(F.renameNode(source, locked, "x"));
    assert.match(
      refused.error,
      /cannot be changed here|edit it in the source/,
      source,
    );
    assert.match(
      plain(F.deleteNode(source, locked)).error || "",
      /source/,
      source,
    );
    const fine = plain(F.renameNode(source, free, "Free"));
    assert.equal(fine.error, undefined, `${source}: ${fine.error}`);
    // The rest of the source, the unread line too, is kept byte for byte.
    const next = F.applyChanges(source, fine.changes);
    const lines = source.split("\n");
    const changed = next.split("\n").filter((l) => !lines.includes(l));
    assert.equal(changed.length, 1, next);
  }
  // A connection written with & is shared with others.
  const shared = "flowchart LR\n  A & B --> C";
  for (const run of [F.deleteEdge, F.setEdgeLabel, F.reverseEdge])
    assert.match(plain(run(shared, "L_A_C_0", "x")).error, /&/);
  assert.equal(plain(F.renameNode(shared, "A", "a")).error, undefined);
  assert.deepEqual(
    F.applyChanges(shared, plain(F.deleteNode(shared, "A")).changes),
    "flowchart LR\n  B --> C",
  );
  // Connections styled by number would shift.
  const styled = "flowchart LR\n  A --> B\n  B --> C\n  linkStyle 1 stroke:red";
  assert.match(plain(F.deleteEdge(styled, "L_A_B_0")).error, /linkStyle/);
  assert.match(plain(F.addConnectedNode(styled, "A")).error, /linkStyle/);
  assert.match(plain(F.deleteNode(styled, "B")).error, /linkStyle/);
  assert.equal(plain(F.addConnectedNode(styled, "C")).error, undefined);
  assert.equal(plain(F.renameNode(styled, "B", "b")).error, undefined);
  // A line Mermaid would cut short is not written.
  assert.match(
    plain(F.renameNode("flowchart LR\n  style1 --> N2[x]", "N2", "a:b<c"))
      .error,
    /cannot be written safely/,
  );
  // Gone, unknown or unoffered.
  assert.match(plain(F.renameNode(HOST, "Z", "x")).error, /not in the source/);
  assert.match(plain(F.deleteEdge(HOST, "L_Z_A_0")).error, /not in the source/);
  assert.match(plain(F.setNodeShape(HOST, "A", "cloud")).error, /not offered/);
});

// Each costly input as a recipe for a size: assertLinear runs it at a
// quarter of the largest accepted size and at the full size.
const COSTLY = [
  [
    "chains",
    (n) => `flowchart LR\n${"A --> B\n".repeat(Math.floor((n - 13) / 8))}`,
  ],
  ["one long chain", (n) => `A${"-->A".repeat(Math.floor((n - 1) / 4))}`],
  ["groups", (n) => `A${" & A".repeat(Math.floor((n - 1) / 4))}`],
  ["open link text", (n) => "A -- ".repeat(Math.floor(n / 5))],
  ["open dotted text", (n) => "A -. ".repeat(Math.floor(n / 5))],
  ["open quotes", (n) => 'A["\n'.repeat(Math.floor(n / 4))],
  ["unclosed bracket", (n) => `A[${"x".repeat(n - 2)}`],
  ["quoted brackets", (n) => `A["${"[".repeat(n - 3)}`],
  ["pipes", (n) => `A ${"-->|".repeat(Math.floor((n - 2) / 4))}`],
  ["dashes", (n) => `${"a-".repeat(Math.floor((n - 3) / 2))}->B`],
  ["shapes", (n) => `A@{ ${"shape: x, ".repeat(Math.floor((n - 5) / 10))}}`],
  ["unknown lines", (n) => "A --> B C\n".repeat(Math.floor(n / 10))],
  ["colons", (n) => `style A ${":#".repeat(Math.floor((n - 10) / 2))};`],
];

test("reading the largest source takes linear time", () => {
  for (const [label, make] of COSTLY)
    assertLinear(
      assert,
      make,
      (text) => F.parseFlowchart(text),
      MAX_TEXT_SOURCE_CHARS,
      label,
    );
});

test("editing the largest source takes linear time", () => {
  const big = (n) =>
    `flowchart LR\n${"A --> B\n".repeat(Math.floor((n - 40) / 8))}  C["x"] --> D`;
  const chain = (n) =>
    `flowchart LR\n  C${"-->A".repeat(Math.floor((n - 40) / 4))}`;
  for (const [label, make, work] of [
    ["rename", big, (t) => F.renameNode(t, "C", 'a "b" <c>')],
    ["add connected", big, (t) => F.addConnectedNode(t, "D")],
    ["delete in many statements", big, (t) => F.deleteNode(t, "B")],
    ["delete in one chain", chain, (t) => F.deleteNode(t, "C")],
    [
      "escape",
      (n) => '"<#%&'.repeat(Math.floor(n / 25)),
      (t) => F.escapeLabel(t),
    ],
  ])
    assertLinear(assert, make, work, MAX_TEXT_SOURCE_CHARS, label);
});
