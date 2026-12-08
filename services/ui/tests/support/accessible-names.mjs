// A control's accessible name, by the parts of the accessible name rules a
// button uses: the text of the elements aria-labelledby names, else
// aria-label, else its own text (leaving out what is aria-hidden, keeping
// visually hidden text), else its title.

function textOf(node) {
  let text = "";
  for (const child of node.childNodes) {
    if (child.nodeType === 3) text += child.textContent;
    else if (
      child.nodeType === 1 &&
      child.getAttribute("aria-hidden") !== "true"
    )
      text += textOf(child);
  }
  return text;
}

export function accessibleName(element) {
  const doc = element.ownerDocument;
  const labelledBy = (element.getAttribute("aria-labelledby") || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => doc.getElementById(id))
    .filter(Boolean);
  if (labelledBy.length)
    return labelledBy
      .map((node) => textOf(node))
      .join(" ")
      .trim();
  const label = (element.getAttribute("aria-label") || "").trim();
  if (label) return label;
  const own = textOf(element).replace(/\s+/g, " ").trim();
  if (own) return own;
  return (element.getAttribute("title") || "").trim();
}

// The buttons under `root` without a name, as "#id" or their markup.
export function unnamedButtons(root) {
  return [
    ...root.querySelectorAll('button, [role="button"], input[type="button"]'),
  ]
    .filter((button) =>
      button.matches("input")
        ? !(button.value || "").trim() && !accessibleName(button)
        : !accessibleName(button),
    )
    .map((button) =>
      button.id ? `#${button.id}` : button.outerHTML.slice(0, 160),
    );
}
