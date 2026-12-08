// The design system's folder tree as the pages get it: the real code, from
// the pinned package the UI build vendors (services/ui/node_modules, which
// `npm ci --prefix services/ui --ignore-scripts` installs and the image build
// checks against its reviewed tree), handed to the page as mosp-shell.js
// hands it (window.mospUi). Only the modal dialog, which jsdom lacks, is
// supplied.
import { readFile } from "node:fs/promises";

const SOURCE = new URL(
  "../../node_modules/@fercbusters/mosp-design-system/src/js/200-folder-tree.js",
  import.meta.url,
);

const source = await readFile(SOURCE, "utf8").catch(() => {
  throw new Error(
    "The design system is not installed: npm ci --prefix services/ui --ignore-scripts",
  );
});

export function installFolderTree(window) {
  const tree = window.eval(
    `(() => {\n${source.replace(/^export /gm, "")}\nreturn { mountFolderTree, FOLDER_ALL, FOLDER_UNFILED };\n})()`,
  );
  window.mospUi = Object.assign(window.mospUi || {}, tree);
  window.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  window.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
}
