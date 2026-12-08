// Every palette the design system offers, in light and dark mode, colours
// MIDENA's chrome. styles.css takes its colours from the design system's
// tokens and keeps literal colours to commented blocks of tokens (the paper
// a diagram is drawn on, the diagram theme's defaults); every text colour it
// sets is one whose contrast with its surface is checked here, in every
// theme, against WCAG 2.2 AA; and first-party markup uses no utility class
// whose colour is fixed whatever the theme.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import {
  PALETTES,
  contrast,
  relativeLuminance,
  themeTokens,
  tokenColour,
} from "./support/theme-tokens.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const stylesheet = () => readFile(new URL("styles.css", publicRoot), "utf8");

// -- Literal colours ------------------------------------------------------

const ALLOWED_BLOCK =
  /\/\*\s*literal-colours:([\s\S]*?)\*\/([\s\S]*?)\/\*\s*end literal-colours\s*\*\//g;
const HEX = /#[0-9a-f]{3,8}\b/i;
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(\s*[\d.]/i;
const NAMED =
  /\b(?:white|black|red|green|blue|yellow|orange|purple|pink|brown|gold|gr[ae]y|silver|navy|maroon|olive|lime|aqua|teal|fuchsia|whitesmoke|gainsboro|beige|ivory|lightgr[ae]y|darkgr[ae]y)\b/i;

function declarations(css) {
  const found = [];
  for (const [, body] of css.matchAll(/\{([^{}]*)\}/g))
    for (const part of body.split(";")) {
      const colon = part.indexOf(":");
      if (colon < 0) continue;
      found.push([part.slice(0, colon).trim(), part.slice(colon + 1).trim()]);
    }
  return found;
}

// Each literal colour in `css` outside a "literal-colours" block, and each
// such block that gives no reason or sets anything but MIDENA's own tokens.
export function literalColourProblems(css) {
  const problems = [];
  const rest = css.replace(ALLOWED_BLOCK, (_, reason, body) => {
    if (!reason.trim())
      problems.push("a literal-colours block gives no reason");
    for (const [property] of declarations(
      body.replace(/\/\*[\s\S]*?\*\//g, ""),
    ))
      if (!/^--midena-[\w-]+$/.test(property))
        problems.push(`a literal-colours block sets ${property}`);
    return "";
  });
  if (/\/\*\s*(?:end )?literal-colours\b/.test(rest))
    problems.push("a literal-colours marker without its pair");
  for (const [property, value] of declarations(
    rest.replace(/\/\*[\s\S]*?\*\//g, ""),
  )) {
    // Token names ("--bs-white") are not colours.
    const bare = value.replace(/--[\w-]+/g, "");
    if (HEX.test(bare) || COLOUR_FUNCTION.test(bare) || NAMED.test(bare))
      problems.push(`${property}: ${value}`);
  }
  return problems;
}

test("styles.css colours the chrome from tokens, with literal colours only in commented token blocks", async () => {
  const css = await stylesheet();
  assert.deepEqual(literalColourProblems(css), []);
  assert.ok(
    [...css.matchAll(ALLOWED_BLOCK)].length >= 2,
    "the paper and the diagram theme's defaults",
  );
});

test("the check catches a literal colour reintroduced, and a block that hides one", async () => {
  const css = await stylesheet();
  for (const bad of [
    ".diagram-canvas { background: #fff; }",
    ".x { border: 1px solid #dee2e6; }",
    ".x { box-shadow: 0 1px 3px rgba(0, 0, 0, 0.15); }",
    ".x { color: hsl(210 10% 40%); }",
    ".x { background: white; }",
    ".x { background: var(--bs-body-bg, #f8f9fa); }",
    "@media (max-width: 10px) { .x { fill: grey; } }",
  ])
    assert.equal(literalColourProblems(css + bad).length, 1, bad);
  // Token names and words that only contain a colour's name pass.
  assert.deepEqual(
    literalColourProblems(
      ".x { color: var(--bs-white); white-space: nowrap; filter: grayscale(1); }",
    ),
    [],
  );
  assert.deepEqual(
    literalColourProblems(
      "/* literal-colours: */ :root { --midena-x: #fff; } /* end literal-colours */",
    ),
    ["a literal-colours block gives no reason"],
  );
  assert.deepEqual(
    literalColourProblems(
      "/* literal-colours: paper */ .x { color: #fff; } /* end literal-colours */",
    ),
    ["a literal-colours block sets color"],
  );
  assert.deepEqual(
    literalColourProblems("/* literal-colours: paper */ .x { color: red; }"),
    ["a literal-colours marker without its pair", "color: red"],
  );
});

// -- Contrast ---------------------------------------------------------------

// The text colours styles.css sets on the page's surfaces: the page, cards,
// dialogs and the inspector (the body background in light mode, the
// secondary background in dark), and toolbars, the source panel, the
// chrome around a drawing and the editor's gutter (the tertiary
// background).
const SURFACE_TEXT = [
  "--bs-body-color",
  "--bs-secondary-color",
  "--bs-emphasis-color",
  "--midena-accent-text",
  "--bs-danger-text-emphasis",
  "--bs-success-text-emphasis",
  "--bs-info-text-emphasis",
];
const SURFACES = ["--bs-body-bg", "--bs-secondary-bg", "--bs-tertiary-bg"];
// Text set on a background of its own.
const PAIRS = [
  ["--bs-primary-text-emphasis", "--bs-primary-bg-subtle"],
  ["--bs-warning-text-emphasis", "--bs-warning-bg-subtle"],
];
// Text on the paper, the same in every theme.
const PAPER_PAIRS = [
  ["--midena-paper-ink", "--midena-paper"],
  ["--midena-paper-muted", "--midena-paper"],
  ["--midena-paper-comment-ink", "--midena-paper-comment"],
  ["--midena-paper-comment-ink", "--midena-paper-comment-hover"],
  ["--midena-paper-comment-ink", "--midena-paper-comment-bubble"],
  ["--midena-diagram-text", "--midena-paper"],
];
// White on a tag's own colour, which is data: an administrator's choice.
const DATA_COLOURS = ["--bs-white"];

const ratio = (tokens, text, ground) => {
  const background = tokenColour(tokens, ground);
  return contrast(tokenColour(tokens, text, background), background);
};

const themes = PALETTES.flatMap((palette) => [
  [palette, "light"],
  [palette, "dark"],
]);

// The text colours `css` sets whose contrast this file does not check.
export function uncheckedTextColours(css) {
  const checked = new Set([
    ...SURFACE_TEXT,
    ...PAIRS.map(([text]) => text),
    ...PAPER_PAIRS.map(([text]) => text),
    ...DATA_COLOURS,
  ]);
  const unchecked = declarations(css.replace(/\/\*[\s\S]*?\*\//g, ""))
    .filter(([property]) => property === "color")
    .map(([, value]) => value.replace(/\s*!important$/, ""))
    .map((value) => /^var\((--[\w-]+)\)$/.exec(value)?.[1] || value)
    .filter((token) => !checked.has(token));
  return [...new Set(unchecked)];
}

test("every text colour styles.css sets is one whose contrast is checked", async () => {
  assert.deepEqual(uncheckedTextColours(await stylesheet()), []);
  // The accent as text, as the source editor's keywords once were, and a
  // literal, are caught.
  assert.deepEqual(
    uncheckedTextColours(
      ".tok-keyword { color: var(--bs-primary); } .x { color: inherit; }",
    ),
    ["--bs-primary", "inherit"],
  );
});

test("text on every surface clears 4.5:1 in every palette, light and dark", async (t) => {
  const failures = [];
  for (const [palette, mode] of themes) {
    const tokens = await themeTokens(palette, mode);
    for (const ground of SURFACES)
      for (const text of SURFACE_TEXT) {
        const value = ratio(tokens, text, ground);
        if (value < 4.5)
          failures.push(
            `${palette} ${mode}: ${text} on ${ground} ${value.toFixed(2)}`,
          );
      }
    for (const [text, ground] of [...PAIRS, ...PAPER_PAIRS]) {
      const value = ratio(tokens, text, ground);
      if (value < 4.5)
        failures.push(
          `${palette} ${mode}: ${text} on ${ground} ${value.toFixed(2)}`,
        );
    }
    // Focus rings: 3:1 against what they lie on.
    for (const ground of SURFACES) {
      const value = ratio(tokens, "--midena-focus-color", ground);
      if (value < 3)
        failures.push(
          `${palette} ${mode}: focus on ${ground} ${value.toFixed(2)}`,
        );
    }
    const onPaper = ratio(tokens, "--midena-paper-focus", "--midena-paper");
    if (onPaper < 3)
      failures.push(
        `${palette} ${mode}: focus on the paper ${onPaper.toFixed(2)}`,
      );
  }
  assert.deepEqual(failures, []);

  // The figures for the default palette and the darkest one.
  const darks = [];
  for (const palette of PALETTES) {
    const tokens = await themeTokens(palette, "dark");
    darks.push([
      relativeLuminance(tokenColour(tokens, "--bs-body-bg")),
      palette,
    ]);
  }
  const darkest = darks.sort((a, b) => a[0] - b[0])[0][1];
  for (const [palette, mode] of [
    ["ink", "light"],
    [darkest, "dark"],
  ]) {
    const tokens = await themeTokens(palette, mode);
    const rows = SURFACES.map(
      (ground) =>
        `${ground}: ` +
        [...SURFACE_TEXT, "--midena-focus-color"]
          .map((text) => `${text} ${ratio(tokens, text, ground).toFixed(2)}`)
          .join(", "),
    );
    t.diagnostic(`${palette} ${mode}\n  ${rows.join("\n  ")}`);
  }
});

test("the check fails a text colour that is unreadable in a dark palette", async () => {
  // The accent as text, as the source editor's keywords once were.
  const tokens = await themeTokens("ink", "dark");
  assert.ok(ratio(tokens, "--bs-primary", "--bs-body-bg") < 3);
  assert.ok(ratio(tokens, "--midena-accent-text", "--bs-body-bg") >= 4.5);
  // Bootstrap's fixed grey (.text-secondary) on the default light canvas.
  const light = await themeTokens("ink", "light");
  const grey = [108, 117, 125, 1];
  assert.ok(contrast(grey, tokenColour(light, "--bs-body-bg")) < 4.5);
});

// -- Fixed colours in markup ------------------------------------------------

// Bootstrap's .text-secondary is one grey in every theme, below 4.5:1 on the
// tinted and dark canvases; .text-body-secondary follows the theme.
export function fixedColourClasses(text) {
  return [...text.matchAll(/\btext-secondary(?![-\w])/g)].length;
}

test("first-party pages and scripts use theme-following text colours", async () => {
  const files = [
    ...(await readdir(publicRoot)).filter((name) =>
      /\.(?:html|js)$/.test(name),
    ),
    ...(await readdir(new URL("pages/", publicRoot))).map(
      (name) => `pages/${name}`,
    ),
  ];
  for (const name of files) {
    const text = await readFile(new URL(name, publicRoot), "utf8");
    assert.equal(fixedColourClasses(text), 0, name);
  }
  assert.equal(fixedColourClasses('<p class="small text-secondary">'), 1);
  assert.equal(
    fixedColourClasses(
      '<p class="text-body-secondary"><span class="badge text-bg-secondary">',
    ),
    0,
  );
});

// -- Motion -----------------------------------------------------------------

test("animation and smooth scrolling stop for those who ask for less motion", async () => {
  const css = await stylesheet();
  const block =
    /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(
      css,
    )?.[1];
  assert.ok(block, "a reduced-motion block");
  assert.match(block, /\*,\s*\*::before,\s*\*::after\s*\{/);
  for (const rule of [
    /animation-duration:\s*0\.01ms !important/,
    /transition-duration:\s*0\.01ms !important/,
    /scroll-behavior:\s*auto !important/,
  ])
    assert.match(block, rule);
  // Scripts scroll through app.js's scrollBehaviour(), never smoothly by
  // themselves.
  for (const name of await readdir(new URL("pages/", publicRoot))) {
    const text = await readFile(new URL(`pages/${name}`, publicRoot), "utf8");
    assert.doesNotMatch(text, /["']smooth["']/, name);
  }
});
