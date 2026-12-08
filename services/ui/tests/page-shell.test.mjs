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
