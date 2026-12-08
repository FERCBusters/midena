// Whether every style sheet inside a drawing on a page styles only that
// drawing: the property MIDENA_RENDERED.svgNodeFromMarkup gives each drawing
// it makes. Page tests run this over whatever a page placed.
import { createRequire } from "node:module";

const cssom = createRequire(import.meta.resolve("jsdom"))("rrweb-cssom");

// The outermost <svg> holding `node`: the drawing a page placed.
function drawingOf(node) {
  let drawing = node.closest("svg");
  while (drawing?.parentElement?.closest("svg"))
    drawing = drawing.parentElement.closest("svg");
  return drawing;
}

// A selector confined to the element with id `scope`: it names the element
// itself or something inside it, and moves to none of its siblings.
function confined(selector, scope) {
  const head = `#${scope}`;
  if (!selector.startsWith(head)) return false;
  const rest = selector.slice(head.length);
  if (/^[\w-]/.test(rest)) return false;
  return !/^[^\s>+~]*\s*[+~]/.test(rest);
}

// The selectors of a list, split at commas outside brackets.
function selectors(list) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    if ("([".includes(list[i])) depth += 1;
    else if (")]".includes(list[i])) depth -= 1;
    else if (list[i] === "," && !depth) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, list.slice(start)];
}

function unscopedRules(rules, scope, out) {
  for (const rule of rules) {
    if (rule.type === 1) {
      for (const selector of selectors(rule.selectorText))
        if (!confined(selector.trim(), scope))
          out.push(`${scope}: ${selector.trim()}`);
    } else if (rule.type === 4 || rule.type === 12) {
      unscopedRules(rule.cssRules, scope, out);
    } else if (rule.type === 7) {
      if (!rule.name.startsWith(`${scope}-`))
        out.push(`${scope}: @keyframes ${rule.name}`);
    } else out.push(`${scope}: ${rule.cssText}`);
  }
  return out;
}

// Every rule of every drawing's style sheets in `document` that could match
// outside its drawing, as text; empty when each drawing's styles stay inside
// it. A sheet that cannot be read counts as unscoped.
export function unscopedDrawingStyles(document) {
  const out = [];
  for (const style of document.querySelectorAll("svg style")) {
    const drawing = drawingOf(style);
    const scope = drawing?.getAttribute("id") || "";
    let rules;
    try {
      rules = cssom.parse(style.textContent || "").cssRules;
    } catch (error) {
      out.push(`${scope}: unreadable sheet (${error.message})`);
      continue;
    }
    if (!/^midena-svg-[0-9a-z]+-[0-9a-f]{12}$/.test(scope))
      out.push(`${scope || "(no id)"}: drawing has no id of its own`);
    unscopedRules(rules, scope, out);
  }
  return out;
}
