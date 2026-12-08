// The colour tokens a theme gives the page, read from the style sheets every
// first-party page loads in their order (Bootstrap, then the design system
// through styles.css, then MIDENA's own rules), and WCAG 2.2 contrast
// between them. A theme is the attributes the design system's theme scripts
// set on <html>: data-theme (the palette) and data-bs-theme (light or dark).
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";

const cssom = createRequire(import.meta.resolve("jsdom"))("rrweb-cssom");
const uiRoot = new URL("../../", import.meta.url);
export const SHEETS = [
  new URL("node_modules/bootstrap/dist/css/bootstrap.css", uiRoot),
  new URL(
    "node_modules/@fercbusters/mosp-design-system/dist/styles.css",
    uiRoot,
  ),
  new URL("public/styles.css", uiRoot),
];

// The palettes the design system offers (src/js/05-theme-attributes.js),
// each in light and dark mode.
export const PALETTES = [
  "ink",
  "sand",
  "ocean",
  "forest",
  "sunset",
  "rose",
  "slate",
  "teal",
  "purple",
];

// ":root", "[data-bs-theme=dark]", ':root[data-theme="ink"]' and the like:
// rules that set tokens on <html> for a theme, with their attribute tests.
const ROOT_SELECTOR =
  /^(:root)?((?:\[[\w-]+(?:=(?:"[^"]*"|'[^']*'|[\w-]+))?\])*)$/;
const ATTRIBUTE = /\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([\w-]+)))?\]/g;

function rootRules(text, order) {
  const rules = [];
  for (const rule of cssom.parse(text).cssRules) {
    if (!rule.selectorText || !rule.style) continue;
    const tokens = [];
    for (let i = 0; i < rule.style.length; i += 1) {
      const name = rule.style[i];
      if (name.startsWith("--"))
        tokens.push([name, rule.style.getPropertyValue(name).trim()]);
    }
    if (!tokens.length) continue;
    for (const selector of rule.selectorText.split(",")) {
      const match = ROOT_SELECTOR.exec(selector.trim());
      if (!match || (!match[1] && !match[2])) continue;
      const tests = [...match[2].matchAll(ATTRIBUTE)].map((m) => [
        m[1],
        m[2] ?? m[3] ?? m[4],
      ]);
      rules.push({
        tests,
        specificity: (match[1] ? 1 : 0) + tests.length,
        order: order.next++,
        tokens,
      });
    }
  }
  return rules;
}

let loaded = null;
async function allRules() {
  if (!loaded) {
    const order = { next: 0 };
    loaded = [];
    for (const sheet of SHEETS)
      loaded.push(...rootRules(await readFile(sheet, "utf8"), order));
  }
  return loaded;
}

// The tokens on <html> for `palette` in `mode`, by the cascade: the most
// specific rule wins, then the last.
export async function themeTokens(palette, mode) {
  const attributes = {
    "data-theme": palette,
    "data-bs-theme": mode,
    "data-color-mode": mode,
  };
  const applying = (await allRules())
    .filter((rule) =>
      rule.tests.every(
        ([name, value]) =>
          name in attributes &&
          (value === undefined || attributes[name] === value),
      ),
    )
    .sort((a, b) => a.specificity - b.specificity || a.order - b.order);
  const tokens = new Map();
  for (const rule of applying)
    for (const [name, value] of rule.tokens) tokens.set(name, value);
  return tokens;
}

// -- Values ---------------------------------------------------------------

// The arguments of the function whose "(" is at text[open], split at
// top-level commas, and the index after its ")".
function argumentsAt(text, open) {
  const parts = [];
  let depth = 0;
  let from = open + 1;
  for (let at = open; at < text.length; at += 1) {
    const ch = text[at];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) {
        parts.push(text.slice(from, at).trim());
        return { parts, end: at + 1 };
      }
    } else if (ch === "," && depth === 1) {
      parts.push(text.slice(from, at).trim());
      from = at + 1;
    }
  }
  throw new Error(`Unbalanced value: ${text}`);
}

// `value` with each var() replaced by the token it names.
export function substitute(value, tokens, seen = new Set()) {
  let text = String(value);
  for (let at = text.indexOf("var("); at >= 0; at = text.indexOf("var(")) {
    const { parts, end } = argumentsAt(text, at + 3);
    const [name, ...fallback] = parts;
    if (seen.has(name)) throw new Error(`Token cycle at ${name}`);
    let replacement;
    if (tokens.has(name))
      replacement = substitute(
        tokens.get(name),
        tokens,
        new Set([...seen, name]),
      );
    else if (fallback.length) replacement = fallback.join(",");
    else throw new Error(`Undefined token ${name}`);
    text = text.slice(0, at) + replacement + text.slice(end);
  }
  return text;
}

const NAMED = {
  white: [255, 255, 255, 1],
  black: [0, 0, 0, 1],
  transparent: [0, 0, 0, 0],
};

// A colour as [r, g, b, alpha]: hex, rgb()/rgba(), a few names and
// color-mix(in srgb, …), the forms the sheets use.
export function parseColour(raw) {
  const text = String(raw).trim().toLowerCase();
  if (NAMED[text]) return NAMED[text];
  if (text.startsWith("#")) {
    let hex = text.slice(1);
    if (hex.length <= 4) hex = [...hex].map((c) => c + c).join("");
    const n = (i) => parseInt(hex.slice(i, i + 2), 16);
    return [n(0), n(2), n(4), hex.length === 8 ? n(6) / 255 : 1];
  }
  if (/^rgba?\(/.test(text)) {
    const { parts } = argumentsAt(text, text.indexOf("("));
    const values = parts.length === 1 ? parts[0].split(/[\s/]+/) : parts;
    const [r, g, b, a = "1"] = values.map((v) => v.trim());
    const alpha = a.endsWith("%") ? parseFloat(a) / 100 : parseFloat(a);
    return [Number(r), Number(g), Number(b), alpha];
  }
  if (text.startsWith("color-mix(")) {
    const { parts } = argumentsAt(text, text.indexOf("("));
    const [space, first, second] = parts;
    if (space !== "in srgb") throw new Error(`Unsupported mix: ${text}`);
    const share = (part) => {
      const match = /\s(\d+(?:\.\d+)?)%$/.exec(part);
      return match
        ? [part.slice(0, match.index), Number(match[1]) / 100]
        : [part, null];
    };
    const [a, pa] = share(first);
    const [b, pb] = share(second);
    const p = pa ?? (pb === null ? 0.5 : 1 - pb);
    const ca = parseColour(a);
    const cb = parseColour(b);
    const alpha = ca[3] * p + cb[3] * (1 - p);
    const channel = (i) =>
      alpha ? (ca[i] * ca[3] * p + cb[i] * cb[3] * (1 - p)) / alpha : 0;
    return [channel(0), channel(1), channel(2), alpha];
  }
  throw new Error(`Unsupported colour: ${raw}`);
}

// `top` painted over the opaque `bottom`.
export function over(top, bottom) {
  const a = top[3];
  return [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a)).concat(1);
}

function luminance([r, g, b]) {
  const linear = (c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The opaque colour of token `name` in `tokens`: a translucent surface lies
// on the page's background.
export function tokenColour(tokens, name, base = null) {
  const colour = parseColour(substitute(`var(${name})`, tokens));
  const ground = base || parseColour(substitute("var(--bs-body-bg)", tokens));
  return colour[3] < 1 ? over(colour, ground) : colour;
}

export function relativeLuminance(colour) {
  return luminance(colour);
}
