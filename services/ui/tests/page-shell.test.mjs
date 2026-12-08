// Every page takes the design system's shell through /styles.css, which
// imports the design system's stylesheet first. Without it the navbar's brand
// icon has no size and covers the page, buttons fall back to Bootstrap's
// compiled blue, and the theme palettes do nothing.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";

const publicRoot = new URL("../public/", import.meta.url);
const DESIGN_SYSTEM = "/vendor/mosp-design-system/styles.css";

// The problems with one page's stylesheets: it must load /styles.css, and
// load it once, so the design system arrives through one route on every page.
export function shellProblems(html) {
  const sheets = [
    ...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g),
  ].map((match) => /\bhref="([^"]*)"/.exec(match[0])?.[1]);
  const problems = [];
  const own = sheets.filter((href) => href === "/styles.css").length;
  if (own !== 1) problems.push(`loads /styles.css ${own} times`);
  if (sheets.includes(DESIGN_SYSTEM))
    problems.push("links the design system directly");
  return problems;
}

test("styles.css imports the design system before anything else", async () => {
  const css = await readFile(new URL("styles.css", publicRoot), "utf8");
  const firstRule = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim()
    .split(";")[0];
  assert.equal(firstRule, `@import url("${DESIGN_SYSTEM}")`);
});

test("every page loads the shell through styles.css", async () => {
  const pages = (await readdir(publicRoot)).filter((name) =>
    name.endsWith(".html"),
  );
  assert.ok(pages.includes("account.html") && pages.includes("login.html"));
  for (const name of pages) {
    const html = await readFile(new URL(name, publicRoot), "utf8");
    // preferences.html only redirects to the account page.
    if (/http-equiv="refresh"/i.test(html)) continue;
    assert.deepEqual(shellProblems(html), [], name);
  }
});

test("the check refuses a page that loses the shell", () => {
  // The account page as it was when the brand icon covered it.
  const broken =
    '<link rel="stylesheet" href="/vendor/bootstrap/bootstrap.min.css" />';
  assert.deepEqual(shellProblems(broken), ["loads /styles.css 0 times"]);
  const doubled = `<link rel="stylesheet" href="${DESIGN_SYSTEM}"><link rel="stylesheet" href="/styles.css">`;
  assert.deepEqual(shellProblems(doubled), [
    "links the design system directly",
  ]);
});

// The side menus on the administration and account pages: each entry leads
// with a decorative icon, as KEEN's do, so the menus read as one list.
async function sideMenuEntriesWithoutIcons(html) {
  const { JSDOM } = await import("jsdom");
  const doc = new JSDOM(html).window.document;
  return [
    ...doc.querySelectorAll('[aria-orientation="vertical"] > li > .nav-link'),
  ]
    .filter(
      (link) =>
        !link.firstElementChild?.matches('i.bi[aria-hidden="true"]') ||
        !link.textContent.trim(),
    )
    .map((link) => link.id || link.textContent.trim());
}

test("every side-menu entry has an icon", async () => {
  for (const page of ["admin.html", "account.html"]) {
    const html = await readFile(new URL(page, publicRoot), "utf8");
    assert.ok(html.includes('aria-orientation="vertical"'), page);
    assert.deepEqual(await sideMenuEntriesWithoutIcons(html), [], page);
  }
  // The check catches the entries the menus once had.
  assert.deepEqual(
    await sideMenuEntriesWithoutIcons(
      '<ul aria-orientation="vertical"><li><button class="nav-link" id="tab-mail">E-mail outbox</button></li></ul>',
    ),
    ["tab-mail"],
  );
});

// Cards stacked in one account tab keep a gap between them.
async function cardsWithoutGap(html) {
  const { JSDOM } = await import("jsdom");
  const doc = new JSDOM(html).window.document;
  return [...doc.querySelectorAll(".tab-pane > .card")]
    .filter((card) => card.nextElementSibling?.matches(".card"))
    .filter((card) => !/\bm[by]-[1-5]\b/.test(card.className))
    .map((card) => card.id || card.className);
}

test("stacked account cards keep a gap between them", async () => {
  const html = await readFile(new URL("account.html", publicRoot), "utf8");
  assert.deepEqual(await cardsWithoutGap(html), []);
  // The check catches the Password & security tab as it was.
  assert.deepEqual(
    await cardsWithoutGap(
      '<div class="tab-pane"><div class="card d-none" id="passwordCard"></div><div class="card d-none" id="mfaCard"></div></div>',
    ),
    ["passwordCard"],
  );
});

// Visibility is named for who can see a diagram. The former names hid that a
// "private" diagram can still be shared with named people.
const FORMER_VISIBILITY_NAMES = /Private internal|Private to me/;

test("no page uses the former visibility names", async () => {
  for (const dir of ["", "pages/"]) {
    for (const name of await readdir(new URL(dir, publicRoot))) {
      if (!/\.(html|js)$/.test(name)) continue;
      const text = await readFile(new URL(dir + name, publicRoot), "utf8");
      assert.doesNotMatch(text, FORMER_VISIBILITY_NAMES, dir + name);
    }
  }
  assert.match(
    '<option value="internal">Private internal</option>',
    FORMER_VISIBILITY_NAMES,
  );
});
