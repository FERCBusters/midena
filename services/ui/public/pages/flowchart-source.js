// The flowchart the diagram page edits on its drawing: Mermaid flowchart
// source read into nodes, connections and subgraphs with where each is
// written, and edits that change only what they name. The Mermaid text
// stays the only source of truth: every edit is a list of changes
// ({ from, to, insert }) to the source, and everything it does not name,
// its comments, styles, classes, links and spacing, is kept byte for byte.
//
// window.MIDENA_FLOWCHART:
//   MAX_LABEL, SHAPES              the longest label; the shapes offered
//   parseFlowchart(text)           { nodes, edges, subgraphs, statements, … }
//   renameNode(text, id, label)    and the other edits below each return
//   setNodeShape(text, id, shape)  { changes, select } or { error }; select
//   addNode(text, options)         names the node or connection to select
//   addConnectedNode(text, fromId, options)
//   connect(text, fromId, toId, options)
//   deleteNode(text, id)
//   deleteEdge(text, edgeId)
//   setEdgeLabel(text, edgeId, label)
//   reverseEdge(text, edgeId)
//   applyChanges(text, changes)    the text after an edit's changes
//   printFlowchart(model)          the text again, from what was read
//   normaliseLabel(label)          a typed label as it is drawn
//   escapeLabel(label)             and as an edit writes it
//
// A label an edit writes is always quoted, and written so that it stays
// one label, drawn as typed: on one line (a line break is <br>), with "<"
// as Mermaid's entity code "#lt;" unless it starts a line break, and a
// straight double quote, which Mermaid cannot draw inside quotes, as a
// curly one. A label holding "%%{" (settings, wherever Mermaid finds them),
// "#name;" (a character code) or "javascript:" (which the server refuses),
// or starting with a backtick (Markdown), is refused. It can then neither close its brackets, start a
// statement or a directive, nor hold anything the server refuses. After
// every edit the result is read again, and the edit is refused unless the
// diagram changed exactly as intended and Mermaid reads every line it
// touched as written.
//
// Syntax the reader does not know is kept as it is, and the nodes it names
// are locked: an edit that would touch them is refused, and every other
// edit still works.
//
// Diagram source is hostile and can be large, so the reader moves forward
// only: each character is read a bounded number of times, with plain
// searches and anchored patterns whose repeats cannot overlap.
(() => {
  // A node's identifier as Mermaid reads it: words joined by "-" or "."
  // that cannot start a connection. The words and their joins cannot
  // overlap, so the match is linear.
  const NODE_ID = /[\p{L}\p{N}_]+(?:[-.][\p{L}\p{N}_]+)*/uy;
  const ID_CHAR = /[\p{L}\p{N}_]/u;
  // A connection's line: "--", "==", "-.…-", "~~~" and longer, with an end.
  const LINK = /<?(?:-{2,}|={2,}|-\.+-?|~{3,})[>xo]?/y;
  const WORD = /[A-Za-z]+/y;
  const KEYWORDS = new Set([
    "subgraph",
    "end",
    "direction",
    "classDef",
    "class",
    "style",
    "linkStyle",
    "click",
    "accTitle",
    "accDescr",
  ]);
  const MAX_LABEL = 1000;
  const NEW_LABEL = "New step";

  // Bracket shapes, longest opener first; "[/" and "[\" close either way.
  const BRACKETS = [
    ["(((", ")))", "doublecircle"],
    ["([", "])", "stadium"],
    ["[[", "]]", "subroutine"],
    ["[(", ")]", "database"],
    ["((", "))", "circle"],
    ["{{", "}}", "hexagon"],
    ["[/", "/]", "parallelogram"],
    ["[/", "\\]", "trapezoid"],
    ["[\\", "\\]", "parallelogram-alt"],
    ["[\\", "/]", "trapezoid-alt"],
    ["(", ")", "rounded"],
    ["[", "]", "process"],
    ["{", "}", "decision"],
    [">", "]", "asymmetric"],
  ];

  // The shapes an edit offers: brackets where Mermaid has them, and the
  // name each has in "@{ shape: … }", which Mermaid 12 reads.
  const SHAPES = Object.freeze(
    [
      ["process", "Process", "[", "]", "rect"],
      ["rounded", "Rounded", "(", ")", "rounded"],
      ["stadium", "Start or end", "([", "])", "stadium"],
      ["decision", "Decision", "{", "}", "diam"],
      ["database", "Database", "[(", ")]", "cyl"],
      ["circle", "Circle", "((", "))", "circle"],
      ["subroutine", "Subroutine", "[[", "]]", "fr-rect"],
      ["hexagon", "Preparation", "{{", "}}", "hex"],
      ["parallelogram", "Input or output", "[/", "/]", "lean-r"],
      ["document", "Document", null, null, "doc"],
    ].map(([name, label, open, close, at]) =>
      Object.freeze({ name, label, open, close, at }),
    ),
  );
  const SHAPE_BY_NAME = new Map(SHAPES.map((shape) => [shape.name, shape]));
  // Names "@{ shape: … }" takes for the shapes above.
  const AT_SHAPES = new Map(
    [
      ["process", "rect", "proc", "rectangle"],
      ["rounded", "rounded", "event"],
      ["stadium", "stadium", "pill", "terminal"],
      ["decision", "diam", "diamond", "decision", "question"],
      ["database", "cyl", "cylinder", "database", "db"],
      ["circle", "circle", "circ"],
      [
        "subroutine",
        "fr-rect",
        "subproc",
        "subprocess",
        "subroutine",
        "framed-rectangle",
      ],
      ["hexagon", "hex", "hexagon", "prepare"],
      ["parallelogram", "lean-r", "lean-right", "in-out"],
      ["document", "doc", "document"],
    ].flatMap(([name, ...aliases]) => aliases.map((alias) => [alias, name])),
  );

  // -- Labels ----------------------------------------------------------------

  // The entity codes MIDENA's drawing shows as characters (with HTML labels
  // off, Mermaid 12.3.0 draws "#quot;" and numeric codes as written).
  const SHOWN_ENTITY = /#(lt|gt|amp);/g;
  const SHOWN = { lt: "<", gt: ">", amp: "&" };
  const LINE_BREAK = /<br ?\/?>/iy;
  const BREAK = /[ \t]*(?:\r\n|\r|\n)[ \t]*/g;

  // A label as it is written and drawn, from what the person typed: on one
  // line (a line break is <br>), control characters as spaces, and a
  // straight double quote, which Mermaid cannot draw inside a quoted label,
  // as a curly one (“ after a space or an opening bracket, else ”).
  function normaliseLabel(value) {
    return String(value ?? "")
      .replace(BREAK, "<br>")
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .trim()
      .replace(/"/g, (_, at, text) =>
        at === 0 || /[\s([{<]/.test(text[at - 1]) ? "\u201c" : "\u201d",
      );
  }

  // Why a label cannot be written, or null: Mermaid reads "%%{" anywhere
  // as settings and "#name;" as a character code, a leading backtick opens
  // Markdown, and the server refuses "javascript:" in diagram source.
  function labelRefusal(label) {
    if (label.includes("%%{"))
      return "Mermaid reads “%%{” as settings, so a label cannot hold it.";
    if (/#\w+;/.test(label))
      return "Mermaid reads “#…;” as a character code, so a label cannot hold it.";
    if (/javascript:/i.test(label))
      return "MIDENA does not save “javascript:” in diagram code.";
    if (label.startsWith("`")) return "A label cannot start with a backtick.";
    return null;
  }

  // The label as written for Mermaid inside double quotes (see the top):
  // "<" is "#lt;" unless it starts a line break.
  function escapeLabel(value) {
    const text = normaliseLabel(value);
    let out = "";
    for (let at = 0; at < text.length; at += 1) {
      if (text[at] !== "<") {
        out += text[at];
        continue;
      }
      LINE_BREAK.lastIndex = at;
      const br = LINE_BREAK.exec(text);
      if (br) {
        out += br[0];
        at += br[0].length - 1;
      } else out += "#lt;";
    }
    return out;
  }

  // A label as the drawing shows it, from how the source writes it: without
  // its quotes, with the entity codes the drawing decodes decoded.
  function decodeLabel(raw) {
    let text = String(raw ?? "").trim();
    if (text.length >= 2 && text.startsWith('"') && text.endsWith('"'))
      text = text.slice(1, -1);
    return text.replace(SHOWN_ENTITY, (_, name) => SHOWN[name]);
  }

  // Mermaid drops the last ";" of any line holding "style" or "classDef",
  // then ":", a run without spaces to a "#", and a ";" after it, before it
  // reads the line. Each colon's run is read once: a later colon inside it
  // ends its run at the same place.
  function lineLosesSemicolon(line) {
    const last = line.lastIndexOf(";");
    if (last < 0) return false;
    for (const word of ["style", "classDef"]) {
      const start = line.indexOf(word);
      if (start < 0) continue;
      let colon = line.indexOf(":", start + word.length);
      while (colon >= 0 && colon < last) {
        let at = colon + 1;
        while (at < line.length && line[at] !== "#" && !/\s/.test(line[at]))
          at += 1;
        if (line[at] === "#" && last > at) return true;
        colon = line.indexOf(":", Math.max(at, colon + 1));
      }
    }
    return false;
  }

  // -- Reading ---------------------------------------------------------------

  function lineStarts(text) {
    const starts = [0];
    for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1))
      starts.push(at + 1);
    return starts;
  }

  function lineAtOffset(starts, offset) {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (starts[mid] <= offset) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  }

  const isSpace = (ch) => ch === " " || ch === "\t";
  const isBreak = (ch) => ch === "\n" || ch === "\r";

  function skipSpaces(text, at) {
    while (at < text.length && isSpace(text[at])) at += 1;
    return at;
  }

  function endOfLine(text, at) {
    const end = text.indexOf("\n", at);
    const stop = end < 0 ? text.length : end;
    return text[stop - 1] === "\r" ? stop - 1 : stop;
  }

  function idAt(text, at) {
    NODE_ID.lastIndex = at;
    const match = NODE_ID.exec(text);
    return match ? { id: match[0], end: NODE_ID.lastIndex } : null;
  }

  // Raised inside a statement the reader does not know; the statement is
  // kept as it is, reaching as far as the reader looked.
  class Unknown {
    constructor(at) {
      this.at = at;
    }
  }

  function reader(text) {
    // Searches for a closing quote: where none follows a position, none
    // follows any later one, so the text is searched once at most.
    let noQuoteFrom = Infinity;
    // The end of the line being read, found once for the line.
    let line = { from: -1, to: -1 };
    function eol(at) {
      if (at < line.from || at > line.to)
        line = { from: at, to: endOfLine(text, at) };
      return line.to;
    }
    function quoteAfter(at) {
      if (at >= noQuoteFrom) return -1;
      const found = text.indexOf('"', at);
      if (found < 0) noQuoteFrom = at;
      return found;
    }

    // A node's bracket shape at `at`, or throws.
    function bracketShape(at) {
      const openers = BRACKETS.filter(([open]) => text.startsWith(open, at));
      if (!openers.length) throw new Unknown(at);
      const open = openers[0][0];
      const candidates = openers.filter(([o]) => o === open);
      const inner = at + open.length;
      let labelTo;
      let closeAt;
      let quoted = false;
      if (text[inner] === '"') {
        const close = quoteAfter(inner + 1);
        if (close < 0) throw new Unknown(text.length);
        labelTo = close + 1;
        closeAt = labelTo;
        quoted = true;
      } else {
        let k = inner;
        while (k < text.length && !'])}"\n\r'.includes(text[k])) k += 1;
        if (k >= text.length || '"\n\r'.includes(text[k])) throw new Unknown(k);
        const lean = open === "[/" || open === "[\\";
        closeAt = lean ? k - 1 : k;
        labelTo = closeAt;
        if (closeAt < inner) throw new Unknown(k);
      }
      const match = candidates.find(([, close]) =>
        text.startsWith(close, closeAt),
      );
      if (!match) throw new Unknown(closeAt);
      const close = match[1];
      return {
        kind: "bracket",
        shape: match[2],
        open: { from: at, to: inner },
        label: { from: inner, to: labelTo },
        close: { from: closeAt, to: closeAt + close.length },
        quoted,
        end: closeAt + close.length,
      };
    }

    // "@{ key: value, … }" at `at` (on one line), or throws.
    function atShape(at) {
      const start = at + 2;
      let k = start;
      while (k < text.length && text[k] !== "}") {
        if (isBreak(text[k])) throw new Unknown(k);
        if (text[k] === '"' || text[k] === "'") {
          const end = eol(k);
          const close = text.slice(k + 1, end).indexOf(text[k]);
          if (close < 0) throw new Unknown(end);
          k = k + 2 + close;
        } else k += 1;
      }
      if (k >= text.length) throw new Unknown(k);
      const def = {
        kind: "at",
        shape: "process",
        at: { from: at, to: k + 1 },
        content: { from: start, to: k },
        shapeValue: null,
        label: null,
        quoted: false,
        end: k + 1,
      };
      let p = skipSpaces(text, start);
      while (p < k) {
        WORD.lastIndex = p;
        const key = WORD.exec(text);
        if (!key) throw new Unknown(p);
        p = skipSpaces(text, WORD.lastIndex);
        if (text[p] !== ":") throw new Unknown(p);
        p = skipSpaces(text, p + 1);
        const valueFrom = p;
        let valueTo;
        if (text[p] === '"' || text[p] === "'") {
          valueTo = text.indexOf(text[p], p + 1) + 1;
          p = skipSpaces(text, valueTo);
        } else {
          while (p < k && text[p] !== ",") p += 1;
          valueTo = p;
          while (valueTo > valueFrom && isSpace(text[valueTo - 1]))
            valueTo -= 1;
        }
        const span = { from: valueFrom, to: valueTo };
        if (key[0] === "shape") {
          def.shapeValue = span;
          const name = text
            .slice(valueFrom, valueTo)
            .replace(/^["']|["']$/g, "");
          def.shape = AT_SHAPES.get(name) || name;
        } else if (key[0] === "label") {
          def.label = span;
          def.quoted = text[valueFrom] === '"';
        }
        if (p < k && text[p] !== ",") throw new Unknown(p);
        p = skipSpaces(text, p + 1);
      }
      if (def.label && text[def.label.from] === "'") def.opaque = true;
      return def;
    }

    function className(at) {
      const name = /[\w-]+/y;
      name.lastIndex = at + 3;
      if (!name.exec(text)) throw new Unknown(at);
      return { from: at, to: name.lastIndex };
    }

    // A node as a chain names it: its identifier, its shape and label when
    // written here, and a ":::class", which Mermaid reads after brackets and
    // before "@{ … }".
    function nodeRef(at) {
      const found = idAt(text, at);
      if (!found || KEYWORDS.has(found.id)) throw new Unknown(at);
      let end = found.end;
      let def = null;
      let cls = null;
      if (text.startsWith(":::", end)) {
        cls = className(end);
        end = cls.to;
        if (text.startsWith("@{", end)) {
          def = atShape(end);
          end = def.end;
        }
      } else if (text.startsWith("@{", end)) {
        def = atShape(end);
        end = def.end;
      } else if ("[({>".includes(text[end] || "\0")) {
        def = bracketShape(end);
        end = def.end;
        if (text.startsWith(":::", end)) {
          cls = className(end);
          end = cls.to;
        }
      }
      if (text[end] === "@" || text.startsWith(":::", end))
        throw new Unknown(end);
      return { id: found.id, from: at, idTo: found.end, to: end, def, cls };
    }

    // A connection at `at`, or null: its line, with a label between pipes
    // after it or written within it ("-- text -->").
    function link(at) {
      let start = at;
      let prefix = "";
      if (
        (text[at] === "x" || text[at] === "o") &&
        (text[at + 1] === "-" || text[at + 1] === "=")
      ) {
        prefix = text[at];
        start = at + 1;
      }
      LINK.lastIndex = start;
      const match = LINK.exec(text);
      if (!match || (prefix && match[0].startsWith("<"))) return null;
      let end = start + match[0].length;
      const lead = match[0].startsWith("<") ? "<" : "";
      const token = match[0].slice(lead.length);
      const open =
        token === "--" || token === "=="
          ? token
          : /^-\.+$/.test(token)
            ? ".-"
            : "";
      let plain = text.slice(at, end);
      let label = null;
      let kind = null;
      if (open) {
        // Text within the line runs to its other half.
        const lineEnd = eol(end);
        let scan = skipSpaces(text, end);
        if (text[scan] === '"') {
          const close = quoteAfter(scan + 1);
          if (close < 0) throw new Unknown(text.length);
          scan = close + 1;
        }
        const close = text.slice(scan, Math.max(scan, lineEnd)).indexOf(open);
        if (close < 0) throw new Unknown(Math.max(lineEnd, scan));
        const closeFrom = scan + close;
        let textFrom = skipSpaces(text, end);
        let textTo = closeFrom;
        while (textTo > textFrom && isSpace(text[textTo - 1])) textTo -= 1;
        end = closeFrom + open.length;
        while ("-=.".includes(text[end] || "\0")) end += 1;
        if (text[end] === ">") end += 1;
        else if (
          (text[end] === "x" || text[end] === "o") &&
          !ID_CHAR.test(text[end + 1] || "")
        )
          end += 1;
        const closeText = text.slice(closeFrom, end);
        plain = `${prefix}${lead}${open === ".-" ? "-" : ""}${closeText}`;
        if (textTo <= textFrom) textFrom = textTo;
        label = { from: textFrom, to: textTo };
        kind = "inline";
      }
      const arrowTo = end;
      let pipe = null;
      const p = skipSpaces(text, end);
      if (text[p] === "|") {
        if (kind) throw new Unknown(p);
        const inner = p + 1;
        let close;
        if (text[inner] === '"') {
          const q = quoteAfter(inner + 1);
          if (q < 0) throw new Unknown(text.length);
          close = q + 1;
          if (text[close] !== "|") throw new Unknown(close);
        } else {
          const lineEnd = eol(inner);
          const found = text.slice(inner, lineEnd).indexOf("|");
          if (found < 0) throw new Unknown(lineEnd);
          close = inner + found;
        }
        pipe = { from: p, to: close + 1 };
        label = { from: p + 1, to: close };
        kind = "pipe";
        end = close + 1;
      }
      return { from: at, to: end, arrowTo, plain, label, kind, pipe };
    }

    return { nodeRef, link };
  }

  // Ends a statement: a line's end, ";", the text's end or a comment.
  function statementEnds(text, at) {
    return (
      at >= text.length ||
      isBreak(text[at]) ||
      text[at] === ";" ||
      text.startsWith("%%", at)
    );
  }

  function readChain(text, read, at) {
    const groups = [];
    const links = [];
    let p = at;
    for (;;) {
      const refs = [read.nodeRef(p)];
      p = skipSpaces(text, refs[0].to);
      while (text[p] === "&") {
        p = skipSpaces(text, p + 1);
        refs.push(read.nodeRef(p));
        p = skipSpaces(text, refs.at(-1).to);
      }
      groups.push({ refs, from: refs[0].from, to: refs.at(-1).to });
      if (statementEnds(text, p)) break;
      const found = read.link(p);
      if (!found) throw new Unknown(p);
      links.push(found);
      p = skipSpaces(text, found.to);
    }
    return { groups, links, to: groups.at(-1).to, next: p };
  }

  // The identifiers a decoration names: "class A,B name", "style A …",
  // "click A …".
  function decorationTargets(text, keyword, from, to) {
    let p = skipSpaces(text, from + keyword.length);
    const targets = [];
    if (keyword === "class") {
      const list = { from: p, to: p };
      for (;;) {
        const found = idAt(text, p);
        if (!found || found.end > to) break;
        targets.push({ id: found.id, from: p, to: found.end });
        p = found.end;
        list.to = p;
        if (text[p] !== ",") break;
        p += 1;
      }
      return { targets, list };
    }
    if (keyword === "style" || keyword === "click") {
      const found = idAt(text, p);
      if (found && found.end <= to)
        targets.push({ id: found.id, from: p, to: found.end });
    }
    return { targets, list: null };
  }

  // The words a statement the reader does not know names, which locks them.
  function wordsIn(text, from, to) {
    const words = new Set();
    let p = from;
    while (p < to) {
      const found = idAt(text, p);
      if (found) {
        words.add(found.id);
        p = found.end;
      } else p += 1;
    }
    return words;
  }

  // The flowchart `text` holds, read once from the start:
  //   statements  each statement in order: { kind, from, to, end, line, … }
  //               (kind "header", "comment", "frontmatter", "subgraph",
  //               "end", "decoration", "chain" or "unknown")
  //   nodes       each node in order of its first mention: { id, label,
  //               shape, refs, defs, line, lines, subgraph, locked }
  //   edges       each connection in Mermaid's order: { id, from, to, label,
  //               link, statement, linkIndex, shared, line }
  //   subgraphs   { id, title, line }
  //   numberedLinkStyle  whether a linkStyle names connections by number
  function parseFlowchart(source) {
    const text = String(source ?? "");
    const starts = lineStarts(text);
    const lineOf = (offset) => lineAtOffset(starts, offset);
    const read = reader(text);
    const statements = [];
    const subgraphs = [];
    const stack = [];
    let numberedLinkStyle = false;
    let sawHeader = false;
    let p = 0;
    const push = (statement) => {
      statement.line = lineOf(statement.from);
      statements.push(statement);
      return statement;
    };
    // Front matter, which Mermaid reads before anything else.
    if (/^---[ \t]*(?:\r?\n|$)/.test(text)) {
      let close = -1;
      for (
        let from = text.indexOf("\n") + 1;
        from > 0;
        from = text.indexOf("\n", from) + 1
      ) {
        const eol = endOfLine(text, from);
        if (/^---[ \t]*$/.test(text.slice(from, eol))) {
          close = eol;
          break;
        }
      }
      if (close >= 0) {
        push({ kind: "frontmatter", from: 0, to: close, end: close });
        p = close;
      }
    }
    while (p < text.length) {
      const ch = text[p];
      if (isSpace(ch) || isBreak(ch) || ch === ";") {
        p += 1;
        continue;
      }
      const from = p;
      if (text.startsWith("%%", p)) {
        let to = endOfLine(text, p);
        if (text.startsWith("%%{", p)) {
          const close = text.indexOf("}%%", p);
          if (close >= 0) to = Math.max(to, endOfLine(text, close));
        }
        push({ kind: "comment", from, to, end: to });
        p = to;
        continue;
      }
      WORD.lastIndex = p;
      const word = WORD.exec(text)?.[0] || "";
      const afterWord = p + word.length;
      const wordAlone = word && !ID_CHAR.test(text[afterWord] || "");
      if (
        wordAlone &&
        !sawHeader &&
        (word.toLowerCase() === "flowchart" || word.toLowerCase() === "graph")
      ) {
        sawHeader = true;
        let to = p;
        while (to < text.length && !isBreak(text[to]) && text[to] !== ";")
          to += 1;
        push({ kind: "header", from, to, end: to });
        p = to;
        continue;
      }
      if (wordAlone && KEYWORDS.has(word)) {
        let to = endOfLine(text, p);
        if (word === "accDescr" && text[skipSpaces(text, afterWord)] === "{") {
          const close = text.indexOf("}", afterWord);
          to = close < 0 ? text.length : endOfLine(text, close);
        }
        if (word === "subgraph") {
          const statement = push({ kind: "subgraph", from, to, end: to });
          const rest = skipSpaces(text, afterWord);
          const found = idAt(text, rest);
          const restText = text.slice(rest, to).trim();
          const after = found ? skipSpaces(text, found.end) : rest;
          const ids =
            found && (after >= to || text[after] === "[")
              ? [found.id]
              : [restText, ...(found ? [found.id] : [])];
          const subgraph = {
            id: ids[0],
            ids,
            title: restText,
            line: statement.line,
            statement,
            parent: stack.at(-1) || null,
          };
          statement.subgraph = subgraph;
          subgraphs.push(subgraph);
          stack.push(subgraph);
        } else if (word === "end") {
          push({ kind: "end", from, to, end: to, closes: stack.pop() || null });
        } else {
          const statement = push({
            kind: "decoration",
            keyword: word,
            from,
            to,
            end: to,
            ...decorationTargets(text, word, from, to),
          });
          if (
            word === "linkStyle" &&
            !/^default\b/.test(text.slice(skipSpaces(text, afterWord), to))
          )
            numberedLinkStyle = true;
          statement.subgraph = stack.at(-1) || null;
        }
        p = to;
        continue;
      }
      try {
        const chain = readChain(text, read, p);
        const terminator = text[chain.next] === ";" ? chain.next + 1 : chain.to;
        push({
          kind: "chain",
          from,
          to: chain.to,
          end: terminator,
          groups: chain.groups,
          links: chain.links,
          subgraph: stack.at(-1) || null,
        });
        p = chain.next;
      } catch (err) {
        if (!(err instanceof Unknown)) throw err;
        const to = Math.max(endOfLine(text, p), endOfLine(text, err.at));
        push({
          kind: "unknown",
          from,
          to,
          end: to,
          words: wordsIn(text, from, to),
          subgraph: stack.at(-1) || null,
        });
        p = to;
      }
    }
    return build(text, statements, subgraphs, numberedLinkStyle, lineOf);
  }

  function build(text, statements, subgraphs, numberedLinkStyle, lineOf) {
    const nodes = new Map();
    const edges = [];
    const pairs = new Map();
    const node = (id) => {
      let entry = nodes.get(id);
      if (!entry) {
        entry = {
          id,
          refs: [],
          defs: [],
          subgraph: null,
          locked: null,
        };
        nodes.set(id, entry);
      }
      return entry;
    };
    const locked = new Map();
    for (const statement of statements) {
      if (statement.kind === "unknown")
        for (const word of statement.words)
          if (!locked.has(word))
            locked.set(
              word,
              `line ${statement.line} is written in a way this editor does not read`,
            );
      if (statement.kind !== "chain") continue;
      statement.groups.forEach((group) => {
        for (const ref of group.refs) {
          ref.line = lineOf(ref.from);
          ref.statement = statement;
          const entry = node(ref.id);
          if (!entry.refs.length) entry.subgraph = statement.subgraph;
          entry.refs.push(ref);
          if (ref.def) entry.defs.push(ref);
          if (ref.def?.opaque && !locked.has(ref.id))
            locked.set(
              ref.id,
              `its shape on line ${ref.line} is written in a way this editor does not change`,
            );
        }
      });
      statement.links.forEach((link, index) => {
        const before = statement.groups[index];
        const after = statement.groups[index + 1];
        const shared = before.refs.length > 1 || after.refs.length > 1;
        for (const a of before.refs)
          for (const b of after.refs) {
            const pair = `${a.id}\u0000${b.id}`;
            const count = pairs.get(pair) || 0;
            pairs.set(pair, count + 1);
            edges.push({
              id: `L_${a.id}_${b.id}_${count ? count + 1 : 0}`,
              from: a.id,
              to: b.id,
              label: link.label
                ? decodeLabel(text.slice(link.label.from, link.label.to))
                : "",
              link,
              statement,
              linkIndex: index,
              shared,
              line: lineOf(link.from),
            });
          }
      });
    }
    const subgraphIds = new Set(subgraphs.flatMap((subgraph) => subgraph.ids));
    for (const id of subgraphIds)
      locked.set(id, "it is a subgraph, which this editor does not change");
    for (const entry of nodes.values()) {
      const last = entry.defs.at(-1);
      entry.shape = last ? last.def.shape : "process";
      const label = last?.def.label;
      entry.label = label
        ? decodeLabel(text.slice(label.from, label.to))
        : entry.id;
      entry.line = entry.refs[0].line;
      entry.lines = [
        ...new Set(
          (entry.defs.length ? entry.defs : entry.refs.slice(0, 1)).map(
            (ref) => ref.line,
          ),
        ),
      ];
      entry.locked = locked.get(entry.id) || null;
    }
    return {
      text,
      statements,
      nodes: [...nodes.values()].filter((entry) => !subgraphIds.has(entry.id)),
      nodeMap: nodes,
      edges,
      subgraphs,
      numberedLinkStyle,
      locked,
    };
  }

  // The text again from what was read: each statement's own text and the
  // text between statements, in order.
  function printFlowchart(model) {
    let out = "";
    let at = 0;
    for (const statement of model.statements) {
      out += model.text.slice(at, statement.from);
      out += model.text.slice(statement.from, statement.end);
      at = statement.end;
    }
    return out + model.text.slice(at);
  }

  // -- Edits -------------------------------------------------------------------

  // The text with `changes` made, each in offsets of the text as it is;
  // changes do not overlap.
  function applyChanges(source, changes) {
    const text = String(source ?? "");
    const parts = [];
    let at = 0;
    for (const { from, to, insert } of [...changes].sort(
      (a, b) => a.from - b.from || a.to - b.to,
    )) {
      parts.push(text.slice(at, from), insert);
      at = Math.max(at, to);
    }
    parts.push(text.slice(at));
    return parts.join("");
  }

  // A change trimmed to what it really replaces.
  function tighten(text, change) {
    let { from, to, insert } = change;
    while (from < to && insert && text[from] === insert[0]) {
      from += 1;
      insert = insert.slice(1);
    }
    while (to > from && insert && text[to - 1] === insert.at(-1)) {
      to -= 1;
      insert = insert.slice(0, -1);
    }
    return { from, to, insert };
  }

  const refuse = (error) => ({ error });

  function eolOf(text) {
    return text.includes("\r\n") ? "\r\n" : "\n";
  }

  function lineStartOf(text, at) {
    return text.lastIndexOf("\n", at - 1) + 1;
  }

  function indentOf(text, statement) {
    const start = lineStartOf(text, statement.from);
    const lead = text.slice(start, statement.from);
    return /^[ \t]*$/.test(lead) ? lead : /^[ \t]*/.exec(lead)[0];
  }

  // A new statement on a line of its own after `statement`'s line.
  function insertAfter(text, statement, line) {
    const at = endOfLine(text, statement.to);
    return {
      from: at,
      to: at,
      insert: `${eolOf(text)}${indentOf(text, statement)}${line}`,
    };
  }

  // A new statement at the end of the text.
  function insertAtEnd(text, model, line) {
    const chains = model.statements.filter((s) => s.kind === "chain");
    const sample = chains.filter((s) => !s.subgraph).at(-1) || chains[0];
    const indent = sample ? indentOf(text, sample) : "    ";
    const eol = eolOf(text);
    if (!text.trim())
      return {
        from: 0,
        to: text.length,
        insert: `flowchart TD${eol}${indent}${line}${eol}`,
      };
    if (text.endsWith("\n"))
      return {
        from: text.length,
        to: text.length,
        insert: `${indent}${line}${eol}`,
      };
    return {
      from: text.length,
      to: text.length,
      insert: `${eol}${indent}${line}`,
    };
  }

  // Removes a statement: its whole line when nothing else is on it.
  function removeStatement(text, statement) {
    const start = lineStartOf(text, statement.from);
    const eol = endOfLine(text, statement.end);
    const ownsLine =
      /^[ \t]*$/.test(text.slice(start, statement.from)) &&
      /^[ \t;]*$/.test(text.slice(statement.end, eol));
    if (ownsLine) {
      const next = text.indexOf("\n", eol);
      if (next >= 0) return { from: start, to: next + 1, insert: "" };
      const before =
        start > 0 ? (text[start - 2] === "\r" ? start - 2 : start - 1) : start;
      return { from: before, to: text.length, insert: "" };
    }
    // The last statement on its line takes the ";" before it along.
    if (/^[ \t]*$/.test(text.slice(statement.end, eol))) {
      let from = statement.from;
      while (from > start && isSpace(text[from - 1])) from -= 1;
      if (text[from - 1] === ";") from -= 1;
      return { from, to: statement.end, insert: "" };
    }
    return {
      from: statement.from,
      to: skipSpaces(text, statement.end),
      insert: "",
    };
  }

  function shapeText(shape, label) {
    const spec = SHAPE_BY_NAME.get(shape) || SHAPE_BY_NAME.get("process");
    return spec.open
      ? `${spec.open}"${label}"${spec.close}`
      : `@{ shape: ${spec.at}, label: "${label}" }`;
  }

  function freshId(text) {
    const used = wordsIn(text, 0, text.length);
    let n = 1;
    while (used.has(`N${n}`)) n += 1;
    return `N${n}`;
  }

  function checkedLabel(value, { required }) {
    const label = normaliseLabel(value);
    if (required && !label) return refuse("A node needs a label.");
    if (label.length > MAX_LABEL)
      return refuse(`A label holds at most ${MAX_LABEL} characters.`);
    const refusal = labelRefusal(label);
    if (refusal) return refuse(refusal);
    return { label, escaped: escapeLabel(label) };
  }

  function usable(model, id) {
    const entry = model.nodeMap.get(String(id));
    const reason = entry ? entry.locked : model.locked.get(String(id));
    if (reason)
      return refuse(
        `${id} cannot be changed here: ${reason}. Edit it in the source.`,
      );
    if (!entry) return refuse("That node is not in the source any more.");
    return { node: entry };
  }

  function usableEdge(model, edgeId, { single = true } = {}) {
    const edge = model.edges.find((e) => e.id === String(edgeId));
    if (!edge) return refuse("That connection is not in the source any more.");
    for (const end of [edge.from, edge.to]) {
      const found = usable(model, end);
      if (found.error) return found;
    }
    if (single && edge.shared)
      return refuse(
        "This connection is written together with others (with &): edit it in the source.",
      );
    return { edge };
  }

  const LINK_STYLE_REFUSAL =
    "This flowchart styles connections by number (linkStyle), which adding or removing a connection would shift: edit it in the source.";

  // The last chain statement naming `node` within the subgraph it belongs to.
  function homeStatement(node) {
    const refs = node.refs.filter(
      (ref) => ref.statement.subgraph === node.subgraph,
    );
    return (refs.at(-1) || node.refs.at(-1)).statement;
  }

  function edgesAfter(model, at) {
    return model.edges.some((edge) => edge.statement.from >= at);
  }

  // What an edit is checked against: the nodes with their shapes and
  // labels, the connections with their kinds and labels, the subgraphs and
  // what the reader does not know.
  function summary(model) {
    return {
      nodes: model.nodes.map((node) => nodeKey(node)),
      edges: model.edges.map((edge) => edgeKey(edge)),
      rest: `${model.subgraphs.length}|${model.statements.filter((s) => s.kind === "unknown").length}`,
    };
  }

  const sorted = (list) => [...list].sort();

  // The edit's result after its changes, refused unless the diagram reads
  // back exactly as `expect` says and Mermaid reads every line it touches
  // as written.
  function finish(text, model, changes, expect, select) {
    const tight = changes
      .map((change) => tighten(text, change))
      .filter((change) => change.from !== change.to || change.insert);
    const next = applyChanges(text, tight);
    if (next === text) return { changes: [], select, text };
    const after = parseFlowchart(next);
    const want = expect(summary(model));
    const got = summary(after);
    const same =
      JSON.stringify(sorted(want.nodes)) ===
        JSON.stringify(sorted(got.nodes)) &&
      JSON.stringify(sorted(want.edges)) ===
        JSON.stringify(sorted(got.edges)) &&
      want.rest === got.rest;
    let delta = 0;
    const touched = [...tight].sort((a, b) => a.from - b.from);
    const lostSemicolon = touched.some((change) => {
      const from = change.from + delta;
      delta += change.insert.length - (change.to - change.from);
      const start = lineStartOf(next, from);
      const end = endOfLine(next, from + change.insert.length);
      return next.slice(start, end).split(/\r?\n/).some(lineLosesSemicolon);
    });
    if (!same || lostSemicolon)
      return refuse(
        "That change cannot be written safely here: edit it in the source.",
      );
    const chosen = typeof select === "function" ? select(after) : select;
    return { changes: tight, select: chosen, text: next };
  }

  const replaceIn = (list, from, to) => {
    const at = list.indexOf(from);
    return at < 0 ? list : [...list.slice(0, at), to, ...list.slice(at + 1)];
  };
  // The list less one of each of `items`, counted.
  const without = (list, items) => {
    const counts = new Map();
    for (const item of items) counts.set(item, (counts.get(item) || 0) + 1);
    return list.filter((item) => {
      const left = counts.get(item) || 0;
      if (left) counts.set(item, left - 1);
      return !left;
    });
  };
  // An edit of the flowchart `source`: read once, then edited as `make`
  // says with the text and what was read.
  const edit =
    (make) =>
    (source, ...rest) => {
      const text = String(source ?? "");
      return make(text, parseFlowchart(text), ...rest);
    };

  const nodeKey = (node, shape = node.shape, label = node.label) =>
    `${node.id}|${shape}|${label.replace(BREAK, "<br>")}`;
  const edgeKey = (edge, label = edge.label, from = edge.from, to = edge.to) =>
    `${from}>${to}|${edge.link.plain}|${label.replace(BREAK, "<br>")}`;

  const renameNode = edit((text, model, id, value) => {
    const found = usable(model, id);
    if (found.error) return found;
    const { node } = found;
    const checked = checkedLabel(value, { required: true });
    if (checked.error) return checked;
    const quoted = `"${checked.escaped}"`;
    const last = node.defs.at(-1);
    let change;
    if (!last)
      change = {
        from: node.refs[0].idTo,
        to: node.refs[0].idTo,
        insert: `[${quoted}]`,
      };
    else if (last.def.kind === "bracket")
      change = {
        from: last.def.label.from,
        to: last.def.label.to,
        insert: quoted,
      };
    else if (last.def.label)
      change = {
        from: last.def.label.from,
        to: last.def.label.to,
        insert: quoted,
      };
    else {
      let at = last.def.content.to;
      while (at > last.def.content.from && isSpace(text[at - 1])) at -= 1;
      const lead = text.slice(last.def.content.from, at).trim() ? ", " : " ";
      change = { from: at, to: at, insert: `${lead}label: ${quoted}` };
    }
    const shape = last ? node.shape : "process";
    return finish(
      text,
      model,
      [change],
      (s) => ({
        ...s,
        nodes: replaceIn(
          s.nodes,
          nodeKey(node),
          nodeKey(node, shape, checked.label),
        ),
      }),
      { kind: "node", id: node.id },
    );
  });

  // Whether a label written without quotes keeps its meaning in any
  // brackets.
  const PLAIN_LABEL = /^[\p{L}\p{N} _.,:!?'-]*$/u;

  const setNodeShape = edit((text, model, id, shapeName) => {
    const found = usable(model, id);
    if (found.error) return found;
    const { node } = found;
    const spec = SHAPE_BY_NAME.get(String(shapeName));
    if (!spec) return refuse("That shape is not offered.");
    const last = node.defs.at(-1);
    const changes = [];
    if (!last) {
      const first = node.refs[0];
      const at = spec.open ? first.idTo : first.cls?.to || first.idTo;
      changes.push({
        from: at,
        to: at,
        insert: spec.open
          ? `${spec.open}"${escapeLabel(node.id)}"${spec.close}`
          : `@{ shape: ${spec.at} }`,
      });
    } else if (last.def.kind === "at") {
      const value = last.def.shapeValue;
      if (value)
        changes.push({ from: value.from, to: value.to, insert: spec.at });
      else {
        const at = skipSpaces(text, last.def.content.from);
        const rest = text.slice(at, last.def.content.to).trim();
        changes.push({
          from: at,
          to: at,
          insert: rest ? `shape: ${spec.at}, ` : `shape: ${spec.at} `,
        });
      }
    } else {
      const { open, label, close } = last.def;
      const raw = text.slice(label.from, label.to);
      const display = decodeLabel(raw);
      const cls = last.cls ? text.slice(last.cls.from, last.cls.to) : "";
      if (!spec.open)
        changes.push({
          from: open.from,
          to: last.cls ? last.cls.to : close.to,
          insert: `${cls}@{ shape: ${spec.at}, label: "${escapeLabel(display)}" }`,
        });
      else if (last.def.quoted || PLAIN_LABEL.test(raw)) {
        changes.push({ from: open.from, to: open.to, insert: spec.open });
        changes.push({ from: close.from, to: close.to, insert: spec.close });
      } else
        changes.push({
          from: open.from,
          to: close.to,
          insert: `${spec.open}"${escapeLabel(display)}"${spec.close}`,
        });
    }
    return finish(
      text,
      model,
      changes,
      (s) => ({
        ...s,
        nodes: replaceIn(s.nodes, nodeKey(node), nodeKey(node, spec.name)),
      }),
      { kind: "node", id: node.id },
    );
  });

  function newNodeParts(text, options) {
    const checked = checkedLabel(options?.label ?? NEW_LABEL, {
      required: true,
    });
    if (checked.error) return checked;
    const shape = SHAPE_BY_NAME.has(options?.shape) ? options.shape : "process";
    const id = freshId(text);
    return {
      id,
      shape,
      label: checked.label,
      written: `${id}${shapeText(shape, checked.escaped)}`,
    };
  }

  const addNode = edit((text, model, options = {}) => {
    const parts = newNodeParts(text, options);
    if (parts.error) return parts;
    return finish(
      text,
      model,
      [insertAtEnd(text, model, parts.written)],
      (s) => ({
        ...s,
        nodes: [...s.nodes, `${parts.id}|${parts.shape}|${parts.label}`],
      }),
      { kind: "node", id: parts.id },
    );
  });

  function edgeLabelText(value) {
    const checked = checkedLabel(value, { required: false });
    if (checked.error) return checked;
    return { ...checked, pipe: checked.label ? `|"${checked.escaped}"|` : "" };
  }

  const addConnectedNode = edit((text, model, fromId, options = {}) => {
    const found = usable(model, fromId);
    if (found.error) return found;
    const parts = newNodeParts(text, options);
    if (parts.error) return parts;
    const edgeLabel = edgeLabelText(options.edgeLabel);
    if (edgeLabel.error) return edgeLabel;
    const home = homeStatement(found.node);
    if (model.numberedLinkStyle && edgesAfter(model, home.end))
      return refuse(LINK_STYLE_REFUSAL);
    const line = `${found.node.id} -->${edgeLabel.pipe} ${parts.written}`;
    return finish(
      text,
      model,
      [insertAfter(text, home, line)],
      (s) => ({
        ...s,
        nodes: [...s.nodes, `${parts.id}|${parts.shape}|${parts.label}`],
        edges: [
          ...s.edges,
          `${found.node.id}>${parts.id}|-->|${edgeLabel.label}`,
        ],
      }),
      { kind: "node", id: parts.id },
    );
  });

  const connect = edit((text, model, fromId, toId, options = {}) => {
    const from = usable(model, fromId);
    if (from.error) return from;
    const to = usable(model, toId);
    if (to.error) return to;
    const edgeLabel = edgeLabelText(options.label);
    if (edgeLabel.error) return edgeLabel;
    const home = homeStatement(from.node);
    if (model.numberedLinkStyle && edgesAfter(model, home.end))
      return refuse(LINK_STYLE_REFUSAL);
    const change = insertAfter(
      text,
      home,
      `${from.node.id} -->${edgeLabel.pipe} ${to.node.id}`,
    );
    const line = lineAtOffset(lineStarts(text), change.from) + 1;
    return finish(
      text,
      model,
      [change],
      (s) => ({
        ...s,
        edges: [
          ...s.edges,
          `${from.node.id}>${to.node.id}|-->|${edgeLabel.label}`,
        ],
      }),
      (after) => {
        const edge = after.edges.find(
          (e) =>
            e.line === line && e.from === from.node.id && e.to === to.node.id,
        );
        return edge ? { kind: "edge", id: edge.id } : null;
      },
    );
  });

  // -- Cutting a chain ---------------------------------------------------------
  //
  // A chain statement with a node or a connection taken out becomes the
  // pieces either side of the cut, each on a line of its own; a reversed
  // connection becomes a piece of its own between them. A piece left with
  // one node and no connection is kept only where it gives a node its
  // shape or class, or where the node would otherwise vanish.

  function groupText(text, group, dropId) {
    const refs = dropId
      ? group.refs.filter((ref) => ref.id !== dropId)
      : group.refs;
    if (refs.length === group.refs.length)
      return { refs, text: text.slice(group.from, group.to) };
    return {
      refs,
      text: refs.map((ref) => text.slice(ref.from, ref.to)).join(" & "),
    };
  }

  function chainPieces(
    text,
    statement,
    { dropId = null, dropLink = -1, reverseLink = -1 },
  ) {
    const groups = statement.groups.map((group) =>
      groupText(text, group, dropId),
    );
    const pieces = [];
    let current = { parts: [], refs: [], links: 0 };
    const startPiece = (index) => {
      current = { parts: [], refs: [], links: 0 };
      if (groups[index].refs.length) {
        current.parts.push(groups[index].text);
        current.refs.push(...groups[index].refs);
        current.last = statement.groups[index].to;
      }
    };
    startPiece(0);
    statement.links.forEach((link, index) => {
      const next = index + 1;
      const cut =
        index === dropLink ||
        index === reverseLink ||
        !groups[index].refs.length ||
        !groups[next].refs.length;
      if (cut) {
        if (current.parts.length) pieces.push(current);
        if (index === reverseLink) {
          const a = statement.groups[index].refs[0].id;
          const b = statement.groups[next].refs[0].id;
          pieces.push({
            parts: [`${b} ${text.slice(link.from, link.to)} ${a}`],
            refs: [],
            ids: [a, b],
            links: 1,
          });
        }
        startPiece(next);
        return;
      }
      current.parts.push(
        text.slice(current.last, link.from),
        text.slice(link.from, link.to),
        text.slice(link.to, statement.groups[next].from),
        groups[next].text,
      );
      current.refs.push(...groups[next].refs);
      current.links += 1;
      current.last = statement.groups[next].to;
    });
    if (current.parts.length) pieces.push(current);
    return pieces.map((piece) => ({
      text: piece.parts.join(""),
      ids: piece.ids || piece.refs.map((ref) => ref.id),
      lone: piece.links === 0,
      carries: piece.refs.some((ref) => ref.def || ref.cls),
    }));
  }

  // The changes for chain statements cut as `cuts` says ({ statement,
  // options } each), dropping lone pieces whose nodes live on elsewhere.
  function cutChains(text, model, cuts) {
    const cutSet = new Set(cuts.map((cut) => cut.statement));
    const kept = new Set();
    for (const statement of model.statements)
      if (statement.kind === "chain" && !cutSet.has(statement))
        for (const group of statement.groups)
          for (const ref of group.refs) kept.add(ref.id);
    const all = cuts.map((cut) => ({
      cut,
      pieces: chainPieces(text, cut.statement, cut.options),
    }));
    for (const { pieces } of all)
      for (const piece of pieces)
        if (!piece.lone) for (const id of piece.ids) kept.add(id);
    const changes = [];
    for (const { cut, pieces } of all) {
      const chosen = pieces.filter((piece) => {
        if (!piece.lone) return true;
        const needed = piece.carries || piece.ids.some((id) => !kept.has(id));
        if (needed) for (const id of piece.ids) kept.add(id);
        return needed;
      });
      const { statement } = cut;
      if (!chosen.length) changes.push(removeStatement(text, statement));
      else
        changes.push({
          from: statement.from,
          to: statement.to,
          insert: chosen
            .map((piece) => piece.text)
            .join(`${eolOf(text)}${indentOf(text, statement)}`),
        });
    }
    return changes;
  }

  const deleteNode = edit((text, model, id) => {
    const found = usable(model, id);
    if (found.error) return found;
    const { node } = found;
    const touching = model.edges.filter(
      (e) => e.from === node.id || e.to === node.id,
    );
    if (model.numberedLinkStyle && touching.length)
      return refuse(LINK_STYLE_REFUSAL);
    const statements = [...new Set(node.refs.map((ref) => ref.statement))];
    const changes = cutChains(
      text,
      model,
      statements.map((statement) => ({
        statement,
        options: { dropId: node.id },
      })),
    );
    for (const statement of model.statements) {
      if (statement.kind !== "decoration") continue;
      const named = statement.targets.filter((t) => t.id === node.id);
      if (!named.length) continue;
      const rest = statement.targets.filter((t) => t.id !== node.id);
      if (statement.keyword === "class" && rest.length)
        changes.push({
          from: statement.list.from,
          to: statement.list.to,
          insert: rest.map((t) => t.id).join(","),
        });
      else changes.push(removeStatement(text, statement));
    }
    return finish(
      text,
      model,
      changes,
      (s) => ({
        ...s,
        nodes: without(s.nodes, [nodeKey(node)]),
        edges: without(
          s.edges,
          touching.map((edge) => edgeKey(edge)),
        ),
      }),
      null,
    );
  });

  const deleteEdge = edit((text, model, edgeId) => {
    const found = usableEdge(model, edgeId);
    if (found.error) return found;
    const { edge } = found;
    if (model.numberedLinkStyle) return refuse(LINK_STYLE_REFUSAL);
    const changes = cutChains(text, model, [
      { statement: edge.statement, options: { dropLink: edge.linkIndex } },
    ]);
    return finish(
      text,
      model,
      changes,
      (s) => ({ ...s, edges: without(s.edges, [edgeKey(edge)]) }),
      null,
    );
  });

  const setEdgeLabel = edit((text, model, edgeId, value) => {
    const found = usableEdge(model, edgeId);
    if (found.error) return found;
    const { edge } = found;
    const checked = edgeLabelText(value);
    if (checked.error) return checked;
    const { link } = edge;
    const quoted = `"${checked.escaped}"`;
    let change;
    if (link.kind === "pipe")
      change = checked.label
        ? { from: link.label.from, to: link.label.to, insert: quoted }
        : { from: link.arrowTo, to: link.pipe.to, insert: "" };
    else if (link.kind === "inline")
      change = checked.label
        ? { from: link.label.from, to: link.label.to, insert: quoted }
        : { from: link.from, to: link.to, insert: link.plain };
    else
      change = { from: link.arrowTo, to: link.arrowTo, insert: checked.pipe };
    return finish(
      text,
      model,
      [change],
      (s) => ({
        ...s,
        edges: replaceIn(s.edges, edgeKey(edge), edgeKey(edge, checked.label)),
      }),
      (after) => {
        const same = after.edges.find(
          (e) =>
            e.line === edge.line && e.from === edge.from && e.to === edge.to,
        );
        return { kind: "edge", id: same ? same.id : edge.id };
      },
    );
  });

  const reverseEdge = edit((text, model, edgeId) => {
    const found = usableEdge(model, edgeId);
    if (found.error) return found;
    const { edge } = found;
    if (edge.from === edge.to)
      return refuse("This connection starts and ends at the same node.");
    const { statement } = edge;
    let changes;
    if (statement.links.length === 1) {
      const [a, b] = statement.groups;
      changes = [
        { from: a.from, to: a.to, insert: text.slice(b.from, b.to) },
        { from: b.from, to: b.to, insert: text.slice(a.from, a.to) },
      ];
    } else
      changes = cutChains(text, model, [
        { statement, options: { reverseLink: edge.linkIndex } },
      ]);
    return finish(
      text,
      model,
      changes,
      (s) => ({
        ...s,
        edges: replaceIn(
          s.edges,
          edgeKey(edge),
          edgeKey(edge, edge.label, edge.to, edge.from),
        ),
      }),
      (after) => {
        // The turned connection: on the line it was on, or the nearest after.
        const turned = after.edges
          .filter(
            (e) =>
              e.from === edge.to &&
              e.to === edge.from &&
              e.label === edge.label &&
              e.line >= edge.line,
          )
          .sort((a, b) => a.line - b.line)[0];
        return turned ? { kind: "edge", id: turned.id } : null;
      },
    );
  });

  window.MIDENA_FLOWCHART = Object.freeze({
    MAX_LABEL,
    SHAPES,
    parseFlowchart,
    printFlowchart,
    applyChanges,
    normaliseLabel,
    escapeLabel,
    decodeLabel,
    renameNode,
    setNodeShape,
    addNode,
    addConnectedNode,
    connect,
    deleteNode,
    deleteEdge,
    setEdgeLabel,
    reverseEdge,
  });
})();
