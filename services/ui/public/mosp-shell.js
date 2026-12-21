import {
  clearCachedMe,
  initNavbar,
  renderTaxonomyPillsBrowser,
  safeExternalHref,
  applyTheme,
  THEMES,
  mountFolderTree,
  FOLDER_ALL,
  FOLDER_UNFILED,
  mountFeatureSettings,
  createPager,
  notify,
  toast,
} from "/vendor/mosp-design-system/app.js";

// Mount the unified navbar for legacy (non-module) pages.
// Pages should include:
//  - <div id="navbar"></div>
//  - <script src="/mosp-ui-config.js"></script>
//  - <script src="/vendor/bootstrap/bootstrap.bundle.min.js"></script>
//  - <script type="module" src="/mosp-shell.js"></script>
//  - page scripts that use window.mospUi as `defer` scripts after it, so they
//    run after this module, in document order

// Expose reusable UI helpers to non-module page scripts.
window.mospUi = window.mospUi || {};
window.mospUi.renderTaxonomyPillsBrowser = renderTaxonomyPillsBrowser;
window.mospUi.safeExternalHref = safeExternalHref;
window.mospUi.applyTheme = applyTheme;
window.mospUi.THEMES = THEMES;
// The folder tree beside the diagram list, shared with KEEN's documents.
window.mospUi.mountFolderTree = mountFolderTree;
window.mospUi.FOLDER_ALL = FOLDER_ALL;
window.mospUi.FOLDER_UNFILED = FOLDER_UNFILED;
// The Administration page's feature switches, shared with KEEN and OSPMAE.
window.mospUi.mountFeatureSettings = mountFeatureSettings;
// The navbar keeps the signed-in user for a minute per tab; a page that
// changes what the navbar shows (such as the Features tab) clears it.
window.mospUi.clearCachedMe = clearCachedMe;
// First, Previous, Next and Last above and below every paged list.
window.mospUi.createPager = createPager;
// What an action did, in sight wherever the page is scrolled (app.js's toast).
window.mospUi.notify = notify;
window.mospUi.toast = toast;

initNavbar().catch((err) => {
  console.error("MOSP navbar init failed", err);
});
