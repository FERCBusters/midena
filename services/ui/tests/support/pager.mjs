// The design system's pager as the pages get it: the real code, from the
// pinned package the UI build vendors (services/ui/node_modules, which
// `npm ci --prefix services/ui --ignore-scripts` installs and the image build
// checks against its reviewed tree), handed to the page as mosp-shell.js
// hands it (window.mospUi.createPager).
import { readFile } from "node:fs/promises";

const SOURCE = new URL(
  "../../node_modules/@fercbusters/mosp-design-system/src/js/230-pager.js",
  import.meta.url,
);

const source = await readFile(SOURCE, "utf8").catch(() => {
  throw new Error(
    "The design system's pager is not installed: npm ci --prefix services/ui --ignore-scripts",
  );
});

export function installPager(window) {
  const pager = window.eval(
    `(() => {\n${source.replace(/^export /gm, "")}\nreturn { createPager, pagerState };\n})()`,
  );
  window.mospUi = Object.assign(window.mospUi || {}, pager);
}
