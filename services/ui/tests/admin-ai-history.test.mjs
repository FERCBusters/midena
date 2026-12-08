// The AI history tab on the Administration page: every account's requests to
// the AI provider, filtered by account name a page at a time, each opened read
// only, and the retention period.
import test from "node:test";
import assert from "node:assert/strict";
import { loadPage } from "./support/load-page.mjs";

const HOSTILE = '<img src=x onerror="window.pwned=1">';

function request(overrides = {}) {
  return {
    id: "r-1",
    created_at: "2026-12-01T10:00:00Z",
    diagram: { uuid: "d-1", name: `Flow ${HOSTILE}` },
    diagram_type: "flowchart",
    prompt: `Draw ${HOSTILE}`,
    outcome: "ok",
    model: "model-x",
    owner: "ada",
    ...overrides,
  };
}

function full(overrides = {}) {
  return {
    ...request(),
    prompt: `Draw ${HOSTILE} in full`,
    earlier_messages: [
      { role: "user", content: `first ${HOSTILE}` },
      { role: "assistant", content: "flowchart LR\nA-->B" },
    ],
    current_source: `flowchart LR\nA["${HOSTILE}"]`,
    answer: `flowchart LR\nB["${HOSTILE}"]`,
    detail: null,
    tokens: 42,
    duration_ms: 1530,
    ...overrides,
  };
}

const page = (items, total = items.length, offset = 0) => ({
  items,
  total,
  offset,
  limit: 50,
});
const KEEP = { retention_days: 30, updated_at: "2026-12-01T00:00:00Z" };

async function history(t, { responses, isAdmin = true, hash = "#ai-history" }) {
  const calls = [];
  const loaded = await loadPage(
    "admin.html",
    ["pages/ai-history-view.js", "pages/admin-ai-history.js"],
    {
      url: `https://midena.example/admin.html${hash}`,
      midena: {
        isAdmin: () => isAdmin,
        formatTimestamp: (value, empty = "—") =>
          value ? `at ${value}` : empty,
        api: async (path, options = {}) => {
          const body =
            options.body === undefined
              ? undefined
              : JSON.parse(JSON.stringify(options.body));
          calls.push([options.method || "GET", path, body]);
          const next = responses.shift();
          if (next instanceof Error) throw next;
          return structuredClone(next);
        },
      },
    },
  );
  t.after(loaded.close);
  await loaded.settle();
  await loaded.settle();
  return { ...loaded, calls };
}

const rows = (document) =>
  [...document.querySelectorAll("#ai-history-list tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((td) => td.textContent),
  );

const noMarkup = (document, root) => {
  // Every hostile value is text: no image, and no handler ran.
  assert.equal(document.querySelector(`${root} img`), null);
  assert.equal(document.defaultView.pwned, undefined);
};

test("the open tab lists every account's requests as text", async (t) => {
  const { document, calls } = await history(t, {
    responses: [
      page([
        request(),
        request({ id: "r-2", diagram: null, outcome: "failed", owner: "bo" }),
      ]),
      KEEP,
    ],
  });
  assert.deepEqual(calls, [
    ["GET", "/api/v1/admin/ai-history?username=&offset=0", undefined],
    ["GET", "/api/v1/admin/ai-history-retention", undefined],
  ]);
  assert.deepEqual(rows(document), [
    [
      "ada",
      "at 2026-12-01T10:00:00Z",
      `Flow ${HOSTILE}`,
      "Returned",
      `Draw ${HOSTILE}`,
      "Open",
    ],
    ["bo", "at 2026-12-01T10:00:00Z", "—", "Failed", `Draw ${HOSTILE}`, "Open"],
  ]);
  const link = document.querySelector("#ai-history-list a");
  assert.equal(link.getAttribute("href"), "/diagram.html?id=d-1");
  assert.equal(document.getElementById("ai-history-more").hidden, true);
  noMarkup(document, "#ai-history-list");
  // The retention as it stands.
  assert.equal(document.getElementById("ai-retention-mode").value, "days");
  assert.equal(document.getElementById("ai-retention-days").value, "30");
  assert.equal(document.getElementById("ai-retention-save").disabled, false);
});

test("opening a record shows it whole, read only and as text", async (t) => {
  const { document, calls, settle } = await history(t, {
    responses: [page([request()]), KEEP, full()],
  });
  document.querySelector("#ai-history-list tbody button").click();
  await settle();
  assert.deepEqual(calls[2], [
    "GET",
    "/api/v1/admin/ai-history/r-1",
    undefined,
  ]);
  const detail = document.getElementById("ai-history-detail");
  assert.equal(detail.hidden, false);
  assert.match(detail.textContent, /recorded in the audit trail/);
  const facts = Object.fromEntries(
    [...detail.querySelectorAll("dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling.textContent,
    ]),
  );
  assert.deepEqual(facts, {
    Account: "ada",
    Time: "at 2026-12-01T10:00:00Z",
    Diagram: `Flow ${HOSTILE}`,
    "Diagram type": "flowchart",
    Model: "model-x",
    Outcome: "Returned",
    Tokens: "42",
    Duration: "1.5 s",
  });
  assert.deepEqual(
    [...detail.querySelectorAll("pre")].map((pre) => pre.textContent),
    [
      `Draw ${HOSTILE} in full`,
      `first ${HOSTILE}`,
      "flowchart LR\nA-->B",
      `flowchart LR\nA["${HOSTILE}"]`,
      `flowchart LR\nB["${HOSTILE}"]`,
    ],
  );
  assert.deepEqual(
    [...detail.querySelectorAll(".ai-history-turn .fw-semibold")].map(
      (n) => n.textContent,
    ),
    ["User", "Assistant"],
  );
  noMarkup(document, "#ai-history-detail");
  // Nothing on the page changes a record.
  assert.deepEqual(
    [...detail.querySelectorAll("button")].map((b) => b.textContent),
    ["Close"],
  );
  detail.querySelector("button").click();
  assert.equal(detail.hidden, true);
  assert.equal(detail.children.length, 0);
});

test("a refused or failed record shows its reason and what is missing", async (t) => {
  const { document, settle } = await history(t, {
    responses: [
      page([request({ outcome: "refused" })]),
      KEEP,
      full({
        outcome: "refused",
        detail: "Flowchart code contains unsafe markup",
        prompt: "",
        earlier_messages: [],
        current_source: null,
        answer: null,
        tokens: null,
        diagram: null,
      }),
      full({ outcome: "mystery" }),
    ],
  });
  document.querySelector("#ai-history-list tbody button").click();
  await settle();
  const detail = document.getElementById("ai-history-detail");
  assert.match(detail.textContent, /Refused/);
  assert.match(
    detail.textContent,
    /ReasonFlowchart code contains unsafe markup/,
  );
  assert.match(detail.textContent, /TokensNot reported/);
  assert.match(
    detail.textContent,
    /No prompt: the request continued earlier turns\./,
  );
  assert.match(detail.textContent, /Earlier messagesNone\./);
  assert.match(detail.textContent, /No source was sent\./);
  assert.match(detail.textContent, /No answer was kept\./);
  assert.equal(detail.querySelector("dd a"), null);
  // An outcome the page does not know is shown as it is.
  document.querySelector("#ai-history-list tbody button").click();
  await settle();
  assert.match(detail.querySelector(".badge").textContent, /mystery/);
});

test("the filter asks by account name and pages on with Show more", async (t) => {
  const { document, window, calls, settle } = await history(t, {
    responses: [
      page([request()], 1),
      KEEP,
      page([request({ owner: "a%b" })], 2),
      page([request({ id: "r-3", owner: "a%b_c" })], 2, 1),
      page([]),
    ],
  });
  document.getElementById("ai-history-user").value = " a%b ";
  document
    .getElementById("aiHistoryFilter")
    .dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  assert.deepEqual(calls[2], [
    "GET",
    "/api/v1/admin/ai-history?username=a%25b&offset=0",
    undefined,
  ]);
  const more = document.getElementById("ai-history-more");
  assert.equal(more.hidden, false);
  // The next page keeps the name asked for, whatever the field now says.
  document.getElementById("ai-history-user").value = "other";
  more.click();
  await settle();
  assert.deepEqual(calls[3], [
    "GET",
    "/api/v1/admin/ai-history?username=a%25b&offset=1",
    undefined,
  ]);
  assert.deepEqual(
    rows(document).map((row) => row[0]),
    ["a%b", "a%b_c"],
  );
  assert.equal(more.hidden, true);
  // Nothing found says so, naming the filter as text.
  document.getElementById("ai-history-user").value = "<b>x</b>";
  document
    .getElementById("aiHistoryFilter")
    .dispatchEvent(new window.Event("submit", { cancelable: true }));
  await settle();
  assert.equal(
    document.getElementById("ai-history-list").textContent,
    'No AI requests by accounts whose name contains "<b>x</b>".',
  );
  assert.equal(document.querySelector("#ai-history-list b"), null);
});

test("an empty history says so", async (t) => {
  const { document } = await history(t, { responses: [page([]), KEEP] });
  assert.equal(
    document.getElementById("ai-history-list").textContent,
    "No AI requests have been recorded.",
  );
});

test("refusals are reported", async (t) => {
  const { document, settle } = await history(t, {
    responses: [new Error("Admin role required"), new Error("Offline")],
  });
  assert.equal(
    document.getElementById("ai-history-status").textContent,
    "Could not load the AI history: Admin role required",
  );
  assert.equal(
    document.getElementById("ai-retention-status").textContent,
    "Could not load the retention: Offline",
  );
  assert.equal(document.getElementById("ai-retention-save").disabled, true);
  const again = await history(t, {
    responses: [page([request()]), KEEP, new Error("AI request not found")],
  });
  again.document.querySelector("#ai-history-list tbody button").click();
  await settle();
  await again.settle();
  assert.equal(
    again.document.getElementById("ai-history-status").textContent,
    "Could not open the request: AI request not found",
  );
  assert.equal(again.document.getElementById("ai-history-detail").hidden, true);
});

test("the retention saves days or keeps requests until deleted", async (t) => {
  const { document, window, calls, settle } = await history(t, {
    responses: [
      page([]),
      { retention_days: null, updated_at: null },
      { retention_days: 7, updated_at: "x" },
      { retention_days: null, updated_at: "x" },
      new Error("Admin role required"),
    ],
  });
  const mode = document.getElementById("ai-retention-mode");
  const days = document.getElementById("ai-retention-days");
  const wrap = document.getElementById("ai-retention-days-wrap");
  const status = document.getElementById("ai-retention-status");
  const form = document.getElementById("aiRetentionForm");
  const submit = async () => {
    form.dispatchEvent(new window.Event("submit", { cancelable: true }));
    await settle();
  };
  // Kept until deleted: no days asked for.
  assert.equal(mode.value, "keep");
  assert.equal(wrap.hidden, true);
  assert.equal(days.required, false);

  mode.value = "days";
  mode.dispatchEvent(new window.Event("change"));
  assert.equal(wrap.hidden, false);
  assert.equal(days.required, true);
  for (const bad of ["0", "3651", "1.5", ""]) {
    days.value = bad;
    await submit();
    assert.equal(
      status.textContent,
      "Enter a whole number of days from 1 to 3650.",
    );
  }
  assert.equal(calls.length, 2);

  days.value = "7";
  await submit();
  assert.deepEqual(calls[2], [
    "PUT",
    "/api/v1/admin/ai-history-retention",
    { retention_days: 7 },
  ]);
  assert.equal(
    status.textContent,
    "AI requests are deleted 7 days after they were made.",
  );

  mode.value = "keep";
  mode.dispatchEvent(new window.Event("change"));
  await submit();
  assert.deepEqual(calls[3][2], { retention_days: null });
  assert.equal(
    status.textContent,
    "AI requests are kept until their owner deletes them.",
  );

  await submit();
  assert.equal(
    status.textContent,
    "The retention was not saved: Admin role required",
  );
  assert.equal(document.getElementById("ai-retention-save").disabled, false);
});

test("the tab loads when first shown, once", async (t) => {
  const { document, window, calls, settle } = await history(t, {
    hash: "",
    responses: [page([]), KEEP],
  });
  assert.equal(calls.length, 0);
  const tab = document.getElementById("tab-ai-history");
  tab.dispatchEvent(new window.Event("shown.bs.tab"));
  tab.dispatchEvent(new window.Event("shown.bs.tab"));
  await settle();
  assert.equal(calls.length, 2);
});

test("only administrators get the tab's behaviour", async (t) => {
  const { calls } = await history(t, { isAdmin: false, responses: [] });
  assert.deepEqual(calls, []);
});
