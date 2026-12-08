// The Mermaid text MIDENA renders for a stored source, shared by the editor,
// the public page and the embed page: web sequence diagram source (the
// WebSequenceDiagrams and SequenceDiagram.org dialects, and Mermaid's own
// sequence syntax) becomes a Mermaid 12 sequence diagram, and a flowchart
// without a directive gains one.
//
// Diagram source is hostile and can be large, and these run in the browser
// of anyone who views a diagram, so every scan is linear in its input: plain
// searches, bounded look-aheads and anchored patterns whose repeats cannot
// overlap.
//
// The sequence converter reads the source twice. The first pass reads each
// line into a statement; the second resolves participants (giving a name
// Mermaid's lexer cannot take a safe identifier), moves and checks what
// Mermaid orders differently, and writes one Mermaid line for each source
// line, plus the declarations and closing lines it adds. Its map records
// which source line each Mermaid line, statement and drawn element comes
// from; a flowchart's map does the same for its lines. A label edited on
// the drawing is written back here too, as text that cannot change the
// diagram's statements.
(() => {
  const DEFAULT_SEQUENCE_SOURCE =
    "title MIDENA web sequence diagram\nparticipant User\nparticipant MIDENA\nUser->MIDENA: Open diagram";
  const DEFAULT_FLOWCHART_SOURCE =
    'flowchart LR\n    A["Start"]\n    B["Process"]\n    C["End"]\n    A-->B\n    B-->C';
  const FLOWCHART_DIRECTIVE = /^[ \t]*(?:flowchart|graph)\b/im;

  // -- Text --------------------------------------------------------------

  // Entity codes Mermaid 12.3.0 decodes ("#35;" becomes "&#35;" in the
  // drawing) that an XML parser also reads: MIDENA parses every drawing as
  // XML, where "&nbsp;" and the other HTML names are undefined and spoil the
  // whole drawing.
  const XML_ENTITY_NAMES = new Set(["lt", "gt", "amp", "quot", "apos"]);
  const ENTITY_CHARACTER = /[A-Za-z0-9]/;
  const ESCAPED = /[\\#;%]/g;

  function drawableCode(code) {
    return (
      (code >= 0x20 && code < 0x7f) ||
      (code > 0x9f && code < 0xd800) ||
      (code >= 0xe000 && code <= 0xfffd) ||
      (code >= 0x10000 && code <= 0x10ffff)
    );
  }

  // The length of the entity code that starts at text[at] ("#"), or 0. Names
  // and numbers are short, so the look-ahead is bounded.
  function entityLength(text, at) {
    let end = at + 1;
    const limit = Math.min(text.length, at + 10);
    while (end < limit && ENTITY_CHARACTER.test(text[end])) end += 1;
    if (end === at + 1 || text[end] !== ";") return 0;
    const body = text.slice(at + 1, end);
    const kept = /^\d+$/.test(body)
      ? drawableCode(Number(body))
      : XML_ENTITY_NAMES.has(body);
    return kept ? end - at + 1 : 0;
  }

  // Text as Mermaid draws it: "\n" is a line break and "\\" a backslash;
  // "#" (a comment in Mermaid), ";" (its statement separator) and "%" (which
  // opens a directive) become entity codes, and an entity code an XML parser
  // reads is kept. Mermaid strips a ";" from any line holding "style" or
  // "classDef" followed by ":", "#" and ";" before it parses, so those words
  // are spelt with an entity code too.
  function escapeText(raw) {
    const text = String(raw);
    if (
      !/[\\#;%]/.test(text) &&
      !text.includes("style") &&
      !text.includes("classDef")
    )
      return text;
    let out = "";
    let from = 0;
    ESCAPED.lastIndex = 0;
    let match;
    while ((match = ESCAPED.exec(text))) {
      const at = match.index;
      out += text.slice(from, at);
      const ch = text[at];
      if (ch === "\\") {
        const next = text[at + 1];
        if (next === "n") {
          out += "<br/>";
          from = text[at + 2] === "\\" ? at + 3 : at + 2;
        } else if (next === "\\") {
          out += "\\";
          from = at + 2;
        } else {
          out += "\\";
          from = at + 1;
        }
      } else if (ch === "#") {
        const length = entityLength(text, at);
        out += length ? text.slice(at, at + length) : "#35;";
        from = at + (length || 1);
      } else {
        out += ch === ";" ? "#59;" : "#37;";
        from = at + 1;
      }
      ESCAPED.lastIndex = from;
    }
    out += text.slice(from);
    return out
      .split("style")
      .join("#115;tyle")
      .split("classDef")
      .join("#99;lassDef");
  }

  // A line passed to Mermaid as written: "\n" still breaks lines, and ";"
  // and "%" cannot start another statement or a directive.
  function passthroughText(raw) {
    return raw
      .replace(/\\n\\?/g, "<br/>")
      .replace(/;/g, "#59;")
      .replace(/%/g, "#37;");
  }

  // "<<create>>" is the stereotype WebSequenceDiagrams writes, and markup
  // the server refuses; "«create»" draws the same and is plain text. Each
  // look-ahead stops at the next angle bracket, so no text is read twice.
  function replaceStereotypes(source) {
    const text = String(source || "");
    let out = "";
    let from = 0;
    let at = text.indexOf("<<");
    while (at >= 0) {
      let end = at + 2;
      while (
        end < text.length &&
        text[end] !== "<" &&
        text[end] !== ">" &&
        text[end] !== "\n" &&
        text[end] !== "\r"
      )
        end += 1;
      if (end > at + 2 && text.startsWith(">>", end)) {
        out += `${text.slice(from, at)}«${text.slice(at + 2, end)}»`;
        from = end + 2;
        at = text.indexOf("<<", from);
      } else {
        // The scan found no "<" before `end`, so no "<<" starts before it.
        at = text.indexOf("<<", end > at + 2 ? end : at + 1);
      }
    }
    return out + text.slice(from);
  }

  // -- Names -------------------------------------------------------------

  // A participant name Mermaid's lexer reads as one name wherever it
  // appears: letters, digits, "_" and "." in words joined by one space or by
  // a hyphen that cannot start an arrow ("-x" is one).
  const SAFE_NAME =
    /^[\p{L}_][\p{L}\p{N}_.]*(?: [\p{L}\p{N}_.]+|-(?![xX])[\p{L}\p{N}_.]+)*$/u;
  // Words Mermaid's lexer reads as a keyword wherever a name starts (it
  // matches them case-insensitively, before names).
  const MERMAID_KEYWORD_START =
    /^(?:box|participant|actor|create|destroy|loop|rect|opt|alt|else|par_over|par|and|critical|option|break|end|left of|right of|links|link|properties|details|over|note|activate|deactivate|title|acctitle|accdescr|sequencediagram|autonumber|off)(?![A-Za-z0-9_])/i;

  function plainName(name) {
    return (
      SAFE_NAME.test(name) &&
      !MERMAID_KEYWORD_START.test(name) &&
      !name.includes("style") &&
      !name.includes("classDef")
    );
  }

  function unquote(name) {
    const text = name.trim();
    return text.length > 1 && text[0] === '"' && text[text.length - 1] === '"'
      ? text.slice(1, -1).trim()
      : text;
  }

  // -- Arrows ------------------------------------------------------------

  // [what the source writes, the Mermaid arrow, whether the ends swap].
  // WebSequenceDiagrams' "->" and "-->" have filled heads, which Mermaid
  // writes "->>" and "-->>"; SequenceDiagram.org's reversed, open-headed
  // and two-way arrows map to the nearest Mermaid arrow; Mermaid's own pass
  // through. Mermaid's "->>" and "-->>" keep Mermaid's meaning.
  const HALF_ARROWS = [
    "--|\\",
    "--|/",
    "--\\\\",
    "--//",
    "-|\\",
    "-|/",
    "-\\\\",
    "-//",
    "/|--",
    "\\|--",
    "//--",
    "\\\\--",
    "/|-",
    "\\|-",
    "//-",
    "\\\\-",
  ];
  const ARROW_LIST = [
    ["<<-->>", "<<-->>", false],
    ["<<->>", "<<->>", false],
    ["<<--", "--)", true],
    ["<<-", "-)", true],
    ["<-->", "<<-->>", false],
    ["<->", "<<->>", false],
    ["<--", "-->>", true],
    ["<-", "->>", true],
    ["-->>", "-->>", false],
    ["-->", "-->>", false],
    ["--x", "--x", false],
    ["--X", "--x", false],
    ["--)", "--)", false],
    ["->>", "->>", false],
    ["->", "->>", false],
    ["-x", "-x", false],
    ["-X", "-x", false],
    ["-)", "-)", false],
    ...HALF_ARROWS.map((arrow) => [arrow, arrow, false]),
  ];
  // An arrow with an angle bracket in it: a name cannot hold one, while
  // "-x" and "-)" can sit inside a hyphenated name ("Data-xfer").
  function pointed(token) {
    return token.includes(">") || token.includes("<");
  }
  // For each opening character, the arrows with and without an angle
  // bracket, longest first, so a search takes the longest arrow at the
  // first position that holds one.
  const ARROWS_BY_FIRST = new Map();
  for (const entry of [...ARROW_LIST].sort(
    (a, b) => b[0].length - a[0].length,
  )) {
    const lists = ARROWS_BY_FIRST.get(entry[0][0]) || [[], []];
    lists[pointed(entry[0]) ? 0 : 1].push(entry);
    ARROWS_BY_FIRST.set(entry[0][0], lists);
  }
  const ARROW_BY_TOKEN = new Map(ARROW_LIST.map((entry) => [entry[0], entry]));
  // SequenceDiagram.org's coloured arrows ("A-#red>B"): the colour, which
  // Mermaid cannot draw, is left out.
  const COLOURED_ARROW = /^(--?)#[A-Za-z0-9]{1,32}(>>|>|x|X|\))/;
  // SequenceDiagram.org's reversed lost messages ("Bx-A", "Bx--A").
  const REVERSED_LOST = /^x(--?)(?![-x>)|\\/])/i;

  const WEAK_HEADS = new Set(["x", "X", ")", "|", "\\", "/"]);

  // Whether an arrow of the class asked for can start at a "-": the
  // characters after its dashes say, so most positions need no comparison.
  function dashArrowAhead(head, at, strong) {
    const next = head[at + 1] === "-" ? head[at + 2] : head[at + 1];
    return strong
      ? next === ">" || next === "#"
      : WEAK_HEADS.has(next) || next === "#";
  }

  function arrowAt(head, at, strong) {
    const lists = ARROWS_BY_FIRST.get(head[at]);
    if (!lists) return null;
    if (head[at] === "-" && !dashArrowAhead(head, at, strong)) return null;
    if (
      head[at] === "-" &&
      (head[at + 1] === "#" || (head[at + 1] === "-" && head[at + 2] === "#"))
    ) {
      const coloured = COLOURED_ARROW.exec(head.slice(at, at + 40));
      const entry = coloured && ARROW_BY_TOKEN.get(coloured[1] + coloured[2]);
      if (entry && pointed(entry[0]) === strong)
        return { at, length: coloured[0].length, entry, coloured: true };
    }
    for (const entry of lists[strong ? 0 : 1])
      if (head.startsWith(entry[0], at))
        return { at, length: entry[0].length, entry, coloured: false };
    return null;
  }

  // The first arrow in a statement's head (the text before its first
  // colon), after its first character: an arrow with an angle bracket if
  // the head holds one, else "-x", "-)" or a half arrow, else a reversed
  // lost arrow.
  function findArrow(head, start) {
    for (const strong of [true, false])
      for (let at = start + 1; at < head.length; at += 1) {
        const found = arrowAt(head, at, strong);
        if (found) return found;
      }
    for (let at = head.indexOf("x", start + 1); at >= 0;) {
      const lost = REVERSED_LOST.exec(head.slice(at, at + 4));
      if (lost && at > start) {
        const token = `x${lost[1]}`;
        return {
          at,
          length: token.length,
          entry: [token, lost[1] === "--" ? "--x" : "-x", true],
          coloured: false,
        };
      }
      at = head.indexOf("x", at + 1);
    }
    return null;
  }

  // A delay "(n)" or a central connection "()" at the end of a name.
  function trailingMark(name) {
    const text = name.trimEnd();
    if (!text.endsWith(")")) return null;
    const open = text.lastIndexOf("(");
    if (open < 0 || !/^\d{0,6}$/.test(text.slice(open + 1, -1))) return null;
    return {
      name: text.slice(0, open),
      central: open === text.length - 2,
    };
  }

  // -- Pass 1: statements --------------------------------------------------

  const FRAGMENTS = new Map([
    ["loop", "loop"],
    ["alt", "alt"],
    ["opt", "opt"],
    ["par", "par"],
    ["par_over", "par_over"],
    ["critical", "critical"],
    ["break", "break"],
    ["rect", "rect"],
  ]);
  // SequenceDiagram.org's fragments Mermaid has no frame for, drawn as an
  // "opt" frame that names them.
  const APPROXIMATE_FRAGMENTS = new Set([
    "group",
    "seq",
    "strict",
    "neg",
    "ignore",
    "consider",
    "assert",
    "region",
    "expandable",
  ]);
  const SECTIONS = new Set(["else", "and", "option"]);
  const NOTE_WORDS = new Set([
    "note",
    "state",
    "ref",
    "box",
    "abox",
    "rbox",
    "aboxleft",
    "aboxright",
  ]);
  const PARTICIPANT_TYPES = new Map([
    ["participant", null],
    ["actor", "actor"],
    ["database", "database"],
    ["collections", "collections"],
    ["queue", "queue"],
    ["boundary", "boundary"],
    ["control", "control"],
    ["entity", "entity"],
    ["rparticipant", "rounded"],
    ["cloud", "cloud"],
  ]);
  // Layout and styling settings of the other products, which Mermaid takes
  // from MIDENA's configuration only.
  const SETTING_WORDS = new Set([
    "space",
    "autoactivation",
    "activecolor",
    "bottomparticipants",
    "entryspacing",
    "participantspacing",
    "fontfamily",
    "frame",
    "linear",
    "parallel",
    "serial",
    "style",
    "participantstyle",
    "notestyle",
    "messagestyle",
    "lifelinestyle",
    "fragmentstyle",
    "dividerstyle",
    "boxstyle",
    "referencestyle",
    "include",
  ]);
  // Mermaid's actor menus and properties: links MIDENA does not draw, and
  // "details", which reads an element of the page by its id.
  const LINK_WORDS = new Set([
    "link",
    "links",
    "properties",
    "details",
    "click",
  ]);
  const KEYWORD = /^([A-Za-z_]+)(?=$|[\s:#])/;
  const EXPANDABLE = /^expandable[+-]/i;
  const FRAGMENT_COLOUR = /\s*(#\S+)/y;
  const NOTE_HEAD = /^([A-Za-z]+)\s+(left\s+of|right\s+of|over)\s+(.*)$/i;
  const MULTILINE_END = /^end\s+(note|ref)\s*$/i;
  // A line that draws nothing: blank, a comment or the directive. Its line
  // is its place in the list.
  const BLANK = Object.freeze({ kind: "blank" });

  function noteStatement(line, indent, word, head, text, multiline) {
    const match = NOTE_HEAD.exec(head);
    if (!match) return null;
    const placement = match[2].toLowerCase().replace(/\s+/, " ");
    const names = match[3].split(",").map(unquote).filter(Boolean);
    if (!names.length) return null;
    const lower = word.toLowerCase();
    return {
      line,
      kind: "note",
      indent,
      word: lower,
      placement: lower === "state" || lower === "ref" ? "over" : placement,
      names,
      text,
      multiline,
    };
  }

  // A participant declaration's name part: `X`, `X as Shown`, `"Shown" as
  // X`, `X "Shown"`, `X@{ … } as Shown`, with a trailing "#colour" left out.
  function declarationNames(rest) {
    let text = rest.trim();
    let config = null;
    const configStart = text.indexOf("@{");
    if (configStart > 0) {
      const configEnd = text.lastIndexOf("}");
      if (configEnd > configStart) {
        config = text.slice(configStart, configEnd + 1);
        text =
          `${text.slice(0, configStart)} ${text.slice(configEnd + 1)}`.trim();
      }
    }
    let quotedFirst = false;
    let first = "";
    let after = text;
    if (text[0] === '"') {
      const close = text.indexOf('"', 1);
      if (close > 0) {
        quotedFirst = true;
        first = text.slice(1, close).trim();
        after = text.slice(close + 1);
      }
    }
    // Words, read once, to find "as" and the "#colour" styling.
    const words = [];
    const word = /\S+/g;
    let match;
    while ((match = word.exec(after)))
      words.push([match.index, match.index + match[0].length, match[0]]);
    let cut = after.length;
    let asWord = -1;
    for (let index = 0; index < words.length; index += 1) {
      const [start, , value] = words[index];
      if (value[0] === "#" && (quotedFirst || index > 0)) {
        cut = start;
        break;
      }
      if (
        asWord < 0 &&
        value.toLowerCase() === "as" &&
        (quotedFirst || index > 0)
      )
        asWord = index;
    }
    const styled = cut < after.length;
    if (asWord >= 0 && words[asWord][0] >= cut) asWord = -1;
    if (asWord >= 0) {
      const left = quotedFirst
        ? first
        : after.slice(0, words[asWord][0]).trim();
      const right = after.slice(words[asWord][1], cut).trim();
      const quotedRight = right.length > 1 && right[0] === '"';
      return {
        first: left,
        second: unquote(right),
        quotedFirst,
        quotedSecond: quotedRight,
        config,
        styled,
      };
    }
    if (quotedFirst) return { first, second: "", quotedFirst, config, styled };
    const name = after.slice(0, cut).trim();
    // SequenceDiagram.org's `participant p "Payment service"`.
    const quote = name.indexOf(' "');
    if (quote > 0 && name.endsWith('"') && name.length > quote + 3)
      return {
        first: name.slice(0, quote).trim(),
        second: name.slice(quote + 2, -1).trim(),
        nameFirst: true,
        config,
        styled,
      };
    return { first: name, second: "", config, styled };
  }

  function messageStatement(line, raw, indent, head, colon) {
    const found = findArrow(head, indent.length);
    if (!found) return null;
    const [token, arrow, swap] = found.entry;
    let left = head.slice(indent.length, found.at);
    let rest = head.slice(found.at + found.length);
    let delayed = false;
    let centralLeft = false;
    const leftMark = trailingMark(left);
    if (leftMark) {
      left = leftMark.name;
      centralLeft = leftMark.central;
      delayed = !leftMark.central;
    }
    let marker = "";
    let create = false;
    let centralRight = false;
    let at = 0;
    while (at < rest.length) {
      const ch = rest[at];
      if (ch === " " || ch === "\t") at += 1;
      else if (ch === "*" && !create) {
        create = true;
        at += 1;
      } else if ((ch === "+" || ch === "-") && !marker) {
        marker = ch;
        at += 1;
      } else if (rest.startsWith("()", at) && !centralRight) {
        centralRight = true;
        at += 2;
      } else if (ch === "(") {
        const close = rest.indexOf(")", at);
        if (
          close < 0 ||
          close - at > 7 ||
          !/^\d+$/.test(rest.slice(at + 1, close))
        )
          break;
        delayed = true;
        at = close + 1;
      } else break;
    }
    rest = rest.slice(at);
    const from = unquote(left);
    const to = unquote(rest);
    if (!from || !to) return null;
    return {
      line,
      kind: "message",
      indent,
      from: swap ? to : from,
      to: swap ? from : to,
      token,
      arrow,
      marker,
      create,
      centralLeft: swap ? centralRight : centralLeft,
      centralRight: swap ? centralLeft : centralRight,
      delayed,
      coloured: found.coloured,
      text: colon < 0 ? "" : raw.slice(colon + 1).trimStart(),
    };
  }

  function hexColour(word) {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(word);
    if (!hex) return word.startsWith("#") ? word.slice(1) : word;
    const digits = hex[1].length === 3 ? hex[1].replace(/./g, "$&$&") : hex[1];
    const channel = (index) => parseInt(digits.slice(index, index + 2), 16);
    // The form browsers serialise, which Mermaid compares against.
    return `rgb(${channel(0)}, ${channel(2)}, ${channel(4)})`;
  }

  // A statement for one source line, or for the multi-line note it opens.
  function readLine(line, raw, state) {
    const trimmed = raw.trim();
    if (!trimmed) return BLANK;
    if (trimmed[0] === "#" || trimmed[0] === "%" || trimmed.startsWith("//"))
      return BLANK;
    if (/^sequenceDiagram\s*$/i.test(trimmed)) return BLANK;
    const indent = raw.slice(0, raw.length - raw.trimStart().length);
    const colon = raw.indexOf(":");
    const head = colon < 0 ? raw : raw.slice(0, colon);
    const keyword = EXPANDABLE.test(trimmed)
      ? ["expandable", "expandable"]
      : KEYWORD.exec(trimmed);
    const word = keyword ? keyword[1].toLowerCase() : "";
    const afterWord = keyword ? trimmed.slice(keyword[1].length) : "";
    // A line with an arrow before its first colon is a message, even when
    // a participant's name starts with a keyword ("Loop Service->DB: q").
    const message = () => messageStatement(line, raw, indent, head, colon);
    if (NOTE_WORDS.has(word)) {
      const noteHead = colon < 0 ? trimmed : head.trim();
      const note = noteStatement(
        line,
        indent,
        keyword[1],
        noteHead,
        colon < 0 ? "" : raw.slice(colon + 1).trim(),
        colon < 0 && word !== "box",
      );
      if (note) {
        if (note.multiline) state.open = note;
        return note;
      }
    }
    if (word && colon >= 0) {
      const asMessage = message();
      if (asMessage) return asMessage;
    }
    if (word === "title") {
      const text = afterWord.replace(/^\s*:?/, "").trim();
      return text ? { line, kind: "title", text } : BLANK;
    }
    if (word === "participant" && afterWord.startsWith(":")) {
      const typed = /^:([A-Za-z]+)\s+(.*)$/.exec(afterWord);
      if (typed && PARTICIPANT_TYPES.has(typed[1].toLowerCase()))
        return declaration(line, raw, typed[1].toLowerCase(), typed[2]);
    }
    if (PARTICIPANT_TYPES.has(word) && /^\s/.test(afterWord))
      return declaration(line, raw, word, afterWord);
    if (word === "create") {
      const created = /^\s+(?:(participant|actor)\s+)?(.+)$/i.exec(afterWord);
      if (created) {
        const statement = declaration(
          line,
          raw,
          (created[1] || "participant").toLowerCase(),
          created[2],
        );
        statement.create = true;
        return statement;
      }
    }
    if (
      (word === "destroy" ||
        word === "destroyafter" ||
        word === "destroysilent") &&
      afterWord.trim()
    )
      return {
        line,
        kind: "destroy",
        indent,
        name: unquote(afterWord),
        silent: word === "destroysilent",
      };
    if (
      (word === "activate" ||
        word === "deactivate" ||
        word === "deactivateafter") &&
      afterWord.trim()
    ) {
      // SequenceDiagram.org's activation colour is left out.
      const name = afterWord.trim().split(/\s+#/)[0];
      return {
        line,
        kind: "activation",
        indent,
        name: unquote(name),
        deactivate: word !== "activate",
        after: word === "deactivateafter",
      };
    }
    if (word === "autonumber")
      return { line, kind: "autonumber", indent, text: afterWord.trim() };
    if (word === "end") {
      if (MULTILINE_END.test(trimmed))
        return {
          line,
          kind: "drop",
          severity: "warning",
          message: "This end closes no multi-line note or reference.",
        };
      return { line, kind: "end", indent };
    }
    if (FRAGMENTS.has(word) || APPROXIMATE_FRAGMENTS.has(word)) {
      // SequenceDiagram.org's fragment colours ("alt#yellow #white label")
      // are left out; a rect's colour is its label, and a "#" colour becomes
      // rgb(), since "#" starts a Mermaid comment.
      const colour = FRAGMENT_COLOUR;
      let end = /^[+-]/.test(afterWord) ? 1 : 0;
      let first = "";
      colour.lastIndex = end;
      for (let match; (match = colour.exec(afterWord)); end = colour.lastIndex)
        first = first || match[1];
      const rest = afterWord.slice(end).trim();
      const rect = word === "rect";
      return {
        line,
        kind: "fragment",
        indent,
        word,
        label: rect && first ? `${hexColour(first)} ${rest}`.trim() : rest,
        coloured: Boolean(first) && !rect,
      };
    }
    if (word === "option" && /^\s*\w+\s*=/.test(afterWord))
      return settingDrop(line);
    if (SECTIONS.has(word))
      return { line, kind: "section", indent, word, label: afterWord.trim() };
    if (word === "box" || word === "participantgroup") {
      // Mermaid reads a box's first word as its colour when it is one; a
      // "#" colour becomes rgb(), since "#" starts a Mermaid comment, and a
      // group without a colour gets "transparent" so its label stays whole.
      let label = afterWord.trim();
      let colour = "";
      const hex = /^#\S+/.exec(label);
      if (hex) {
        colour = hexColour(hex[0]);
        label = label.slice(hex[0].length).trim();
      } else if (word === "participantgroup") colour = "transparent";
      label = label.replace(/\*\*/g, "");
      return { line, kind: "box", indent, colour, label, word };
    }
    if (LINK_WORDS.has(word) && /^\s/.test(afterWord))
      return {
        line,
        kind: "drop",
        severity: "error",
        message:
          "Participant links, menus and properties are ignored, and MIDENA does not save them.",
      };
    if (SETTING_WORDS.has(word) && (!afterWord || /^[\s{]/.test(afterWord)))
      return settingDrop(line);
    if (trimmed === "}") return settingDrop(line);
    if (word === "acctitle" || word === "accdescr") {
      if (
        word === "accdescr" &&
        /^\s*\{/.test(afterWord) &&
        !afterWord.includes("}")
      )
        state.description = true;
      return { line, kind: "passthrough", text: raw };
    }
    if (!word || colon < 0) {
      const asMessage = message();
      if (asMessage) return asMessage;
    }
    if (
      trimmed.length > 3 &&
      trimmed.startsWith("==") &&
      trimmed.endsWith("==")
    )
      return {
        line,
        kind: "divider",
        indent,
        text: trimRun(trimmed, "=").trim(),
      };
    if (trimmed.startsWith("...")) {
      const text = trimRun(trimmed, ".").trim();
      return { line, kind: "divider", indent, text: text || "…", delay: true };
    }
    return { line, kind: "passthrough", text: raw };
  }

  // The text without the runs of `ch` at either end ("== x ==" is " x ").
  function trimRun(text, ch) {
    let start = 0;
    let end = text.length;
    while (start < end && text[start] === ch) start += 1;
    while (end > start && text[end - 1] === ch) end -= 1;
    return text.slice(start, end);
  }

  function settingDrop(line) {
    return {
      line,
      kind: "drop",
      severity: "info",
      message: "Layout and style settings are ignored: MIDENA sets the look.",
    };
  }

  function declaration(line, raw, word, rest) {
    return {
      line,
      kind: "declare",
      text: raw,
      word,
      ...declarationNames(rest),
      create: false,
    };
  }

  // Splits the source the way Mermaid does (it reads "\r" alone as a line
  // break too) and reads each line, gathering multi-line notes and
  // references and Mermaid's multi-line accessible description.
  function readSource(text) {
    const lines = text.split(/\r\n|\r|\n/);
    const statements = [];
    const state = { open: null, description: false };
    const frontMatter = readFrontMatter(lines, statements);
    for (let index = statements.length; index < lines.length; index += 1) {
      const raw = lines[index];
      const line = index + 1;
      if (state.description) {
        if (raw.includes("}")) state.description = false;
        statements.push({ line, kind: "passthrough", text: raw });
        continue;
      }
      if (state.open) {
        if (MULTILINE_END.test(raw.trim())) {
          state.open.closed = true;
          state.open = null;
        } else state.open.body.push(raw.trim());
        statements.push(BLANK);
        continue;
      }
      const statement = readLine(line, raw, state);
      if (statement.multiline) statement.body = [];
      statements.push(statement);
    }
    return { lines, statements, frontMatter };
  }

  // Front matter Mermaid would read as configuration: its title is kept,
  // and the rest is ignored. Its statements open the list.
  function readFrontMatter(lines, statements) {
    let first = 0;
    while (first < lines.length && !lines[first].trim()) first += 1;
    if (first >= lines.length || lines[first].trim() !== "---") return null;
    let close = first + 1;
    while (close < lines.length && lines[close].trim() !== "---") close += 1;
    if (close >= lines.length) return null;
    for (let index = 0; index <= close; index += 1) {
      const title = index > first && /^\s*title\s*:\s*(.+)$/.exec(lines[index]);
      statements.push(
        title
          ? { line: index + 1, kind: "title", text: unquote(title[1]) }
          : BLANK,
      );
    }
    return {
      line: first + 1,
      severity: "info",
      message: "Front matter settings are ignored: MIDENA sets the look.",
    };
  }

  // -- Participants ------------------------------------------------------

  function statementNames(statement) {
    if (statement.kind === "message") return [statement.from, statement.to];
    if (statement.kind === "note") return statement.names;
    if (statement.kind === "activation" || statement.kind === "destroy")
      return [statement.name];
    return [];
  }

  // Declarations name a participant two ways round: Mermaid writes
  // `participant L as Long name`, WebSequenceDiagrams `participant "Long
  // name" as L`. Quotes and spaces settle most; otherwise the name the rest
  // of the diagram uses is the participant's own.
  function resolveDeclaration(statement, used) {
    const { first, second } = statement;
    let ref = first;
    let shown = second || "";
    if (second && !statement.nameFirst) {
      const firstSpaced = /\s/.test(first);
      const secondSpaced = /\s/.test(second);
      const webOrder =
        statement.quotedFirst ||
        (!statement.quotedSecond &&
          (firstSpaced ||
            (!secondSpaced && used.has(second) && !used.has(first))));
      if (webOrder) {
        ref = second;
        shown = first;
      }
    }
    statement.ref = unquote(ref);
    statement.shown = shown && shown !== statement.ref ? shown : "";
  }

  function buildParticipants(statements) {
    const used = new Set();
    for (const statement of statements)
      for (const name of statementNames(statement)) used.add(name);
    const participants = new Map();
    const order = [];
    const register = (name, statement) => {
      let participant = participants.get(name);
      if (!participant) {
        participant = {
          ref: name,
          id: "",
          shown: "",
          word: "participant",
          config: null,
          line: statement.line,
          declared: false,
        };
        participants.set(name, participant);
        order.push(participant);
      }
      return participant;
    };
    for (const statement of statements) {
      if (statement.kind === "declare") {
        resolveDeclaration(statement, used);
        if (!statement.ref) {
          statement.kind = "passthrough";
          continue;
        }
        const participant = register(statement.ref, statement);
        if (!participant.declared) {
          participant.declared = true;
          participant.line = statement.line;
          participant.word = statement.word;
          participant.config = statement.config;
          participant.shown = statement.shown;
        }
      } else
        for (const name of statementNames(statement)) register(name, statement);
    }
    // Every name Mermaid would misread gets an identifier of its own, and
    // the name is shown as the participant's label.
    const taken = new Set(
      order.filter((p) => plainName(p.ref)).map((p) => p.ref),
    );
    let next = 1;
    for (const participant of order) {
      const type = PARTICIPANT_TYPES.get(participant.word);
      const needsWord =
        participant.shown ||
        participant.config ||
        (type && type !== "actor" && type !== "rounded" && type !== "cloud");
      if (
        plainName(participant.ref) &&
        !(needsWord && /\s/.test(participant.ref))
      )
        participant.id = participant.ref;
      else {
        while (taken.has(`P${next}`)) next += 1;
        participant.id = `P${next}`;
        taken.add(participant.id);
        if (!participant.shown) participant.shown = participant.ref;
      }
    }
    return { participants, order };
  }

  function declarationText(participant, statement, create) {
    const word = statement ? statement.word : participant.word;
    const shown = statement
      ? statement.shown ||
        (participant.id !== participant.ref ? participant.ref : "")
      : participant.shown;
    const config = statement ? statement.config : participant.config;
    const type = PARTICIPANT_TYPES.get(word);
    const keyword = type === "actor" ? "actor" : "participant";
    let text = `${create ? "create " : ""}${keyword} ${participant.id}`;
    if (config) text += passthroughText(config);
    else if (type && type !== "actor" && type !== "rounded" && type !== "cloud")
      text += `@{ "type": "${type}" }`;
    if (shown) text += ` as ${escapeText(shown)}`;
    return text;
  }

  // -- Pass 2: Mermaid text and its map -------------------------------------

  // Records Mermaid 12.3.0 keeps for a statement, in order: its drawn
  // messages, notes and fragments are tagged data-id="i<record>".
  function messageRecords(statement) {
    return (
      1 +
      (statement.marker ? 1 : 0) +
      (statement.centralLeft ? 1 : 0) +
      (statement.centralRight ? 1 : 0)
    );
  }

  const SECTION_FOR = new Map([
    ["alt", "else"],
    ["par", "and"],
    ["par_over", "and"],
    ["critical", "option"],
  ]);

  function convertSequence(sourceText) {
    const text = String(sourceText || "").trim()
      ? String(sourceText)
      : DEFAULT_SEQUENCE_SOURCE;
    const { statements, frontMatter } = readSource(text);
    const notices = [];
    // `code` names a notice the editor offers to fix ("markup").
    const notice = (line, severity, message, code) =>
      notices.push(
        code ? { line, severity, message, code } : { line, severity, message },
      );
    if (frontMatter) notices.push(frontMatter);
    const { participants, order } = buildParticipants(statements);

    // The next message after each statement, for `destroy` and `create`.
    const nextMessage = new Array(statements.length).fill(-1);
    for (let index = statements.length - 2; index >= 0; index -= 1)
      nextMessage[index] =
        statements[index + 1].kind === "message"
          ? index + 1
          : nextMessage[index + 1];

    // One Mermaid line for each source line, in order, and the lines added
    // before some of them: declarations, creations and moved destructions.
    const texts = ["sequenceDiagram"];
    const textLines = [0];
    const before = new Map();
    const mapStatements = [];
    const records = [];
    const seen = new Set();
    const seenOrder = [];
    const usedBeyondDeclaration = new Set();
    const declarationEntry = new Map();
    const lastMessage = new Map();
    const activations = new Map();
    const stack = [];

    const emit = (text, line) => {
      texts.push(text);
      textLines.push(line);
      return texts.length - 1;
    };
    const prepend = (entry, text, line) => {
      const list = before.get(entry);
      if (list) list.push(text, line);
      else before.set(entry, [text, line]);
    };
    const addStatement = (statement, kind, count, extra) => {
      const mapped = {
        index: mapStatements.length,
        sourceLine: statement.line,
        kind,
        firstRecord: count ? records.length : -1,
        recordCount: count,
      };
      if (extra) Object.assign(mapped, extra);
      for (let n = 0; n < count; n += 1) records.push(mapped.index);
      mapStatements.push(mapped);
      return mapped;
    };
    const see = (participant) => {
      if (seen.has(participant.id)) return;
      seen.add(participant.id);
      seenOrder.push(participant);
    };
    // Declarations a statement's new participants need before it, in the
    // order Mermaid would add them, when any of them has an identifier or
    // label of its own.
    const declareNew = (list, line, skip) => {
      const fresh = list.filter(
        (participant, at) =>
          participant !== skip &&
          !seen.has(participant.id) &&
          list.indexOf(participant) === at,
      );
      if (
        !fresh.some(
          (p) =>
            p.id !== p.ref ||
            p.shown ||
            p.config ||
            PARTICIPANT_TYPES.get(p.word),
        )
      )
        return [];
      return fresh.map((participant) => ({
        text: declarationText(participant, null, false),
        line,
      }));
    };
    const withBefore = (entry, items) => {
      for (const item of items) prepend(entry, item.text, item.line);
    };

    for (let index = 0; index < statements.length; index += 1) {
      const statement = statements[index];
      const line = index + 1;
      switch (statement.kind) {
        case "blank":
          emit("", line);
          break;
        case "drop":
          notice(line, statement.severity, statement.message);
          emit("", line);
          break;
        case "passthrough":
          emit(passthroughText(statement.text), line);
          break;
        case "title":
          emit(`title ${escapeText(statement.text)}`, line);
          addStatement(statement, "title", 0);
          break;
        case "declare": {
          const participant = participants.get(statement.ref);
          if (statement.create) {
            const next = nextMessage[index];
            const target =
              next >= 0 &&
              participants.get(statements[next].to) === participant;
            if (seen.has(participant.id)) {
              notice(
                line,
                "info",
                `${participant.ref} is already in the diagram, so it is shown from the start.`,
              );
              emit("", line);
              break;
            }
            if (!target)
              notice(
                line,
                "info",
                `${participant.ref} is drawn from the start: Mermaid creates a participant only with the message to it that follows.`,
              );
            emit(declarationText(participant, statement, target), line);
          } else {
            if (
              PARTICIPANT_TYPES.get(statement.word) === "cloud" ||
              PARTICIPANT_TYPES.get(statement.word) === "rounded"
            )
              notice(line, "info", "This participant is drawn as a plain box.");
            if (statement.styled)
              notice(line, "info", "Participant colours are ignored.");
            const entry = emit(
              declarationText(participant, statement, false),
              line,
            );
            if (!seen.has(participant.id))
              declarationEntry.set(participant.id, { entry, statement });
          }
          see(participant);
          addStatement(statement, "participant", 0, {
            participant: participant.id,
          });
          break;
        }
        case "message": {
          const from = participants.get(statement.from);
          const to = participants.get(statement.to);
          let creating = false;
          let createLine = "";
          if (statement.create) {
            const declared = declarationEntry.get(to.id);
            if (!seen.has(to.id)) {
              creating = true;
              createLine = declarationText(to, null, true);
            } else if (declared && !usedBeyondDeclaration.has(to.id)) {
              // Declared at the top, as SequenceDiagram.org allows: the
              // declaration moves down to the message that creates it.
              texts[declared.entry] = "";
              creating = true;
              createLine = declarationText(to, declared.statement, true);
            } else
              notice(
                line,
                "info",
                `${to.ref} is already in the diagram, so it is shown from the start.`,
              );
          }
          let marker = statement.marker;
          if (marker === "-") {
            const count = activations.get(from.id) || 0;
            if (count < 1) {
              notice(
                line,
                "warning",
                `${from.ref} is not active here, so the deactivation is left out.`,
              );
              marker = "";
            } else activations.set(from.id, count - 1);
          } else if (marker === "+")
            activations.set(to.id, (activations.get(to.id) || 0) + 1);
          if (statement.delayed)
            notice(line, "info", "Delayed messages are drawn straight.");
          if (statement.coloured)
            notice(line, "info", "Message colours are ignored.");
          const entry = emit(
            `${statement.indent}${from.id}${statement.centralLeft ? "()" : ""}${statement.arrow}${marker}${statement.centralRight ? "()" : ""}${to.id}: ${escapeText(statement.text)}`,
            line,
          );
          withBefore(entry, declareNew([from, to], line, creating ? to : null));
          if (creating) prepend(entry, createLine, line);
          see(from);
          see(to);
          usedBeyondDeclaration.add(from.id);
          usedBeyondDeclaration.add(to.id);
          lastMessage.set(from.id, entry);
          lastMessage.set(to.id, entry);
          addStatement(
            statement,
            "message",
            messageRecords({ ...statement, marker }),
            {
              from: from.id,
              to: to.id,
            },
          );
          break;
        }
        case "note": {
          let list = statement.names.map((name) => participants.get(name));
          if (statement.placement === "over" && list.length > 2) {
            notice(
              line,
              "info",
              "A note spans its first and last participants.",
            );
            list = [list[0], list[list.length - 1]];
          } else if (statement.placement !== "over" && list.length > 1) {
            notice(
              line,
              "info",
              "A note beside participants stands beside the first.",
            );
            list = [list[0]];
          }
          if (statement.word !== "note")
            notice(line, "info", "This is drawn as a note.");
          if (statement.multiline && !statement.closed)
            notice(
              line,
              "warning",
              "This note has no end note line, so it runs to the end of the source.",
            );
          const body = statement.multiline
            ? statement.body.map(escapeText).join("<br/>")
            : escapeText(statement.text);
          const prefix = statement.word === "ref" ? "ref: " : "";
          const placement =
            statement.placement === "over" ? "over" : statement.placement;
          const entry = emit(
            `${statement.indent}note ${placement} ${list.map((p) => p.id).join(",")}: ${prefix}${body}`,
            line,
          );
          withBefore(entry, declareNew(list, line, null));
          for (const participant of list) {
            see(participant);
            usedBeyondDeclaration.add(participant.id);
          }
          addStatement(statement, "note", 1, {
            participants: list.map((p) => p.id),
          });
          break;
        }
        case "activation": {
          const participant = participants.get(statement.name);
          const count = activations.get(participant.id) || 0;
          if (statement.deactivate && count < 1) {
            notice(
              line,
              "warning",
              `${participant.ref} is not active here, so the deactivation is left out.`,
            );
            emit("", line);
            break;
          }
          if (statement.after)
            notice(line, "info", "The activation ends at this point.");
          activations.set(
            participant.id,
            count + (statement.deactivate ? -1 : 1),
          );
          const entry = emit(
            `${statement.indent}${statement.deactivate ? "deactivate" : "activate"} ${participant.id}`,
            line,
          );
          withBefore(entry, declareNew([participant], line, null));
          usedBeyondDeclaration.add(participant.id);
          addStatement(statement, "activation", 1, {
            participant: participant.id,
          });
          break;
        }
        case "destroy": {
          const participant = participants.get(statement.name);
          if (statement.silent) {
            notice(line, "info", "A silent destruction is left out.");
            emit("", line);
            break;
          }
          const next = nextMessage[index];
          const nextInvolves =
            next >= 0 &&
            (statements[next].from === statement.name ||
              statements[next].to === statement.name);
          const destroyText = `destroy ${participant.id}`;
          if (nextInvolves) emit(`${statement.indent}${destroyText}`, line);
          else if (lastMessage.has(participant.id)) {
            // WebSequenceDiagrams and SequenceDiagram.org destroy at the
            // previous message; Mermaid's destroy precedes the message.
            prepend(lastMessage.get(participant.id), destroyText, line);
            emit("", line);
          } else {
            notice(
              line,
              "warning",
              `${participant.ref} has no message to end with, so the destruction is left out.`,
            );
            emit("", line);
            break;
          }
          addStatement(statement, "destroy", 0, {
            participant: participant.id,
          });
          break;
        }
        case "autonumber": {
          const value = statement.text;
          const valid = /^(?:off|\d{1,9}(?:\s+\d{1,9})?)?$/i.test(value);
          if (!valid) {
            notice(
              line,
              "warning",
              "autonumber takes a start, a start and step, or off.",
            );
            emit("", line);
            break;
          }
          emit(
            `${statement.indent}autonumber${value ? ` ${value.replace(/\s+/g, " ")}` : ""}`,
            line,
          );
          addStatement(statement, "autonumber", 1);
          break;
        }
        case "fragment": {
          let word = FRAGMENTS.get(statement.word);
          let label = statement.label;
          if (!word) {
            notice(
              line,
              "info",
              `Mermaid has no ${statement.word} frame, so it is drawn as an opt frame.`,
            );
            word = "opt";
            label =
              statement.word === "group"
                ? label
                : `${statement.word}${label ? `: ${label}` : ""}`;
          }
          if (statement.coloured)
            notice(line, "info", "Block colours are ignored.");
          emit(
            `${statement.indent}${word}${label ? ` ${escapeText(label)}` : ""}`,
            line,
          );
          const mapped = addStatement(statement, "fragment", 1, {
            part: "start",
            word,
          });
          stack.push({ word, line, statement: mapped, box: false });
          break;
        }
        case "section": {
          const open = stack.length ? stack[stack.length - 1] : null;
          if (!open || open.box) {
            notice(
              line,
              "warning",
              `This ${statement.word} is outside any alt, par or critical block, so it is left out.`,
            );
            emit("", line);
            break;
          }
          const label = statement.label
            ? ` ${escapeText(statement.label)}`
            : "";
          const section = SECTION_FOR.get(open.word);
          if (section) {
            emit(`${statement.indent}${section}${label}`, line);
            addStatement(statement, "fragment", 1, {
              part: section,
              opener: open.statement.index,
            });
          } else {
            // Mermaid's loop, opt, break and rect have one section: the
            // frame closes and a new one opens for the rest.
            notice(
              line,
              "info",
              `Mermaid's ${open.word} has one section, so a second frame follows.`,
            );
            const entry = emit(
              `${statement.indent}${open.word}${open.word === "rect" ? "" : label}`,
              line,
            );
            prepend(entry, `${statement.indent}end`, line);
            addStatement(statement, "fragment", 2, {
              part: "else",
              opener: open.statement.index,
            });
          }
          break;
        }
        case "end": {
          const open = stack.pop();
          if (!open) {
            notice(
              line,
              "warning",
              "This end closes no block, so it is left out.",
            );
            emit("", line);
            break;
          }
          if (open.flattened) {
            emit("", line);
            break;
          }
          emit(`${statement.indent}end`, line);
          addStatement(
            statement,
            open.box ? "box" : "fragment",
            open.box ? 0 : 1,
            {
              part: "end",
              opener: open.statement.index,
            },
          );
          break;
        }
        case "box": {
          if (stack.length) {
            notice(
              line,
              "info",
              "Mermaid draws participant groups only outside other groups and blocks, so this group is left out.",
            );
            emit("", line);
            stack.push({
              word: "box",
              line,
              statement: null,
              box: true,
              flattened: true,
            });
            break;
          }
          if (statement.word === "participantgroup")
            notice(
              line,
              "info",
              "This participant group is drawn as a Mermaid box.",
            );
          const label = statement.label ? escapeText(statement.label) : "";
          const colour =
            label || statement.colour !== "transparent" ? statement.colour : "";
          emit(
            `${statement.indent}box${colour ? ` ${colour}` : ""}${label ? ` ${label}` : ""}`,
            line,
          );
          const mapped = addStatement(statement, "box", 0, { part: "start" });
          stack.push({ word: "box", line, statement: mapped, box: true });
          break;
        }
        case "divider": {
          // Mermaid has no divider: a note spans the participants so far.
          const first = seenOrder[0] || order[0];
          const last = seenOrder[seenOrder.length - 1] || first;
          if (!first) {
            notice(
              line,
              "info",
              "A divider before any participant is left out.",
            );
            emit("", line);
            break;
          }
          notice(
            line,
            "info",
            statement.delay
              ? "A delay is drawn as a note across the participants."
              : "A divider is drawn as a note across the participants.",
          );
          const span = first === last ? first.id : `${first.id},${last.id}`;
          const entry = emit(
            `${statement.indent}note over ${span}: ${escapeText(statement.text)}`,
            line,
          );
          withBefore(entry, declareNew([first], line, null));
          see(first);
          addStatement(statement, "divider", 1, {
            participants: first === last ? [first.id] : [first.id, last.id],
          });
          break;
        }
      }
    }
    // Blocks the source leaves open close at its end.
    while (stack.length) {
      const open = stack.pop();
      if (open.flattened) continue;
      notice(
        open.line,
        "warning",
        `This ${open.word} has no end, so it closes at the end of the source.`,
      );
      emit("end", open.line);
      if (!open.box)
        addStatement({ line: open.line }, "fragment", 1, {
          part: "end",
          opener: open.statement.index,
        });
    }

    const lines = [];
    const out = [];
    for (let entry = 0; entry < texts.length; entry += 1) {
      const added = before.get(entry);
      if (added)
        for (let at = 0; at < added.length; at += 2) {
          out.push(added[at]);
          lines.push(added[at + 1]);
        }
      out.push(texts[entry]);
      lines.push(textLines[entry]);
    }
    saveNotices(text, notice);
    notices.sort((a, b) => a.line - b.line);
    return buildMap(
      out.join("\n"),
      lines,
      mapStatements,
      records,
      order,
      notices,
    );
  }

  // The line (counted from 1) that the character at `at` is on.
  function lineAt(text, at) {
    let line = 1;
    for (
      let scan = text.indexOf("\n");
      scan >= 0 && scan < at;
      scan = text.indexOf("\n", scan + 1)
    )
      line += 1;
    return line;
  }

  // What the server refuses to save, said on its line: what a browser could
  // read as a tag ("<" followed by a letter, "/" or "!", with a ">" anywhere
  // after it) and Mermaid's configuration directives.
  function saveNotices(text, notice) {
    const lastClose = text.lastIndexOf(">");
    for (
      let at = text.indexOf("<");
      at >= 0 && at + 2 <= lastClose;
      at = text.indexOf("<", at + 1)
    ) {
      if (!/[A-Za-z/!]/.test(text[at + 1])) continue;
      notice(
        lineAt(text, at),
        "error",
        "Text such as <<create>> reads as markup, and MIDENA does not save it: write «create» instead.",
        "markup",
      );
      break;
    }
    const directive = text.indexOf("%%{");
    if (directive >= 0)
      notice(
        lineAt(text, directive),
        "error",
        "Configuration directives are ignored, and MIDENA does not save them.",
      );
  }

  function buildMap(text, lines, statements, records, order, notices) {
    const byId = new Map(
      order.map((participant) => [
        participant.id,
        Object.freeze({
          kind: "participant",
          id: participant.id,
          name: participant.ref,
          sourceLine: participant.line,
        }),
      ]),
    );
    const lastSourceLine = lines.reduce((max, line) => Math.max(max, line), 0);
    return {
      kind: "sequence",
      text,
      lines,
      statements,
      records,
      participants: [...byId.values()],
      notices,
      // The source line a Mermaid line (counted from 1) comes from, or null
      // for the directive line MIDENA adds.
      lineOf(mermaidLine) {
        const index = Number(mermaidLine) - 1;
        if (!Number.isInteger(index) || index < 0) return null;
        if (index >= lines.length) return lastSourceLine || null;
        return lines[index] || null;
      },
      statementForRecord(record) {
        const index = records[record];
        return index === undefined ? null : statements[index];
      },
      participant(id) {
        return byId.get(String(id)) || null;
      },
    };
  }

  function sequenceToMermaidWithMap(source) {
    return convertSequence(source);
  }

  function sequenceToMermaid(source) {
    return convertSequence(source).text;
  }

  // -- Errors --------------------------------------------------------------

  const MAX_QUOTED_LINE = 120;

  function quotedLine(text) {
    const line = String(text || "").trim();
    return line.length > MAX_QUOTED_LINE
      ? `${line.slice(0, MAX_QUOTED_LINE)}…`
      : line;
  }

  // The Mermaid line a parse or lexical error is on, as its message says
  // (Mermaid's own checks after parsing name no line).
  function mermaidErrorLine(error) {
    const message = String((error && error.message) || error || "");
    const reported = /^(?:Parse|Lexical) error on line (\d{1,9})\b/.exec(
      message,
    );
    if (!reported) return null;
    return Number(reported[1]);
  }

  // What the editor shows for an error from Mermaid: the user's own line
  // number and text, never Mermaid's converted text.
  function describeMermaidError(error, map, source) {
    const sourceLines = String(source || "").split(/\r\n|\r|\n/);
    const mermaidLine = mermaidErrorLine(error);
    const line = mermaidLine === null ? null : map.lineOf(mermaidLine);
    if (line) {
      const text = sourceLines[line - 1] || "";
      return {
        line,
        text,
        message: `Line ${line}: Mermaid cannot read "${quotedLine(text)}".`,
      };
    }
    if (map.kind === "flowchart")
      return {
        line: null,
        text: "",
        message:
          "Mermaid cannot draw this flowchart. Check the nodes, connections and subgraphs.",
      };
    // Mermaid's own checks name a participant by its identifier and carry
    // no usable line.
    const message = String((error && error.message) || "");
    const inactive =
      /inactivate an inactive participant \(([^)\n]{0,200})\)/.exec(message);
    if (inactive) {
      const participant = map.participant(inactive[1]);
      const name = participant ? participant.name : inactive[1];
      return {
        line: participant ? participant.sourceLine : null,
        text: "",
        message: `Mermaid cannot draw this diagram: ${quotedLine(name)} is deactivated while it is not active.`,
      };
    }
    return {
      line: null,
      text: "",
      message:
        "Mermaid cannot draw this diagram. Check the participants, activations and blocks.",
    };
  }

  // -- Drawn elements --------------------------------------------------------

  // Mermaid 12.3.0 tags what it draws (and MIDENA's and MOSP's SVG cleaning
  // keep data-* attributes):
  //   data-et="message"            the arrow (a line or path), data-id="i<n>",
  //                                data-from and data-to the identifiers;
  //                                its text is the "messageText" elements
  //                                drawn just before it
  //   data-et="note"               the note's group, data-id="i<n>"
  //   data-et="control-structure"  a loop, alt, opt, par, critical or break
  //                                frame, data-id="i<n>" of its end
  //   data-et="participant"        a participant's top box, data-id its
  //   data-et="life-line"          identifier (P<n> for a name MIDENA gives
  //                                one), and its lifeline; the boxes at the
  //                                foot carry no tag
  // where n counts Mermaid's records: one for each message, note,
  // activation, autonumber and fragment line (rect included, box and
  // declarations not), and one more for each activation marker and central
  // connection on a message. Values are compared as strings, never used in
  // a selector or as markup.
  function statementForRenderedElement(element, map) {
    if (!element || typeof element.closest !== "function" || !map) return null;
    let tagged = element.closest("[data-et]");
    if (!tagged) {
      const text = element.closest("text");
      if (
        !text ||
        !/(?:^|\s)messageText(?:\s|$)/.test(text.getAttribute("class") || "")
      )
        return null;
      tagged = text.nextElementSibling;
      while (tagged && !tagged.hasAttribute("data-et"))
        tagged = tagged.nextElementSibling;
      if (!tagged || tagged.getAttribute("data-et") !== "message") return null;
    }
    const kind = tagged.getAttribute("data-et");
    const id = tagged.getAttribute("data-id") || "";
    if (kind === "participant" || kind === "life-line")
      return map.participant(id);
    const record = /^i(\d{1,9})$/.exec(id);
    if (!record) return null;
    const statement = map.statementForRecord(Number(record[1]));
    if (!statement) return null;
    if (kind === "control-structure" && statement.opener !== undefined)
      return map.statements[statement.opener];
    return statement;
  }

  // -- Snippets and help ----------------------------------------------------

  // Where the cursor goes after a snippet is inserted.
  const SNIPPET_CURSOR = "$0";

  const SEQUENCE_SNIPPETS = Object.freeze(
    [
      [
        "participant",
        "Participant",
        "participant $0",
        "Declares a participant; declarations set the column order.",
      ],
      [
        "participant-alias",
        "Participant with a label",
        'participant "$0" as P',
        "Declares a participant with a long label and a short name to write.",
      ],
      [
        "actor",
        "Actor",
        "actor $0",
        "Declares a participant drawn as a person.",
      ],
      [
        "message",
        "Message",
        "A->B: $0",
        "A solid arrow with a filled head: a call or request.",
      ],
      [
        "async-message",
        "Asynchronous message",
        "A-)B: $0",
        "A solid arrow with an open head: sent without waiting.",
      ],
      ["reply", "Reply", "B-->A: $0", "A dashed arrow: a reply or return."],
      [
        "self-message",
        "Self message",
        "A->A: $0",
        "A message from a participant to itself.",
      ],
      [
        "lost-message",
        "Lost message",
        "A-xB: $0",
        "A message that ends in a cross.",
      ],
      [
        "create",
        "Create participant",
        "A->*B: $0",
        "A message that creates its target participant.",
      ],
      [
        "destroy",
        "Destroy participant",
        "destroy $0",
        "Ends a participant's lifeline at its last message.",
      ],
      [
        "note-left",
        "Note on the left",
        "note left of A: $0",
        "A note to the left of a participant.",
      ],
      [
        "note-right",
        "Note on the right",
        "note right of A: $0",
        "A note to the right of a participant.",
      ],
      [
        "note-over",
        "Note over",
        "note over A,B: $0",
        "A note across one or two participants.",
      ],
      [
        "note-multiline",
        "Multi-line note",
        "note over A\n$0\nend note",
        "A note written over several lines.",
      ],
      [
        "alt",
        "Alternatives",
        "alt $0\n  A->B: \nelse otherwise\n  A->B: \nend",
        "Alternative paths, each with a condition.",
      ],
      [
        "opt",
        "Optional",
        "opt $0\n  A->B: \nend",
        "A path taken only when its condition holds.",
      ],
      ["loop", "Loop", "loop $0\n  A->B: \nend", "Messages that repeat."],
      [
        "par",
        "Parallel",
        "par $0\n  A->B: \nand\n  A->C: \nend",
        "Paths that run at the same time.",
      ],
      [
        "critical",
        "Critical region",
        "critical $0\n  A->B: \noption failure\n  A->C: \nend",
        "Messages that must happen together, with their failure paths.",
      ],
      [
        "break",
        "Break",
        "break $0\n  A->B: \nend",
        "Messages that end the sequence when they happen.",
      ],
      [
        "activate",
        "Activate",
        "activate $0",
        "Starts a participant's activation bar.",
      ],
      [
        "deactivate",
        "Deactivate",
        "deactivate $0",
        "Ends a participant's activation bar.",
      ],
      [
        "autonumber",
        "Number messages",
        "autonumber$0",
        "Numbers each message that follows.",
      ],
      ["title", "Title", "title $0", "The diagram's title."],
      [
        "divider",
        "Divider",
        "== $0 ==",
        "A labelled line across the participants.",
      ],
      ["comment", "Comment", "# $0", "A line that is not drawn."],
    ].map(([id, label, insert, description]) =>
      Object.freeze({ id, label, insert, description }),
    ),
  );

  // The snippet's text with the cursor marker taken out, and where the
  // cursor goes.
  function expandSnippet(snippet) {
    const insert = String((snippet && snippet.insert) || "");
    const cursor = insert.indexOf(SNIPPET_CURSOR);
    return cursor < 0
      ? { text: insert, cursor: insert.length }
      : {
          text:
            insert.slice(0, cursor) +
            insert.slice(cursor + SNIPPET_CURSOR.length),
          cursor,
        };
  }

  const SEQUENCE_HELP = Object.freeze({
    title: "Sequence diagram syntax",
    sections: Object.freeze(
      [
        [
          "Drawn as written",
          [
            'Participants: participant A, actor A, participant "Long name" as A, participant A as Long name, participant:database A, database A, boundary, control, entity, collections, queue.',
            "Messages: A->B (call), A-->B (reply), A-)B and A--)B (asynchronous), A-xB and A--xB (lost), A<->B (both ways), A->A (self). B<-A, B<--A, B<<-A and B<<--A point the other way. Mermaid's own arrows work too, and its ->> and -->> keep their filled heads.",
            "A->+B activates B, B-->-A deactivates B; A->*B creates B. activate A and deactivate A do the same on their own line.",
            "Notes: note left of A: text, note right of A: text, note over A,B: text, and note over A … end note over several lines. \\n starts a new line.",
            "Blocks: alt/else, opt, loop, par/and, critical/option and break, each closed by end, with a label after the keyword.",
            "title, autonumber (with a start, a step, or off), and comments starting with #, // or %%.",
            "A line with an arrow before its first colon is a message, so a participant may be called Loop Service or Title Desk; such a message needs its colon.",
          ],
        ],
        [
          "Drawn approximately",
          [
            "== text == dividers and ... delays: a note across the participants so far.",
            "ref over A,B, state over A and SequenceDiagram.org's note boxes: notes.",
            "group, seq, strict, neg, ignore, consider, assert, region and expandable: an opt frame naming them.",
            "else inside loop, opt or break: the frame closes and another opens.",
            "participantgroup: a Mermaid box; nested groups join the outer one.",
            "destroy after a message: the participant ends at its last message.",
            "Delayed messages A->(2)B: a straight arrow. Cloud and rounded participants: a plain box.",
            "A deactivation of a participant that is not active, an end with no block, and a block with no end: left out or closed at the end, with a warning.",
          ],
        ],
        [
          "Not drawn",
          [
            "Colours and styles on participants, messages and activations, and layout settings such as space, entryspacing and fontfamily.",
            "Found and lost messages from the diagram's edge ([->A, A->]) draw a participant named [ or ].",
            "Configuration directives (%%{ … }%%) and participant links, menus and properties: ignored, and refused when saved. Front matter settings: ignored, apart from its title.",
            "Markup such as <<create>>, and any < followed by a letter with a > later in the source: refused when saved. Write «create», or a space after the <.",
          ],
        ],
      ].map(([heading, items]) =>
        Object.freeze({ heading, items: Object.freeze(items) }),
      ),
    ),
  });

  function flowchartToMermaid(source) {
    const text = String(source || "").trim();
    if (!text) return DEFAULT_FLOWCHART_SOURCE;
    return FLOWCHART_DIRECTIVE.test(text) ? text : `flowchart LR\n${text}`;
  }

  // The lines of `text` (counted from 1) that Mermaid 12.3.0 still holds
  // when it parses, in order: before parsing it drops front matter and the
  // blank lines after it, then each comment line ("%%" and at least one
  // character, not a directive) with the blank lines just before it, then
  // blank lines at the start. Its error lines count what is left. A
  // directive is removed and leaves its line blank.
  function linesMermaidParses(text) {
    const lines = text.split("\n");
    let at = 0;
    if (/^-{3}[ \t]*$/.test(lines[0])) {
      let close = 1;
      while (close < lines.length && !/^-{3}[ \t]*$/.test(lines[close]))
        close += 1;
      if (close < lines.length) {
        at = close + 1;
        while (at < lines.length && !lines[at].trim()) at += 1;
      }
    }
    const kept = [];
    let blankFrom = -1;
    for (; at < lines.length; at += 1) {
      const trimmed = lines[at].trim();
      if (!trimmed || trimmed.startsWith("%%{")) {
        if (blankFrom < 0) blankFrom = kept.length;
        kept.push(at + 1);
      } else if (trimmed.startsWith("%%") && trimmed.length > 2) {
        if (blankFrom >= 0) kept.length = blankFrom;
        blankFrom = -1;
      } else {
        blankFrom = -1;
        kept.push(at + 1);
      }
    }
    let first = 0;
    while (first < kept.length && !lines[kept[first] - 1].trim()) first += 1;
    return kept.slice(first);
  }

  // The flowchart Mermaid draws and the source line each line Mermaid
  // reports comes from: the source loses its blank lines at either end and
  // may gain a directive line.
  function flowchartToMermaidWithMap(source) {
    const raw = String(source || "").replace(/\r\n?/g, "\n");
    const text = flowchartToMermaid(raw);
    const trimmedStart = raw.length - raw.trimStart().length;
    let skipped = 0;
    for (
      let at = raw.indexOf("\n");
      at >= 0 && at < trimmedStart;
      at = raw.indexOf("\n", at + 1)
    )
      skipped += 1;
    const added = !raw.trim() ? null : FLOWCHART_DIRECTIVE.test(raw) ? 0 : 1;
    const parsed = added === null ? [] : linesMermaidParses(text);
    return {
      kind: "flowchart",
      text,
      notices: [],
      lineOf(mermaidLine) {
        const index = Number(mermaidLine) - 1;
        if (!Number.isInteger(index) || index < 0 || !parsed.length)
          return null;
        const line = parsed[Math.min(index, parsed.length - 1)] - added;
        return line < 1 ? null : line + skipped;
      },
    };
  }

  // -- Editing a label in place ---------------------------------------------

  // Where a drawn message, note or participant's label is written in the
  // source, as `statementForRenderedElement` names it: { line, from, to,
  // text, prefix, kind, ref } with `from` and `to` offsets into the source,
  // or null when it is written another way (a note over several lines, a
  // styled declaration).
  function labelSite(source, target) {
    if (!target || typeof target !== "object") return null;
    const text = String(source || "");
    const starts = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
      starts.push(at + 1);
    const lineNo = Number(target.sourceLine);
    if (!Number.isInteger(lineNo) || lineNo < 1 || lineNo > starts.length)
      return null;
    const start = starts[lineNo - 1];
    const end = lineNo < starts.length ? starts[lineNo] - 1 : text.length;
    const raw = text.slice(start, end);
    const { statements } = readSource(text);
    const { participants } = buildParticipants(statements);
    const statement = statements[lineNo - 1];
    if (!statement) return null;
    if (
      (target.kind === "message" && statement.kind === "message") ||
      (target.kind === "note" && statement.kind === "note")
    ) {
      if (statement.multiline) return null;
      const colon = raw.indexOf(":");
      if (colon < 0)
        return {
          kind: target.kind,
          from: end,
          to: end,
          text: "",
          prefix: ": ",
        };
      return {
        kind: target.kind,
        from: start + colon + 1,
        to: end,
        text: raw.slice(colon + 1).trim(),
        prefix: " ",
      };
    }
    if (target.kind !== "participant") return null;
    const indent = raw.slice(0, raw.length - raw.trimStart().length);
    if (statement.kind === "declare" && statement.ref === target.name) {
      if (statement.styled || statement.create) return null;
      // The keyword part as written ("participant", "participant:database",
      // "actor"), kept; the names after it are written afresh.
      const keyword = /^[A-Za-z]+(?::[A-Za-z]+)?[ \t]+/.exec(raw.trimStart());
      if (!keyword) return null;
      return {
        kind: "participant",
        from: start,
        to: end,
        text: statement.shown || statement.ref,
        prefix: `${indent}${keyword[0]}`,
        suffix: ` as ${statement.ref}${statement.config || ""}`,
      };
    }
    // A participant no line declares is declared just before its first
    // use, after any other participant that line uses first, which keeps
    // the order.
    let lead = "";
    for (const name of statementNames(statement)) {
      if (name === target.name) break;
      const other = participants.get(name);
      if (other && !other.declared && other.line === lineNo)
        lead += `${indent}participant ${name}\n`;
    }
    return {
      kind: "participant",
      from: start,
      to: start,
      text: target.name,
      prefix: `${lead}${indent}participant `,
      suffix: ` as ${target.name}\n`,
    };
  }

  // The label as the source writes it, for an editor to offer.
  function sequenceLabel(source, target) {
    const site = labelSite(source, target);
    return site ? site.text : null;
  }

  // A label written for its place, so that it stays text: it stays on its
  // line ("\n" is Mermaid's line break), "<" that could read as markup and
  // a directive's "%%{" are entity codes the drawing shows as typed, and
  // "<<x>>" becomes «x». A participant's label is also kept from closing
  // its quotes or reading as a message, a colour or settings.
  function escapeLabel(label, kind) {
    let text = replaceStereotypes(
      String(label ?? "")
        .replace(/\r\n|\r|\n/g, "\\n")
        .replace(/[\u0000-\u001f\u007f]/g, ""),
    )
      .trim()
      .split("%%{")
      .join("%%#123;")
      .replace(/<(?=[A-Za-z/!])/g, "#lt;");
    if (kind === "participant")
      text = text
        .replace(/"/g, "#quot;")
        .replace(/:/g, "#58;")
        .replace(/@/g, "#64;");
    return text;
  }

  // What a sequence diagram draws, apart from its text: the kind, ends and
  // records of each drawn statement in order, and its participants in
  // order. Declarations draw nothing of their own.
  function sequenceStructure(source) {
    const map = convertSequence(source);
    return JSON.stringify([
      map.statements
        .filter((s) => s.kind !== "participant")
        .map((s) => [
          s.kind,
          s.from,
          s.to,
          s.part,
          s.recordCount,
          s.participant,
          (s.participants || []).join(","),
        ]),
      map.participants.map((p) => [p.id, p.name]),
    ]);
  }

  // The change to the source that gives a drawn message, note or
  // participant the label `label`: { from, to, insert }, or { error } when
  // it cannot be edited there or the label would change the diagram's
  // structure.
  function sequenceLabelEdit(source, target, label) {
    const text = String(source || "");
    const site = labelSite(text, target);
    if (!site)
      return {
        error: "This label is written another way: edit it in the source.",
      };
    const escaped = escapeLabel(label, site.kind);
    if (!escaped && site.kind === "participant")
      return { error: "A participant needs a label." };
    const insert =
      site.kind === "participant"
        ? `${site.prefix}"${escaped}"${site.suffix}`
        : escaped || site.from !== site.to
          ? `${site.prefix}${escaped}`
          : "";
    const next = text.slice(0, site.from) + insert + text.slice(site.to);
    if (sequenceStructure(next) !== sequenceStructure(text))
      return {
        error:
          "That label would change the diagram's structure: edit it in the source.",
      };
    return { from: site.from, to: site.to, insert };
  }

  // -- The text alternative ----------------------------------------------

  // Mermaid gives a flowchart or sequence drawing a <title> from an
  // "accTitle: …" line and a <desc> from "accDescr: …" or an
  // "accDescr { … }" block. Mermaid's flowchart words are case-sensitive and
  // its sequence words are not. Each line is read once by anchored patterns
  // whose repeats cannot overlap.
  const ACCESSIBLE_TITLE_MAX = 240;
  const ACCESSIBLE_DESCRIPTION_MAX = 4000;
  const ACCESSIBLE_HEADERS = {
    flowchart: /^[ \t]*(?:flowchart|graph)\b/,
    sequence: /^[ \t]*sequenceDiagram\b/i,
  };
  const ACCESSIBLE_PATTERNS = {
    flowchart: [
      /^([ \t]*)accTitle[ \t]*:(.*)$/,
      /^([ \t]*)accDescr[ \t]*:(.*)$/,
      /^([ \t]*)accDescr[ \t]*\{(.*)$/,
    ],
    sequence: [
      /^([ \t]*)accTitle[ \t]*:(.*)$/i,
      /^([ \t]*)accDescr[ \t]*:(.*)$/i,
      /^([ \t]*)accDescr[ \t]*\{(.*)$/i,
    ],
  };

  // The lines of `text` with their offsets: `to` before the line break,
  // `end` after it.
  function sourceLines(text) {
    const lines = [];
    let from = 0;
    for (;;) {
      const nl = text.indexOf("\n", from);
      const to = nl < 0 ? text.length : nl;
      const raw = text.slice(from, to);
      lines.push({
        from,
        to,
        end: nl < 0 ? to : to + 1,
        text: raw.endsWith("\r") ? raw.slice(0, -1) : raw,
      });
      if (nl < 0) return lines;
      from = nl + 1;
    }
  }

  // Lines as one description: each trimmed, with no blank line at either end
  // and no run of blank lines.
  function descriptionText(parts) {
    const lines = [];
    for (const part of parts) {
      const line = part.replace(/[ \t]+/g, " ").trim();
      if (!line && (!lines.length || !lines.at(-1))) continue;
      lines.push(line);
    }
    while (lines.length && !lines.at(-1)) lines.pop();
    return lines.join("\n");
  }

  // Text that can only ever be the text of its statement: no control
  // characters; no "<" or ">" (markup the server refuses), no "{" or "}"
  // (which would close a description block) and no "%%" (a comment or a
  // directive). A title is one line.
  function accessibleText(value, { multiline, limit }) {
    const text = String(value ?? "")
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
      .replace(/[<>{}]/g, "")
      .replace(/%+/g, "%");
    if (!multiline) return text.replace(/\s+/g, " ").trim().slice(0, limit);
    return descriptionText(text.split(/\r\n?|\n/))
      .slice(0, limit)
      .trim();
  }

  // The accTitle and accDescr statements of a `type` source, where a new one
  // goes (after the diagram's header line, else after any front matter) and
  // the indent of the statements after the header.
  function accessibilityStatements(text, type) {
    const [titleLine, descriptionLine, descriptionBlock] =
      ACCESSIBLE_PATTERNS[type];
    const lines = sourceLines(text);
    const found = { titles: [], descriptions: [], insertAt: 0, indent: null };
    let at = 0;
    if (/^-{3}[ \t]*$/.test(lines[0].text)) {
      let close = 1;
      while (close < lines.length && !/^-{3}[ \t]*$/.test(lines[close].text))
        close += 1;
      if (close < lines.length) {
        at = close + 1;
        found.insertAt = lines[close].end;
      }
    }
    let header = null;
    for (; at < lines.length; at += 1) {
      const line = lines[at];
      if (!header && ACCESSIBLE_HEADERS[type].test(line.text)) {
        header = line;
        found.insertAt = line.end;
        continue;
      }
      let match = titleLine.exec(line.text);
      if (match) {
        found.titles.push({ ...line, indent: match[1], text: match[2] });
        continue;
      }
      match = descriptionLine.exec(line.text);
      if (match) {
        found.descriptions.push({ ...line, indent: match[1], text: match[2] });
        continue;
      }
      match = descriptionBlock.exec(line.text);
      if (match) {
        // The block ends at the first "}", on this line or a later one.
        const parts = [];
        let last = at;
        let rest = match[2];
        while (!rest.includes("}") && last + 1 < lines.length) {
          parts.push(rest);
          last += 1;
          rest = lines[last].text;
        }
        parts.push(
          rest.includes("}") ? rest.slice(0, rest.indexOf("}")) : rest,
        );
        found.descriptions.push({
          from: line.from,
          to: lines[last].to,
          end: lines[last].end,
          indent: match[1],
          text: descriptionText(parts),
        });
        at = last;
        continue;
      }
      if (header && found.indent === null && line.text.trim())
        found.indent = line.text.slice(
          0,
          line.text.length - line.text.trimStart().length,
        );
    }
    if (found.indent === null)
      found.indent = header && type === "flowchart" ? "    " : "";
    found.header = header;
    return found;
  }

  // The text alternative a `type` ("flowchart" or "sequence") source gives
  // its drawing: { title, description }, as Mermaid reads them (the last of
  // each).
  function accessibility(source, type) {
    if (!ACCESSIBLE_PATTERNS[type]) return { title: "", description: "" };
    const found = accessibilityStatements(String(source ?? ""), type);
    return {
      title: found.titles.at(-1)?.text.trim() || "",
      description:
        descriptionText(
          String(found.descriptions.at(-1)?.text || "").split("\n"),
        ) || "",
    };
  }

  // The changes ({ from, to, insert } each, offsets into `source`, made
  // together) that give a `type` source the text alternative { title,
  // description }: each statement is rewritten where it stands, added after
  // the header line or removed when its text is empty, and only ever holds
  // text (accessibleText). { changes: [] } when nothing changes.
  function accessibilityEdit(source, type, { title, description }) {
    if (!ACCESSIBLE_PATTERNS[type]) return { changes: [] };
    const text = String(source ?? "");
    const found = accessibilityStatements(text, type);
    const wantTitle = accessibleText(title, {
      multiline: false,
      limit: ACCESSIBLE_TITLE_MAX,
    });
    const wantDescription = accessibleText(description, {
      multiline: true,
      limit: ACCESSIBLE_DESCRIPTION_MAX,
    });
    const changes = [];
    const added = {};
    const kept = {};
    const place = (kind, statements, wanted, write) => {
      kept[kind] = wanted ? statements.at(-1) || null : null;
      for (const statement of statements)
        if (statement !== kept[kind])
          changes.push({ from: statement.from, to: statement.end, insert: "" });
      if (!wanted) return;
      if (!kept[kind]) {
        added[kind] = write;
        return;
      }
      const next = write(kept[kind].indent);
      if (text.slice(kept[kind].from, kept[kind].to) !== next)
        changes.push({
          from: kept[kind].from,
          to: kept[kind].to,
          insert: next,
        });
    };
    place(
      "title",
      found.titles,
      wantTitle,
      (indent) => `${indent}accTitle: ${wantTitle}`,
    );
    place("description", found.descriptions, wantDescription, (indent) =>
      wantDescription.includes("\n")
        ? [
            `${indent}accDescr {`,
            ...wantDescription
              .split("\n")
              .map((line) => (line ? `${indent}    ${line}` : "")),
            `${indent}}`,
          ].join("\n")
        : `${indent}accDescr: ${wantDescription}`,
    );
    // A new statement goes beside the other one, the title first, or else
    // after the header. Insertions come last, so an editor applying the
    // changes in turn makes them after any change starting at the same place.
    const insert = (at, lines) => {
      const before = at > 0 && text[at - 1] !== "\n" ? "\n" : "";
      const after = at < text.length ? "\n" : "";
      changes.push({ from: at, to: at, insert: before + lines + after });
    };
    if (added.title && kept.description)
      insert(kept.description.from, added.title(kept.description.indent));
    else if (added.description && kept.title)
      insert(kept.title.end, added.description(kept.title.indent));
    else if (added.title || added.description)
      insert(
        found.insertAt,
        [added.title, added.description]
          .filter(Boolean)
          .map((write) => write(found.indent))
          .join("\n"),
      );
    return { changes };
  }

  window.MIDENA_MERMAID_SOURCE = Object.freeze({
    ACCESSIBLE_TITLE_MAX,
    ACCESSIBLE_DESCRIPTION_MAX,
    accessibility,
    accessibilityEdit,
    DEFAULT_SEQUENCE_SOURCE,
    DEFAULT_FLOWCHART_SOURCE,
    SNIPPET_CURSOR,
    SEQUENCE_SNIPPETS,
    SEQUENCE_HELP,
    sequenceToMermaid,
    sequenceToMermaidWithMap,
    describeMermaidError,
    statementForRenderedElement,
    replaceStereotypes,
    expandSnippet,
    sequenceLabel,
    sequenceLabelEdit,
    flowchartToMermaid,
    flowchartToMermaidWithMap,
  });
})();
