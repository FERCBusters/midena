// The AI history's records as the account page and the Administration page
// show them: what an account sent to the AI provider and what came back.
// Prompts, answers and diagram source are text a person or a model wrote, so
// every value is placed with textContent in elements built here; none is
// ever read as markup.
(() => {
  "use strict";

  const OUTCOMES = {
    ok: ["Returned", "text-bg-success"],
    refused: ["Refused", "text-bg-warning"],
    failed: ["Failed", "text-bg-danger"],
  };

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function outcomeBadge(outcome) {
    const [label, tone] = OUTCOMES[outcome] || [
      String(outcome || "Unknown"),
      "text-bg-secondary",
    ];
    return element("span", `badge ${tone}`, label);
  }

  // The diagram a record names, linked when the reader may open it; the API
  // names it only then.
  function diagramCell(item) {
    if (!item.diagram) return element("span", "text-muted", "—");
    const link = element("a", "", item.diagram.name);
    link.href = `/diagram.html?id=${encodeURIComponent(item.diagram.uuid)}`;
    return link;
  }

  function button(label, className, onClick) {
    const control = element("button", `btn btn-sm ${className}`, label);
    control.type = "button";
    control.addEventListener("click", onClick);
    return control;
  }

  // A table of records. `owner` adds the owner's column (administrators);
  // `onDelete` adds a Delete button (the account's own records).
  function table(items, { owner = false, onOpen, onDelete } = {}) {
    const wrap = element("div", "table-responsive");
    const grid = element(
      "table",
      "table table-sm align-middle ai-history-table",
    );
    const headRow = element("tr");
    const labels = [
      ...(owner ? ["Owner"] : []),
      "Time",
      "Diagram",
      "Outcome",
      "Prompt",
      "",
    ];
    for (const label of labels) {
      const th = element("th", "", label);
      th.scope = "col";
      headRow.append(th);
    }
    const head = element("thead");
    head.append(headRow);
    const body = element("tbody");
    for (const item of items) {
      const row = element("tr");
      row.dataset.requestId = item.id;
      if (owner) row.append(element("td", "", item.owner));
      const when = element(
        "td",
        "text-nowrap",
        window.MIDENA.formatTimestamp(item.created_at),
      );
      const where = element("td");
      where.append(diagramCell(item));
      const outcome = element("td");
      outcome.append(outcomeBadge(item.outcome));
      const prompt = element("td", "ai-history-prompt text-break", item.prompt);
      const actions = element("td", "text-end text-nowrap");
      actions.append(
        button("Open", "btn-outline-primary", () => onOpen?.(item)),
      );
      if (onDelete)
        actions.append(
          " ",
          button("Delete", "btn-outline-danger", () => onDelete(item)),
        );
      row.append(when, where, outcome, prompt, actions);
      body.append(row);
    }
    grid.append(head, body);
    wrap.append(grid);
    return wrap;
  }

  function block(title, text, empty) {
    const section = element("section", "mb-3");
    section.append(element("h4", "h6 mb-1", title));
    if (text === null || text === undefined || text === "") {
      section.append(element("p", "small text-muted mb-0", empty));
    } else {
      section.append(
        element("pre", "ai-history-text border rounded p-2 mb-0", text),
      );
    }
    return section;
  }

  // One record in full, read only. `note` says who else can read it.
  function detail(record, { note, onClose } = {}) {
    const card = element("article", "card ai-history-detail");
    const header = element(
      "div",
      "card-header d-flex align-items-start justify-content-between gap-2",
    );
    const titles = element("div");
    titles.append(element("h3", "h6 mb-0", "AI request"));
    if (note) titles.append(element("div", "small text-muted", note));
    header.append(titles);
    if (onClose)
      header.append(button("Close", "btn-outline-secondary", onClose));
    const body = element("div", "card-body");
    const facts = element("dl", "row small mb-3");
    const fact = (label, value) => {
      facts.append(element("dt", "col-sm-3", label));
      const dd = element("dd", "col-sm-9");
      if (value instanceof window.Node) dd.append(value);
      else dd.textContent = value;
      facts.append(dd);
    };
    if (record.owner !== undefined) fact("Account", record.owner);
    fact("Time", window.MIDENA.formatTimestamp(record.created_at));
    fact("Diagram", diagramCell(record));
    fact("Diagram type", record.diagram_type);
    fact("Model", record.model);
    fact("Outcome", outcomeBadge(record.outcome));
    if (record.detail) fact("Reason", record.detail);
    fact(
      "Tokens",
      record.tokens === null || record.tokens === undefined
        ? "Not reported"
        : String(record.tokens),
    );
    fact("Duration", `${(record.duration_ms / 1000).toFixed(1)} s`);
    body.append(facts);
    body.append(
      block(
        "Prompt",
        record.prompt,
        "No prompt: the request continued earlier turns.",
      ),
    );
    const earlier = element("section", "mb-3");
    earlier.append(element("h4", "h6 mb-1", "Earlier messages"));
    const turns = record.earlier_messages || [];
    if (!turns.length) {
      earlier.append(element("p", "small text-muted mb-0", "None."));
    }
    for (const turn of turns) {
      const item = element("div", "mb-2 ai-history-turn");
      item.append(
        element(
          "div",
          "small fw-semibold",
          turn.role === "assistant" ? "Assistant" : "User",
        ),
        element("pre", "ai-history-text border rounded p-2 mb-0", turn.content),
      );
      earlier.append(item);
    }
    body.append(earlier);
    body.append(
      block(
        "Diagram source sent",
        record.current_source,
        "No source was sent.",
      ),
    );
    body.append(block("Answer", record.answer, "No answer was kept."));
    card.append(header, body);
    return card;
  }

  window.MidenaAiHistory = { table, detail, outcomeBadge };
})();
