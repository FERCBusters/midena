// A line diff of two texts, for comparing a diagram version's source with the
// current one. The lines both texts start and end with are matched first;
// the lines between are matched by their longest common subsequence while
// that table stays within MAX_CELLS, and otherwise reported as removed and
// added as a block. Texts of more than MAX_LINES lines are not compared at
// all, so the work stays bounded whatever a version holds.
//
// The result is data: callers show each line as text.
(() => {
  const MAX_LINES = 5000;
  const MAX_CELLS = 4_000_000;

  // An empty text has no lines.
  function splitLines(text) {
    const value = String(text ?? "");
    return value === "" ? [] : value.split(/\r?\n/);
  }

  // Each distinct line as a small number, so the table compares numbers.
  function numbered(before, after) {
    const ids = new Map();
    const id = (line) => {
      if (!ids.has(line)) ids.set(line, ids.size);
      return ids.get(line);
    };
    return [before.map(id), after.map(id)];
  }

  // The lines between the common start and end: matched by their longest
  // common subsequence, filled in from the end so the walk goes forwards.
  function middle(before, after, out) {
    const n = before.length;
    const m = after.length;
    if (!n || !m || (n + 1) * (m + 1) > MAX_CELLS) {
      for (const text of before) out.push({ kind: "del", text });
      for (const text of after) out.push({ kind: "add", text });
      return;
    }
    const [a, b] = numbered(before, after);
    const width = m + 1;
    const table = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i -= 1)
      for (let j = m - 1; j >= 0; j -= 1)
        table[i * width + j] =
          a[i] === b[j]
            ? table[(i + 1) * width + j + 1] + 1
            : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a[i] === b[j]) {
        out.push({ kind: "same", text: before[i] });
        i += 1;
        j += 1;
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) {
        out.push({ kind: "del", text: before[i] });
        i += 1;
      } else {
        out.push({ kind: "add", text: after[j] });
        j += 1;
      }
    }
    for (; i < n; i += 1) out.push({ kind: "del", text: before[i] });
    for (; j < m; j += 1) out.push({ kind: "add", text: after[j] });
  }

  // { tooLarge, lines: [{ kind: "same" | "del" | "add", text }], added,
  // removed } for `before` becoming `after`.
  function diffLines(beforeText, afterText) {
    const before = splitLines(beforeText);
    const after = splitLines(afterText);
    if (before.length > MAX_LINES || after.length > MAX_LINES)
      return { tooLarge: true, lines: [], added: 0, removed: 0 };
    let start = 0;
    while (
      start < before.length &&
      start < after.length &&
      before[start] === after[start]
    )
      start += 1;
    let end = 0;
    while (
      end < before.length - start &&
      end < after.length - start &&
      before[before.length - 1 - end] === after[after.length - 1 - end]
    )
      end += 1;
    const lines = before
      .slice(0, start)
      .map((text) => ({ kind: "same", text }));
    middle(
      before.slice(start, before.length - end),
      after.slice(start, after.length - end),
      lines,
    );
    for (const text of before.slice(before.length - end))
      lines.push({ kind: "same", text });
    return {
      tooLarge: false,
      lines,
      added: lines.filter((line) => line.kind === "add").length,
      removed: lines.filter((line) => line.kind === "del").length,
    };
  }

  // The diff's lines with long unchanged runs folded: `context` unchanged
  // lines stay either side of each change, and each run folded away becomes
  // { kind: "fold", count }.
  function folded(lines, context = 3) {
    const out = [];
    let at = 0;
    while (at < lines.length) {
      if (lines[at].kind !== "same") {
        out.push(lines[at]);
        at += 1;
        continue;
      }
      let end = at;
      while (end < lines.length && lines[end].kind === "same") end += 1;
      const keepBefore = at === 0 ? 0 : context;
      const keepAfter = end === lines.length ? 0 : context;
      if (end - at > keepBefore + keepAfter + 1) {
        out.push(...lines.slice(at, at + keepBefore));
        out.push({ kind: "fold", count: end - at - keepBefore - keepAfter });
        out.push(...lines.slice(end - keepAfter, end));
      } else out.push(...lines.slice(at, end));
      at = end;
    }
    return out;
  }

  window.MIDENA_LINE_DIFF = Object.freeze({
    MAX_LINES,
    MAX_CELLS,
    diffLines,
    folded,
  });
})();
