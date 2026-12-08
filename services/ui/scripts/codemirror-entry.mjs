// The part of CodeMirror 6 the diagram page's source editor
// (public/pages/source-editor.js) uses, bundled by
// scripts/codemirror-bundle.mjs into one classic script that exposes
// window.CodeMirror. Only what is named here ships: no autocompletion, no
// tooltips that render HTML and no language packages beyond the stream
// parser the editor's two highlighters use.
export {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
} from "@codemirror/state";
export {
  Decoration,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
export {
  defaultKeymap,
  history,
  historyKeymap,
  redo,
  undo,
} from "@codemirror/commands";
export {
  closeSearchPanel,
  openSearchPanel,
  search,
  searchKeymap,
} from "@codemirror/search";
export {
  diagnosticCount,
  forEachDiagnostic,
  lintGutter,
  lintKeymap,
  setDiagnostics,
} from "@codemirror/lint";
export {
  StreamLanguage,
  bracketMatching,
  syntaxHighlighting,
} from "@codemirror/language";
export { classHighlighter } from "@lezer/highlight";
