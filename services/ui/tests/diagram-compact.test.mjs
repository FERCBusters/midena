// The diagram page below the md breakpoint reads first: the drawing takes
// the width with its zoom and pan, the editing controls are collapsed with a
// note that offers them, the header's actions wait in its "⋯" menu, and the
// inspector lies over the page, taking the focus and giving it back. The
// width is a matchMedia stand-in the test changes.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { details, editorPage } from "./support/editor-page.mjs";
import { unnamedButtons } from "./support/accessible-names.mjs";

const FLOWCHART = 'flowchart LR\n    A["Start"] --> B["End"]';
const SEQUENCE = "Alice->Bob: Order\nBob-->Alice: Done";
const NARROW = "(max-width: 767.98px)";

// A screen whose width the test sets: narrow (below md) or not.
function screen(narrow) {
  const listeners = [];
  const state = { narrow };
  return {
    install(window) {
      // Other queries (CodeMirror's print query) never match or change.
      window.matchMedia = (query) => ({
        media: query,
        get matches() {
          return query === NARROW && state.narrow;
        },
        addEventListener: (type, listener) => {
          if (type === "change" && query === NARROW) listeners.push(listener);
        },
        removeEventListener() {},
      });
    },
    set(next) {
      state.narrow = next;
      for (const listener of listeners)
        listener({ type: "change", matches: next, media: NARROW });
    },
  };
}

async function compactPage(t, diagram, { narrow = true, ...options } = {}) {
  const width = screen(narrow);
  const p = await editorPage(t, diagram, {
    ...options,
    setup: (window) => width.install(window),
  });
  const collapsed = () =>
    p.$("diagramWorkspace").classList.contains("editor-collapsed");
  const noteShown = () => !p.$("compactNote").classList.contains("d-none");
  return { ...p, width, collapsed, noteShown };
}

test("below md the drawing comes first, and the source is there when asked for", async (t) => {
  const p = await compactPage(t, details("flowchart", FLOWCHART));
  assert.ok(p.$("diagramWorkspace").classList.contains("compact-view"));
  assert.equal(p.collapsed(), true);
  assert.equal(p.noteShown(), true);
  assert.match(
    p.$("compactNote").textContent,
    /Editing works best on a larger screen/,
  );
  assert.equal(p.$("compactEditBtn").textContent, "Show the source anyway");
  // The inspector waits until asked for.
  assert.ok(p.$("diagramSidebar").classList.contains("d-none"));
  // The drawing keeps its zoom controls.
  assert.ok(p.$("flowchartPreview").querySelector(".midena-viewport-tools"));

  p.$("compactEditBtn").click();
  assert.equal(p.collapsed(), false);
  assert.equal(p.noteShown(), false);
  assert.ok(p.$("flowchartSourcePanel").contains(p.doc.activeElement));
  // The choice lasts for the visit, whatever the width does.
  p.width.set(false);
  assert.equal(
    p.$("diagramWorkspace").classList.contains("compact-view"),
    false,
  );
  assert.equal(p.collapsed(), false);
  p.width.set(true);
  assert.equal(p.collapsed(), false);
  assert.equal(p.noteShown(), false);
  // Collapsing the editor from the menu is a choice too.
  p.$("toggleEditorBtn").click();
  assert.equal(p.collapsed(), true);
  assert.equal(p.noteShown(), true);
  assert.equal(p.errors.length, 0, p.errors.map(String).join("\n"));
});

test("widening brings back the editor a narrow screen collapsed, and narrowing collapses it again", async (t) => {
  const p = await compactPage(t, details("flowchart", FLOWCHART));
  assert.equal(p.collapsed(), true);
  p.width.set(false);
  assert.equal(p.collapsed(), false);
  assert.equal(p.noteShown(), false);
  p.width.set(true);
  assert.equal(p.collapsed(), true);
  assert.equal(p.noteShown(), true);
  // On a wide screen nothing of this shows.
  const wide = await compactPage(t, details("flowchart", FLOWCHART), {
    narrow: false,
  });
  assert.equal(
    wide.$("diagramWorkspace").classList.contains("compact-view"),
    false,
  );
  assert.equal(wide.collapsed(), false);
  assert.equal(wide.noteShown(), false);
});

test("the header's actions wait in its menu, each acting for its button", async (t) => {
  const p = await compactPage(t, details("flowchart", FLOWCHART));
  const items = [...p.doc.querySelectorAll("[data-click-for]")];
  assert.deepEqual(
    items.map((item) => item.dataset.clickFor),
    ["saveBtn", "shareBtn", "exportBtn", "toggleSidebarBtn"],
  );
  for (const item of items) {
    // Each button hides below md; its menu item shows only there.
    const button = p.$(item.dataset.clickFor);
    assert.ok(button.classList.contains("d-none"));
    assert.ok(button.classList.contains("d-md-inline-block"));
    assert.ok(item.closest("li").classList.contains("d-md-none"));
  }
  // An item is offered as its button is.
  p.$("saveBtn").disabled = true;
  p.$("moreActionsBtn").click();
  assert.equal(items[0].disabled, true);
  p.$("saveBtn").disabled = false;
  p.$("moreActionsBtn").click();
  assert.equal(items[0].disabled, false);
  items[1].click();
  await p.settle();
  assert.ok(p.$("shareModal").classList.contains("show"));
});

test("below md the inspector lies over the page, takes the focus and gives it back", async (t) => {
  const p = await compactPage(t, details("flowchart", FLOWCHART));
  const sidebar = p.$("diagramSidebar");
  const item = p.doc.querySelector('[data-click-for="toggleSidebarBtn"]');
  item.focus();
  item.click();
  assert.equal(sidebar.classList.contains("d-none"), false);
  assert.equal(p.doc.activeElement.getAttribute("aria-selected"), "true");
  assert.ok(sidebar.contains(p.doc.activeElement));
  // Its title field and the text alternative are in reach.
  assert.equal(p.$("accessibilitySection").classList.contains("d-none"), false);
  // Escape closes it; the menu it was opened from has closed, so its
  // button has the focus.
  p.doc.activeElement.dispatchEvent(
    new p.window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  assert.equal(sidebar.classList.contains("d-none"), true);
  assert.equal(p.doc.activeElement, p.$("moreActionsBtn"));
  // The close button does the same.
  item.click();
  assert.equal(sidebar.classList.contains("d-none"), false);
  p.$("closeInspectorBtn").click();
  assert.equal(sidebar.classList.contains("d-none"), true);
  // On a wide screen Escape is the page's, not the inspector's.
  p.width.set(false);
  p.$("toggleSidebarBtn").click();
  sidebar.dispatchEvent(
    new p.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(sidebar.classList.contains("d-none"), false);
});

test("someone who may only read a sequence diagram is offered its source", async (t) => {
  const p = await compactPage(
    t,
    details("sequence", SEQUENCE, { can_write: false }),
  );
  assert.equal(p.collapsed(), true);
  assert.equal(p.noteShown(), true);
  assert.equal(p.$("compactEditBtn").textContent, "Show the source anyway");
});

test("every button the editor builds has a name", async (t) => {
  for (const [type, source] of [
    ["flowchart", FLOWCHART],
    ["sequence", SEQUENCE],
  ]) {
    const p = await compactPage(t, details(type, source), { narrow: false });
    assert.ok(p.doc.querySelector(".midena-viewport-tools button"));
    assert.deepEqual(unnamedButtons(p.doc), [], type);
  }
});

// Sizes in styles.css that cannot fit a 360-pixel-wide phone: a minimum
// width or a grid column wider than the screen, or a minimum height in
// pixels taller than a phone's view.
export function unfittingSizes(css) {
  const problems = [];
  const plain = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const pixels = (value, unit) =>
    unit === "rem" ? Number(value) * 16 : Number(value);
  for (const [, property, value] of plain.matchAll(
    // Declarations, not a media query's "(min-width: …)".
    /(?<![(\w-])(min-width|min-height|grid-template-columns)\s*:\s*([^;{}]+)/g,
  )) {
    if (property === "grid-template-columns") {
      for (const [, size, unit] of value.matchAll(
        /minmax\(\s*(\d+(?:\.\d+)?)(px|rem)/g,
      ))
        if (pixels(size, unit) > 160) problems.push(`${property}: ${value}`);
      continue;
    }
    const match = /^(\d+(?:\.\d+)?)(px|rem)\b/.exec(value.trim());
    if (!match) continue;
    const limit = property === "min-width" ? 360 : 480;
    if (pixels(match[1], match[2]) > limit)
      problems.push(`${property}: ${value.trim()}`);
  }
  return problems;
}

test("nothing in styles.css is too wide for a 360-pixel screen or too tall for a phone", async () => {
  const css = await readFile(
    new URL("../public/styles.css", import.meta.url),
    "utf8",
  );
  assert.deepEqual(unfittingSizes(css), []);
  // The fixed heights the editor once had, and a grid that cannot shrink.
  assert.deepEqual(
    unfittingSizes(
      ".diagram-card { min-height: 720px; } .canvas-layout { min-height: 560px; } .grid { grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr)); } .x { min-width: 24rem; }",
    ),
    [
      "min-height: 720px",
      "min-height: 560px",
      "grid-template-columns: repeat(auto-fill, minmax(14rem, 1fr))",
      "min-width: 24rem",
    ],
  );
  assert.deepEqual(
    unfittingSizes(
      ".grid { grid-template-columns: repeat(auto-fill, minmax(min(14rem, 100%), 1fr)); min-height: 20rem; }",
    ),
    [],
  );
});
