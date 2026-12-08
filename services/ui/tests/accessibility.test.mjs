// What every page owes people using a keyboard or a screen reader: each
// button has a name, each dialog a title it is labelled by, focus enters a
// dialog and returns to what opened it, and Escape leaves the flowchart's
// floating toolbar for the drawing. Less motion is honoured by scripts as
// well as styles.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { accessibleName, unnamedButtons } from "./support/accessible-names.mjs";
import { loadPage } from "./support/load-page.mjs";
import { details, editorPage } from "./support/editor-page.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const BOOTSTRAP = new URL(
  "../node_modules/bootstrap/dist/js/bootstrap.bundle.js",
  import.meta.url,
);

async function pages() {
  const names = (await readdir(publicRoot)).filter((name) =>
    name.endsWith(".html"),
  );
  return Promise.all(
    names.map(async (name) => [
      name,
      new JSDOM(await readFile(new URL(name, publicRoot), "utf8")).window
        .document,
    ]),
  );
}

// --- Names ------------------------------------------------------------------

test("every button in every page's markup has a name", async () => {
  for (const [name, doc] of await pages())
    assert.deepEqual(unnamedButtons(doc), [], name);
});

test("the check finds an icon-only button and accepts each way of naming one", () => {
  const doc = new JSDOM(`
    <button id="bare"><i class="bi bi-zoom-in" aria-hidden="true"></i></button>
    <button id="hiddenText"><i class="bi bi-x"></i><span class="visually-hidden">Close</span></button>
    <button id="labelled" aria-label="Zoom in"><i class="bi bi-zoom-in"></i></button>
    <button id="titled" title="Zoom in"><i class="bi bi-zoom-in"></i></button>
    <span id="caption">Inspector</span><button id="by" aria-labelledby="caption"></button>
    <button id="onlyHidden"><span aria-hidden="true">×</span></button>`).window
    .document;
  assert.deepEqual(unnamedButtons(doc), ["#bare", "#onlyHidden"]);
  assert.equal(accessibleName(doc.getElementById("hiddenText")), "Close");
  assert.equal(accessibleName(doc.getElementById("by")), "Inspector");
});

// --- Dialogs ----------------------------------------------------------------

// The dialogs in a page without a title they are labelled by.
export function untitledDialogs(doc) {
  return [...doc.querySelectorAll(".modal, dialog")]
    .filter((dialog) => {
      const title = doc.getElementById(
        dialog.getAttribute("aria-labelledby") || "",
      );
      return !title || !dialog.contains(title) || !title.textContent.trim();
    })
    .map((dialog) => dialog.id || dialog.outerHTML.slice(0, 80));
}

test("every dialog is labelled by a title of its own", async () => {
  let dialogs = 0;
  for (const [name, doc] of await pages()) {
    assert.deepEqual(untitledDialogs(doc), [], name);
    dialogs += doc.querySelectorAll(".modal").length;
  }
  assert.ok(dialogs >= 10);
  const broken = new JSDOM(
    '<div class="modal" id="a"><h2>Share</h2></div><div class="modal" id="b" aria-labelledby="t"></div><h2 id="t">Outside</h2>',
  ).window.document;
  assert.deepEqual(untitledDialogs(broken), ["a", "b"]);
});

// A page with the real Bootstrap and, unless `app` is false, app.js.
async function withBootstrap(t, htmlPath, { app = true } = {}) {
  const page = await loadPage(htmlPath, [], {
    withApp: app,
    libraries: [BOOTSTRAP],
  });
  t.after(() => page.close());
  const { window, document } = page;
  const event = (element, name) =>
    new Promise((resolve) =>
      element.addEventListener(name, resolve, { once: true }),
    );
  // Bootstrap waits a moment for its transitions, even where none run.
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  async function openAndEscape(opener, modal) {
    opener.focus();
    assert.equal(document.activeElement, opener);
    const shown = event(modal, "shown.bs.modal");
    window.bootstrap.Modal.getOrCreateInstance(modal).show();
    await shown;
    const inside = modal.contains(document.activeElement);
    const hidden = event(modal, "hidden.bs.modal");
    modal.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await hidden;
    await settle();
    return { inside, focus: document.activeElement };
  }
  return { window, document, openAndEscape };
}

test("a dialog takes the focus, Escape closes it, and the focus goes back to its opener", async (t) => {
  const { document, openAndEscape } = await withBootstrap(t, "diagram.html");
  // A button opens it from code, as the page's scripts do.
  const share = document.getElementById("shareBtn");
  const first = await openAndEscape(
    share,
    document.getElementById("shareModal"),
  );
  assert.equal(first.inside, true);
  assert.equal(first.focus, share);
  // An item of a menu that has closed meanwhile hands the focus to the
  // menu's button.
  const second = await openAndEscape(
    document.getElementById("shortcutsBtn"),
    document.getElementById("shortcutsModal"),
  );
  assert.equal(second.inside, true);
  assert.equal(second.focus, document.getElementById("moreActionsBtn"));
});

test("without app.js a dialog opened from code leaves the focus nowhere", async (t) => {
  // The defect the shared rule removes: Bootstrap returns the focus only
  // for dialogs opened through data-bs-toggle.
  const { document, openAndEscape } = await withBootstrap(t, "diagram.html", {
    app: false,
  });
  const share = document.getElementById("shareBtn");
  const result = await openAndEscape(
    share,
    document.getElementById("shareModal"),
  );
  assert.notEqual(result.focus, share);
});

// --- Motion -----------------------------------------------------------------

test("scripts scroll smoothly only for those who have not asked for less motion", async (t) => {
  for (const reduce of [false, true]) {
    const page = await loadPage("index.html", [], {
      withApp: true,
      setup(window) {
        window.matchMedia = (query) => ({
          matches: reduce && query === "(prefers-reduced-motion: reduce)",
          addEventListener() {},
        });
      },
    });
    t.after(() => page.close());
    assert.equal(page.window.MIDENA.reducedMotion(), reduce);
    assert.equal(
      page.window.MIDENA.scrollBehaviour(),
      reduce ? "auto" : "smooth",
    );
  }
});

// --- The flowchart's floating toolbar ---------------------------------------

test("Escape leaves the flowchart's toolbar for the drawing, or closes its shape menu first", async (t) => {
  const p = await editorPage(
    t,
    details("flowchart", 'flowchart LR\n    A["Start"] --> B["End"]'),
  );
  const bar = p.$("flowchartEditToolbar");
  const menu = p.$("flowchartShapeMenu");
  const escape = (target) =>
    target.dispatchEvent(
      new p.window.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  menu.classList.add("show");
  const item = menu.querySelector("button") || p.$("flowchartShapeBtn");
  item.focus();
  escape(item);
  assert.equal(menu.classList.contains("show"), false);
  assert.equal(p.doc.activeElement, p.$("flowchartShapeBtn"));
  const rename = bar.querySelector('[data-flowchart-edit="rename"]');
  rename.focus();
  escape(rename);
  assert.equal(p.doc.activeElement, p.$("flowchartPreview"));
});
