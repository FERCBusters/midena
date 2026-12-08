// Web sequence sources that Mermaid 12.3.0 once misread through MIDENA's
// converter, each with the Mermaid text that draws what its author meant.
// mermaid-source.test.mjs checks the text; sequence-mermaid.test.mjs parses
// each with the real Mermaid bundle.
export const DEFECTS = [
  [
    "a WebSequenceDiagrams alias names the participant after `as`",
    'participant "Long Name" as L\nL->B: hi',
    "participant L as Long Name\nL->>B: hi",
  ],
  [
    "an unquoted alias follows the name the diagram uses",
    "participant Alice as A\nA->B: hi",
    "participant A as Alice\nA->>B: hi",
  ],
  [
    "Mermaid's own alias order stays",
    "participant A as Alice\nA->B: hi",
    "participant A as Alice\nA->>B: hi",
  ],
  [
    "a name with spaces before `as` is the label",
    "participant Payment Service as P\nP->B: pay",
    "participant P as Payment Service\nP->>B: pay",
  ],
  [
    "SequenceDiagram.org's name-first label",
    'participant p "Payment service"\np->B: pay',
    "participant p as Payment service\np->>B: pay",
  ],
  [
    "# in text is drawn, kept entity codes stay",
    "A->B: fix #12, #9829; #lt;b#gt; #amp;",
    "A->>B: fix #35;12, #9829; #lt;b#gt; #amp;",
  ],
  [
    "an entity an XML parser cannot read is written out",
    "A->B: a#nbsp;b #0; #x41;",
    "A->>B: a#35;nbsp#59;b #35;0#59; #35;x41#59;",
  ],
  [
    "; in text is drawn",
    "A->B: a; b\nnote over A: a; b\ntitle a; b",
    "A->>B: a#59; b\nnote over A: a#59; b\ntitle a#59; b",
  ],
  [
    "% cannot open a directive",
    "A->B: 100% %%{init: {}}%%",
    "A->>B: 100#37; #37;#37;{init: {}}#37;#37;",
  ],
  [
    "Mermaid's style and classDef pre-pass cannot eat a ;",
    "A->B: style:#red; ok",
    "A->>B: #115;tyle:#35;red#59; ok",
  ],
  [
    "arrows in message text leave the message whole",
    "A->B: cache--xyz\nA->B: f(a-)\nA->B: map a->b",
    "A->>B: cache--xyz\nA->>B: f(a-)\nA->>B: map a->b",
  ],
  [
    "SequenceDiagram.org's arrows map to the nearest Mermaid arrow",
    [
      "A<->B: both",
      "A<-->B: both dashed",
      "A<<--B: async reply",
      "A<<-B: async",
      "Bx-A: lost",
      "Bx--A: lost dashed",
      "A-#red>B: coloured",
      "A->(2)B: delayed",
      "B<-A: reversed",
      "B<--A: reversed dashed",
    ].join("\n"),
    [
      "A<<->>B: both",
      "A<<-->>B: both dashed",
      "B--)A: async reply",
      "B-)A: async",
      "A-xB: lost",
      "A--xB: lost dashed",
      "A->>B: coloured",
      "A->>B: delayed",
      "A->>B: reversed",
      "A-->>B: reversed dashed",
    ].join("\n"),
  ],
  [
    "Mermaid's own arrows pass through",
    "A->>B: a\nA-->>B: b\nA-)B: c\nA--)B: d\nA-xB: e\nA--xB: f\nA<<->>B: g\nA-|\\B: h",
    "A->>B: a\nA-->>B: b\nA-)B: c\nA--)B: d\nA-xB: e\nA--xB: f\nA<<->>B: g\nA-|\\B: h",
  ],
  [
    "SequenceDiagram.org's delays and Mermaid's central connections",
    "C(5)x--A: lost late\nA()->>B: x\nA->>()B: y\nB(1)<-A: z",
    "A--xC: lost late\nA()->>B: x\nA->>()B: y\nA->>B: z",
  ],
  [
    "Mermaid's own declarations pass through",
    'sequenceDiagram\nparticipant DB@{ "type": "database" } as Orders\nactor U as User\nU->>DB: q',
    '\nparticipant DB@{ "type": "database" } as Orders\nactor U as User\nU->>DB: q',
  ],
  [
    "a backslash before another character stays",
    "A->B: C:\\temp\\\\x",
    "A->>B: C:\\temp\\x",
  ],
  [
    "names starting with a keyword are messages and get identifiers",
    "Title Svc->A: x\nLoop Service->DB: q\nDB-->Loop Service: r\nA->End: e\nAndrew->Bob: hi",
    [
      "participant P1 as Title Svc",
      "participant A",
      "P1->>A: x",
      "participant P2 as Loop Service",
      "participant DB",
      "P2->>DB: q",
      "DB-->>P2: r",
      "participant P3 as End",
      "A->>P3: e",
      "Andrew->>Bob: hi",
    ].join("\n"),
  ],
  [
    "a hyphen Mermaid reads as an arrow gets an identifier",
    "Data-xfer->B: w\n2 FA->B: x",
    [
      "participant P1 as Data-xfer",
      "participant B",
      "P1->>B: w",
      "participant P2 as 2 FA",
      "P2->>B: x",
    ].join("\n"),
  ],
  [
    "destroy at the previous message moves before it",
    "A->B: x\nB->C: y\ndestroy C\nB->A: z",
    "A->>B: x\ndestroy C\nB->>C: y\n\nB->>A: z",
  ],
  [
    "Mermaid's destroy before its message stays",
    "A->B: x\ndestroy B\nA->B: bye",
    "A->>B: x\ndestroy B\nA->>B: bye",
  ],
  [
    "->* creates its target, with activation",
    "A->*+B: «createRequest»\nB-->-A: done",
    "create participant B\nA->>+B: «createRequest»\nB-->>-A: done",
  ],
  [
    "a participant declared at the top is created where ->* says",
    "participant A\nparticipant B\nA->*B: new",
    "participant A\n\ncreate participant B\nA->>B: new",
  ],
  [
    "a multi-line note becomes one note",
    "A->B: x\nnote over A\nfirst; line\nsecond\nend note",
    "A->>B: x\nnote over A: first#59; line<br/>second\n\n\n",
  ],
  [
    "notes, references and states",
    "A->B: x\nnote left of A: l\nnote right of B: r\nnote over A,B: o\nref over A,B: other\nstate over A: LISTEN",
    "A->>B: x\nnote left of A: l\nnote right of B: r\nnote over A,B: o\nnote over A,B: ref: other\nnote over A: LISTEN",
  ],
  [
    "dividers and delays are notes across the participants so far",
    "A->B: x\nB->C: y\n== Phase 2 ==\n...5 minutes...\n...",
    "A->>B: x\nB->>C: y\nnote over A,C: Phase 2\nnote over A,C: 5 minutes\nnote over A,C: …",
  ],
  [
    "blocks with labels",
    "alt ok\nA->B: x\nelse failed\nA->B: y\nend\nopt maybe\nA->B: z\nend\nloop every 5s\nA->B: p\nend\ncritical c\nA->B: q\noption o\nA->B: r\nend\nbreak b\nA->B: s\nend",
    "alt ok\nA->>B: x\nelse failed\nA->>B: y\nend\nopt maybe\nA->>B: z\nend\nloop every 5s\nA->>B: p\nend\ncritical c\nA->>B: q\noption o\nA->>B: r\nend\nbreak b\nA->>B: s\nend",
  ],
  [
    "par branches split by else or and",
    "par p\nA->B: x\nelse q\nA->C: y\nand r\nA->D: z\nend",
    "par p\nA->>B: x\nand q\nA->>C: y\nand r\nA->>D: z\nend",
  ],
  [
    "else in a one-section block opens a second frame",
    "loop l\nA->B: x\nelse e\nA->B: y\nend",
    "loop l\nA->>B: x\nend\nloop e\nA->>B: y\nend",
  ],
  [
    "SequenceDiagram.org's fragments and colours",
    "alt#yellow #white cond\nA->B: x\nend\ngroup My group\nA->B: y\nend\nseq s\nA->B: z\nend\nrect #fff\nA->B: w\nend",
    "alt cond\nA->>B: x\nend\nopt My group\nA->>B: y\nend\nopt seq: s\nA->>B: z\nend\nrect rgb(255, 255, 255)\nA->>B: w\nend",
  ],
  [
    "participant groups become boxes, nested groups join the outer one",
    "participantgroup #lightgreen **Group 1**\nparticipant A\nparticipantgroup inner\nparticipant B\nend\nend\nbox #90ee90 Team\nparticipant C\nend\nbox Aqua Crew\nparticipant D\nend",
    "box lightgreen Group 1\nparticipant A\n\nparticipant B\n\nend\nbox rgb(144, 238, 144) Team\nparticipant C\nend\nbox Aqua Crew\nparticipant D\nend",
  ],
  [
    "participant kinds",
    "participant:actor U\nparticipant:database DB\ndatabase Orders\nboundary B\ncontrol C\nentity E\ncollections L\nqueue Q\nparticipant:cloud K\nparticipant P #lightblue",
    [
      "actor U",
      'participant DB@{ "type": "database" }',
      'participant Orders@{ "type": "database" }',
      'participant B@{ "type": "boundary" }',
      'participant C@{ "type": "control" }',
      'participant E@{ "type": "entity" }',
      'participant L@{ "type": "collections" }',
      'participant Q@{ "type": "queue" }',
      "participant K",
      "participant P",
    ].join("\n"),
  ],
  [
    "activations, with a deactivation of an inactive participant left out",
    "activate A\nactivate B #red\ndeactivate B\ndeactivate A\ndeactivate A\nA->+B: x\nB-->-A: y\nB-->-A: z",
    "activate A\nactivate B\ndeactivate B\ndeactivate A\n\nA->>+B: x\nB-->>-A: y\nB-->>A: z",
  ],
  [
    "autonumber, title and comments",
    "title My flow\nautonumber\nautonumber 10\nautonumber 10 5\nautonumber off\n# hash\n// slash\n%% percent\nA->B: x",
    "title My flow\nautonumber\nautonumber 10\nautonumber 10 5\nautonumber off\n\n\n\nA->>B: x",
  ],
  [
    "self messages",
    "A->A: self\nA->+A: in\nA-->-A: out",
    "A->>A: self\nA->>+A: in\nA-->>-A: out",
  ],
  [
    "configuration, links and layout settings are left out",
    "%%{init: {}}%%\nlink A: x @ https://x\nlinks A: {}\nproperties A: {}\ndetails A: id\nspace 3\nfontfamily mono\nA->B: x",
    "\n\n\n\n\n\n\nA->>B: x",
  ],
  [
    "front matter keeps its title only",
    "---\ntitle: Plan\nconfig:\n  theme: dark\n---\nA->B: x",
    "\ntitle Plan\n\n\n\nA->>B: x",
  ],
  [
    "blocks left open close at the end, extra ends are left out",
    "end\nloop l\nA->B: x",
    "\nloop l\nA->>B: x\nend",
  ],
];
