// The diagram page's source editor: CodeMirror 6 (vendored as
// window.CodeMirror, public/vendor/codemirror/) over the panel's text area,
// with line numbers, undo history, find and replace, line commands,
// bracket matching, a highlighter for each syntax and the live check's
// problems in the gutter. Without CodeMirror the text area itself is the
// editor, with the same functions.
//
// The text area stays the form's value: CodeMirror writes its text there
// on every change, so whatever reads the text area reads the editor. Text
// enters CodeMirror only as a document, never as markup; problems and
// labels are plain strings.
//
// window.MIDENA_SOURCE_EDITOR.create(textarea, options) returns the editor:
//   text()                       the text
//   setText(text, { undoable })  replaces it; an undoable replacement is one
//                                step of the history, any other starts a
//                                fresh history; neither calls onChange
//   change(from, to, insert, { select })
//                                one undoable edit, as typing makes it
//   changes([{ from, to, insert }])
//                                several replacements, offsets into the
//                                current text, as one undoable edit
//   insertStatement(text, cursor)
//                                a statement on a line of its own at the
//                                cursor, the cursor `cursor` characters in
//   selectLine(line)             selects a line (counted from 1) and shows it
//   cursorLine()                 the line the cursor is on
//   setReadOnly(readOnly)
//   setProblems(problems)        [{ line, severity, message, fix }] marked
//                                in the gutter and under the line
//   focus(), undo(), redo(), openSearch(replace)
//   codeMirror                   whether CodeMirror is the editor
// options: { language: "sequence" | "flowchart", label, onChange(),
//            onCursorLine(line), commands: { validate(), insert() } }
(() => {
  // -- Highlighters --------------------------------------------------------
  //
  // Each reads a line from its start, one token at a time; every token
  // consumes at least one character and every pattern is anchored, so a
  // line is read in linear time.

  const SEQUENCE_KEYWORD =
    /^(?:participant(?::[A-Za-z]+)?|actor|database|boundary|control|entity|collections|queue|create|destroy(?:after|silent)?|activate|deactivate(?:after)?|autonumber|title|note|ref|state|over|left of|right of|alt|else|opt|loop|par|and|critical|option|break|rect|box|participantgroup|group|end(?: note| ref)?|as|sequenceDiagram)\b/i;
  const SEQUENCE_ARROW =
    /^(?:<<-->>|<<->>|<<--|<<-|<-->|<->|<--|<-|-->>|->>|-->|->|--[xX)]|-[xX)]|x--|x-)[+\-*]?/;

  const SEQUENCE_PARSER = {
    name: "midena-sequence",
    startState: () => ({ text: false, start: true }),
    token(stream, state) {
      if (stream.sol()) {
        state.text = false;
        state.start = true;
      }
      if (stream.eatSpace()) return null;
      if (state.text) {
        stream.skipToEnd();
        return "string";
      }
      if (
        state.start &&
        (stream.match("#") || stream.match("//") || stream.match("%%"))
      ) {
        stream.skipToEnd();
        return "comment";
      }
      const start = state.start;
      state.start = false;
      if (start && stream.match(SEQUENCE_KEYWORD)) return "keyword";
      if (stream.match(SEQUENCE_ARROW)) return "operator";
      if (stream.eat(":")) {
        state.text = true;
        return "punctuation";
      }
      if (stream.match(/^"[^"]*"?/)) return "string";
      if (stream.match(/^[^\s:"<>-]+/)) return "variableName";
      stream.next();
      return null;
    },
    languageData: { commentTokens: { line: "#" } },
  };

  const FLOWCHART_KEYWORD =
    /^(?:flowchart|graph|subgraph|end|direction|classDef|class|style|linkStyle|click|accTitle|accDescr)\b/;
  const FLOWCHART_DIRECTION = /^(?:TB|TD|BT|RL|LR)\b/;
  const FLOWCHART_ARROW = /^(?:<?(?:-{2,}|={2,}|-\.+-|~{3,})[>xo]?|-\.|--|==)/;
  const CLOSER = { "[": "]", "(": ")", "{": "}", ">": "]" };

  const FLOWCHART_PARSER = {
    name: "midena-flowchart",
    startState: () => ({ closer: "", pipe: false, start: true }),
    token(stream, state) {
      // A label left open closes with its line.
      if (stream.sol())
        Object.assign(state, { start: true, closer: "", pipe: false });
      if (state.closer) {
        // A label runs to its closing bracket; a quoted one to its quote.
        if (stream.match(/^"[^"]*"?/)) return "string";
        if (stream.match(/^[^"\])}]+/)) return "string";
        stream.eatWhile(/[\])}/\\]/);
        state.closer = "";
        return "bracket";
      }
      if (state.pipe) {
        if (stream.skipTo("|")) stream.next();
        else stream.skipToEnd();
        state.pipe = false;
        return "string";
      }
      if (stream.eatSpace()) return null;
      const start = state.start;
      state.start = false;
      if (start) {
        if (stream.match("%%")) {
          stream.skipToEnd();
          return "comment";
        }
        if (stream.match(FLOWCHART_KEYWORD)) return "keyword";
      }
      if (stream.match(FLOWCHART_DIRECTION)) return "atom";
      if (stream.match(FLOWCHART_ARROW)) {
        if (stream.peek() === "|") {
          stream.next();
          state.pipe = true;
        }
        return "operator";
      }
      if (stream.match(":::")) {
        stream.match(/^[\w-]+/);
        return "meta";
      }
      const ch = stream.peek();
      if (CLOSER[ch]) {
        stream.eatWhile(/[[({>/\\]/);
        state.closer = CLOSER[ch];
        return "bracket";
      }
      if (stream.match(/^[\p{L}\p{N}_]+/u)) return "variableName";
      if (stream.eat(/[&;]/)) return "punctuation";
      stream.next();
      return null;
    },
    languageData: { commentTokens: { line: "%%" } },
  };

  const PARSERS = { sequence: SEQUENCE_PARSER, flowchart: FLOWCHART_PARSER };

  // -- Shared ---------------------------------------------------------------

  // The offsets of the start and end of line `line` (counted from 1) of
  // `text`, clamped to the text.
  function lineBounds(text, line) {
    let start = 0;
    for (let n = 1; n < line; n += 1) {
      const next = text.indexOf("\n", start);
      if (next < 0) break;
      start = next + 1;
    }
    const end = text.indexOf("\n", start);
    return { from: start, to: end < 0 ? text.length : end };
  }

  function lineOfOffset(text, offset) {
    let line = 1;
    for (
      let at = text.indexOf("\n");
      at >= 0 && at < offset;
      at = text.indexOf("\n", at + 1)
    )
      line += 1;
    return line;
  }

  // Where a statement goes: on the cursor's line when it is blank, else on
  // a new line after it.
  function statementPlace(text, offset) {
    const { from, to } = lineBounds(text, lineOfOffset(text, offset));
    const line = text.slice(from, to);
    if (!line.trim()) return { from, to, before: "", indent: line };
    const indent = line.slice(0, line.length - line.trimStart().length);
    return { from: to, to, before: "\n", indent };
  }

  // -- CodeMirror -----------------------------------------------------------

  function codeMirrorEditor(CM, textarea, options) {
    const readOnly = new CM.Compartment();
    let quiet = false;
    let lastLine = 0;
    const notify = () => {
      const line = cursorLine();
      if (line === lastLine) return;
      lastLine = line;
      options.onCursorLine?.(line);
    };
    const commands = options.commands || {};
    const run = (command) => () => {
      if (!command) return false;
      command();
      return true;
    };
    const openReplace = (view) => {
      CM.openSearchPanel(view);
      const field = view.dom.querySelector(".cm-search [name=replace]");
      field?.focus();
      field?.select?.();
      return true;
    };
    const extensions = [
      CM.lineNumbers(),
      CM.highlightActiveLineGutter(),
      CM.highlightActiveLine(),
      CM.drawSelection(),
      CM.history(),
      CM.bracketMatching(),
      CM.search({ top: true }),
      CM.lintGutter(),
      CM.StreamLanguage.define(PARSERS[options.language]),
      CM.syntaxHighlighting(CM.classHighlighter),
      CM.EditorView.lineWrapping,
      CM.EditorView.contentAttributes.of({
        "aria-label": options.label || "Diagram source",
        spellcheck: "false",
        autocapitalize: "off",
        autocorrect: "off",
      }),
      readOnly.of(CM.EditorState.readOnly.of(false)),
      CM.Prec.high(
        CM.keymap.of([
          {
            key: "Mod-Enter",
            run: run(commands.validate),
            preventDefault: true,
          },
          // Ctrl+Space on every system: a Mac keeps Cmd+Space for itself.
          { key: "Mod-Space", run: run(commands.insert) },
          { key: "Ctrl-Space", run: run(commands.insert) },
          { key: "Mod-h", run: openReplace, preventDefault: true },
          { key: "Mod-Shift-z", run: CM.redo, preventDefault: true },
          { key: "Ctrl-y", run: CM.redo, preventDefault: true },
        ]),
      ),
      CM.keymap.of([
        ...CM.defaultKeymap,
        ...CM.historyKeymap,
        ...CM.searchKeymap,
        ...CM.lintKeymap,
      ]),
      CM.EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          textarea.value = update.state.doc.toString();
          if (!quiet) options.onChange?.();
        }
        if (update.docChanged || update.selectionSet) notify();
      }),
    ];
    const state = (doc) => CM.EditorState.create({ doc, extensions });
    const host = document.createElement("div");
    host.className = "source-editor";
    textarea.after(host);
    const view = new CM.EditorView({
      state: state(textarea.value),
      parent: host,
    });
    textarea.hidden = true;
    textarea.tabIndex = -1;
    textarea.setAttribute("aria-hidden", "true");
    // Whatever writes the text area and says so (an input event) edits the
    // document, as typing would.
    textarea.addEventListener("input", () => {
      const next = textarea.value;
      if (next !== text()) change(0, view.state.doc.length, next);
    });

    function text() {
      return view.state.doc.toString();
    }

    function cursorLine() {
      return view.state.doc.lineAt(view.state.selection.main.head).number;
    }

    function silently(spec) {
      quiet = true;
      try {
        view.dispatch(spec);
      } finally {
        quiet = false;
      }
    }

    function setText(next, { undoable = false } = {}) {
      const doc = String(next ?? "");
      if (undoable) {
        if (doc !== text())
          silently({
            changes: { from: 0, to: view.state.doc.length, insert: doc },
            selection: { anchor: 0 },
            userEvent: "input.replace",
          });
        textarea.value = doc;
        return;
      }
      const wasReadOnly = view.state.readOnly;
      view.setState(state(doc));
      if (wasReadOnly) setReadOnly(true);
      textarea.value = doc;
      lastLine = 0;
      notify();
    }

    function change(from, to, insert, { select = null } = {}) {
      const length = view.state.doc.length;
      const start = Math.max(0, Math.min(from, length));
      const end = Math.max(start, Math.min(to, length));
      view.dispatch({
        changes: { from: start, to: end, insert },
        selection: select
          ? { anchor: select.anchor, head: select.head ?? select.anchor }
          : undefined,
        scrollIntoView: true,
        userEvent: "input",
      });
    }

    function changes(list) {
      const length = view.state.doc.length;
      const specs = [...list]
        .map(({ from, to, insert }) => {
          const start = Math.max(0, Math.min(from, length));
          return {
            from: start,
            to: Math.max(start, Math.min(to, length)),
            insert,
          };
        })
        .sort((a, b) => a.from - b.from);
      if (!specs.length) return;
      view.dispatch({
        changes: specs,
        scrollIntoView: true,
        userEvent: "input",
      });
    }

    function insertStatement(statement, cursor) {
      const place = statementPlace(text(), view.state.selection.main.head);
      const body = String(statement).split("\n").join(`\n${place.indent}`);
      const insert = `${place.before}${place.indent}${body}`;
      const lead = place.before.length + place.indent.length;
      const before = String(statement).slice(0, cursor);
      const extra = (before.match(/\n/g) || []).length * place.indent.length;
      change(place.from, place.to, insert, {
        select: { anchor: place.from + lead + cursor + extra },
      });
      view.focus();
    }

    function selectLine(line) {
      const doc = view.state.doc;
      const target = doc.line(Math.max(1, Math.min(line, doc.lines)));
      view.dispatch({
        selection: { anchor: target.from, head: target.to },
        scrollIntoView: true,
      });
    }

    function setReadOnly(flag) {
      view.dispatch({
        effects: readOnly.reconfigure(
          CM.EditorState.readOnly.of(Boolean(flag)),
        ),
      });
      view.contentDOM.setAttribute("aria-readonly", flag ? "true" : "false");
    }

    function setProblems(problems) {
      const doc = view.state.doc;
      const diagnostics = [];
      for (const problem of problems || []) {
        if (!problem.line || problem.line > doc.lines) continue;
        const line = doc.line(problem.line);
        const diagnostic = {
          from: line.from,
          to: line.to,
          severity: problem.severity,
          message: problem.message,
        };
        if (problem.fix)
          diagnostic.actions = [
            { name: problem.fix.label, apply: () => problem.fix.apply() },
          ];
        diagnostics.push(diagnostic);
      }
      view.dispatch(CM.setDiagnostics(view.state, diagnostics));
    }

    return Object.freeze({
      codeMirror: true,
      text,
      setText,
      change,
      changes,
      insertStatement,
      selectLine,
      cursorLine,
      setReadOnly,
      setProblems,
      focus: () => view.focus(),
      undo: () => CM.undo(view),
      redo: () => CM.redo(view),
      openSearch: (replace) =>
        replace ? openReplace(view) : CM.openSearchPanel(view),
    });
  }

  // -- The text area alone --------------------------------------------------

  function plainEditor(textarea, options) {
    let lastLine = 0;
    const commands = options.commands || {};
    const text = () => textarea.value;
    const cursorLine = () => lineOfOffset(text(), textarea.selectionStart || 0);
    const notify = () => {
      const line = cursorLine();
      if (line === lastLine) return;
      lastLine = line;
      options.onCursorLine?.(line);
    };
    textarea.addEventListener("input", () => {
      options.onChange?.();
      notify();
    });
    for (const type of ["keyup", "click", "select"])
      textarea.addEventListener(type, notify);
    textarea.addEventListener("keydown", (event) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key === "Enter" && commands.validate) {
        event.preventDefault();
        commands.validate();
      } else if (event.key === " " && commands.insert) {
        event.preventDefault();
        commands.insert();
      }
    });

    function change(from, to, insert, { select = null } = {}) {
      const value = text();
      textarea.value = value.slice(0, from) + insert + value.slice(to);
      const caret = select ? select.anchor : from + insert.length;
      textarea.setSelectionRange?.(caret, select?.head ?? caret);
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }

    return Object.freeze({
      codeMirror: false,
      text,
      setText(next) {
        textarea.value = String(next ?? "");
        lastLine = 0;
      },
      change,
      changes(list) {
        if (!list.length) return;
        let value = text();
        for (const { from, to, insert } of [...list].sort(
          (a, b) => b.from - a.from,
        ))
          value = value.slice(0, from) + insert + value.slice(to);
        textarea.value = value;
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
      },
      insertStatement(statement, cursor) {
        const place = statementPlace(text(), textarea.selectionStart || 0);
        const body = String(statement).split("\n").join(`\n${place.indent}`);
        const lead = place.before.length + place.indent.length;
        const before = String(statement).slice(0, cursor);
        const extra = (before.match(/\n/g) || []).length * place.indent.length;
        change(place.from, place.to, `${place.before}${place.indent}${body}`, {
          select: { anchor: place.from + lead + cursor + extra },
        });
        textarea.focus();
      },
      selectLine(line) {
        const { from, to } = lineBounds(text(), line);
        textarea.setSelectionRange?.(from, to);
        notify();
      },
      cursorLine,
      setReadOnly(flag) {
        textarea.readOnly = Boolean(flag);
      },
      setProblems() {},
      focus: () => textarea.focus(),
      undo: () => false,
      redo: () => false,
      openSearch: () => false,
    });
  }

  // The editor for `textarea`: CodeMirror when the page loaded it, else the
  // text area itself.
  function create(textarea, options = {}) {
    const CM = window.CodeMirror;
    const editor =
      CM && typeof CM.EditorView === "function"
        ? codeMirrorEditor(CM, textarea, options)
        : plainEditor(textarea, options);
    return editor;
  }

  window.MIDENA_SOURCE_EDITOR = Object.freeze({
    create,
    lineBounds,
    statementPlace,
  });
})();
