// The part of @maxgraph/core the canvas editor (public/pages/canvas-editor.js)
// uses, bundled by scripts/maxgraph-bundle.mjs into one classic script that
// exposes window.MaxGraph. Only what is named here ships; the tooltip and
// pop-up menu plugins, which write strings as HTML, are left out on purpose.
export {
  CellEditorHandler,
  Clipboard,
  ConnectionHandler,
  FitPlugin,
  Graph,
  ImageExport,
  InternalEvent,
  KeyHandler,
  ModelXmlSerializer,
  PanningHandler,
  RubberBandHandler,
  SelectionCellsHandler,
  SelectionHandler,
  SvgCanvas2D,
  UndoManager,
  gestureUtils,
} from "@maxgraph/core";
