// The diagram page's drafts and versions: the editor's work is autosaved as
// the account's own draft and saved as a version only when asked, in a
// dialog whose Cancel saves nothing; a kept draft is offered on return; a
// save from a superseded version asks what to do; the first edit takes the
// edit lock, which editing renews and leaving gives up, and another's lock
// makes the editor read-only; an import, a restored version or AI code
// replaces unsaved work only when the person agrees, with an Undo; and
// holders of template.manage save the diagram as a template. The page's real
// markup and scripts run against an API fixture; Mermaid is played by a
// stand-in that draws a fixed picture. Requests reach the API as
// services/api/app/api/routes/drafts.py, diagrams.py and templates.py answer
// them.
import test from "node:test";
import assert from "node:assert/strict";
import { account, appPage } from "./support/app-page.mjs";
import { pageScripts } from "./support/load-page.mjs";

const ID = "aaaaaaaa-0000-4000-8000-000000000001";
const SAVED = 'flowchart LR\n    A["Start"] --> B["End"]';
const DRAWN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><g class="node" id="flowchart-A-0"><text>Start</text></g></svg>';
const SCRIPTS = await pageScripts("diagram.html");

function diagram(extra = {}) {
  return {
    id: 1,
    uuid: ID,
    name: "Expense approval",
    description: "How expenses are approved",
    diagram_type: "flowchart",
    visibility: "internal",
    tags: [],
    folder_id: null,
    current_version_number: 3,
    locked: false,
    flowchart_text: SAVED,
    source_text: SAVED,
    bpmn_xml: SAVED,
    svg_xml: DRAWN,
    entity_links: [],
    metadata_links: [],
    can_write: true,
    can_delete: true,
    can_manage_sharing: true,
    api_access: false,
    ...extra,
  };
}

function world(options = {}) {
  return {
    diagram: diagram(options.diagram),
    draft: options.draft === undefined ? null : options.draft,
    refuse: { ...options.refuse },
    versions: 3,
    // Who else holds the lock, if anyone.
    otherHolder: options.otherHolder || null,
    // Versions another person saved, by number: [source, author].
    theirs: {},
    history: options.history || [],
    // The code the AI answers with, when AI is offered.
    ai: options.ai || null,
  };
}

const LOCK_EXPIRES = "2026-12-08T10:15:00";

// The diagram as its details show it, with the lock as it stands.
function details(w) {
  const mine = Boolean(w.diagram.lock_held_by_me);
  return {
    ...w.diagram,
    locked: mine || Boolean(w.otherHolder),
    locked_by: mine ? "ada" : w.otherHolder,
    lock_expires_at: mine || w.otherHolder ? LOCK_EXPIRES : null,
    lock_held_by_me: mine,
  };
}

function fixture(w) {
  return (method, path, body) => {
    const refused = w.refuse[`${method} ${path}`];
    if (refused) return [refused[0], { detail: refused[1] }];
    if (path === `/api/v1/diagrams/${ID}` && method === "GET")
      return [200, details(w)];
    if (path === `/api/v1/diagrams/${ID}/lock`) {
      if (method === "DELETE") {
        w.otherHolder = null;
        return [200, { ok: true }];
      }
      if (w.otherHolder)
        return [423, { detail: "Diagram is locked by another user" }];
      return [200, { ok: true, expires_at: LOCK_EXPIRES }];
    }
    if (path.startsWith("/api/v1/diagram-versions/")) {
      const item = w.history.find((v) => path.endsWith(`/${v.id}`));
      return [200, { ...item, diagram_type: "flowchart" }];
    }
    if (path === `/api/v1/diagrams/${ID}/draft`) {
      if (method === "GET")
        return w.draft ? [200, w.draft] : [404, { detail: "Draft not found" }];
      if (method === "DELETE") {
        w.draft = null;
        return [200, { ok: true }];
      }
      w.draft = {
        ...body,
        updated_at: "2026-12-08T09:41:00",
        current_version_number: w.versions,
      };
      return [
        200,
        {
          diagram_type: body.diagram_type,
          base_version_number: body.base_version_number,
          updated_at: "2026-12-08T09:41:00",
        },
      ];
    }
    if (path === `/api/v1/diagrams/${ID}/save` && method === "POST") {
      if (body.base_version_number !== w.versions)
        return [
          409,
          {
            detail: {
              message: "A newer version was saved while you were editing",
              base_version_number: body.base_version_number,
              current_version_number: w.versions,
              updated_by: "bea",
              updated_at: "2026-12-08T09:30:00",
            },
          },
        ];
      w.versions += 1;
      w.draft = null;
      w.diagram = {
        ...w.diagram,
        current_version_number: w.versions,
        flowchart_text: body.flowchart_text,
        source_text: body.flowchart_text,
        svg_xml: body.svg_xml,
      };
      return [200, { id: 9, version_number: w.versions }];
    }
    if (path === "/api/v1/templates" && method === "POST")
      return [200, { id: "t-1", name: body.name }];
    if (path.endsWith("/versions")) return [200, { items: w.history }];
    if (path === "/api/v1/diagram-ai/status")
      return [200, { enabled: Boolean(w.ai), allowed: Boolean(w.ai) }];
    if (path === `/api/v1/diagrams/${ID}/ai/generate` && w.ai)
      return [200, { code: w.ai }];
    return undefined;
  };
}

async function diagramPage(t, options = {}) {
  const w = world(options);
  // Waits of a minute or more, which the test moves on by hand.
  const later = [];
  const page = await appPage(t, "diagram.html", SCRIPTS, {
    me: options.me,
    query: `?id=${ID}`,
    api: fixture(w),
    setup(window) {
      // The autosave's two seconds of quiet and a closing modal's pass at
      // once; the lock's minutes wait until the test moves them on; other
      // waits (a toast's, say) keep their length.
      const wait = window.setTimeout.bind(window);
      const stop = window.clearTimeout.bind(window);
      window.setTimeout = (fn, ms, ...rest) => {
        if (ms >= 60000) {
          later.push({ id: 900000 + later.length, fn, ms });
          return later.at(-1).id;
        }
        return wait(fn, ms === 2000 || ms === 400 ? 0 : ms, ...rest);
      };
      window.clearTimeout = (timer) => {
        const at = later.findIndex((entry) => entry.id === timer);
        if (at >= 0) later.splice(at, 1);
        else stop(timer);
      };
      // Draws the number of lines it was given, so a test sees which
      // source a picture came from.
      window.mermaid = {
        initialize() {},
        render: async (_id, source) => ({
          svg: `<svg xmlns="http://www.w3.org/2000/svg"><text>${source.split("\n").length} lines</text></svg>`,
        }),
      };
    },
  });
  const drafts = () => page.sent("PUT", `/api/v1/diagrams/${ID}/draft`);
  const state = () => page.$("draftState").textContent;
  const banner = () =>
    page.$("draftBanner").classList.contains("d-none")
      ? null
      : page.$("draftBannerText").textContent;
  const edit = (value) => page.type("flowchartSource", value);
  const key = (init) => {
    const ev = new page.window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    page.doc.dispatchEvent(ev);
    return ev;
  };
  const leaving = () => {
    const ev = new page.window.Event("beforeunload", { cancelable: true });
    page.window.dispatchEvent(ev);
    return ev.defaultPrevented;
  };
  // Runs the waits of `ms` that are due, as if that much time had passed.
  const pass = async (ms) => {
    const due = later.filter((entry) => entry.ms === ms);
    for (const entry of due) later.splice(later.indexOf(entry), 1);
    for (const entry of due) entry.fn();
    await page.wait();
  };
  const locks = () =>
    page.requests
      .map(([method, path], index) => [method, path, index])
      .filter(([, path]) => path === `/api/v1/diagrams/${ID}/lock`)
      .map(([method, , index]) => ({
        method,
        body: page.requests[index][2],
        keepalive: page.requestOptions[index].keepalive,
      }));
  const presence = () =>
    page.$("lockBanner").classList.contains("d-none")
      ? null
      : page.$("lockBannerText").textContent;
  const shown = (id) => page.$(id).classList.contains("show");
  return {
    ...page,
    w,
    drafts,
    state,
    banner,
    edit,
    key,
    leaving,
    pass,
    later,
    locks,
    presence,
    shown,
  };
}

const json = (value) => JSON.parse(JSON.stringify(value));

test("edits are kept as the account's draft, never as a version", async (t) => {
  const p = await diagramPage(t);
  assert.equal(p.$("flowchartSource").value, SAVED);
  assert.ok(p.asked().includes(`GET /api/v1/diagrams/${ID}/draft`));
  assert.equal(p.banner(), null);
  assert.equal(p.state(), "");
  assert.equal(p.leaving(), false);

  await p.edit(`${SAVED}\n    B --> C["Paid"]`);
  await p.wait();
  assert.deepEqual(json(p.drafts()), [
    {
      diagram_type: "flowchart",
      source_text: `${SAVED}\n    B --> C["Paid"]`,
      base_version_number: 3,
    },
  ]);
  assert.match(p.state(), /^Draft saved \d\d:\d\d — not yet a version$/);
  assert.equal(p.leaving(), false);
  assert.deepEqual(p.sent("POST", `/api/v1/diagrams/${ID}/save`), []);

  // Back to the saved version: the draft is removed instead.
  await p.edit(SAVED);
  await p.wait();
  assert.equal(p.drafts().length, 1);
  assert.equal(p.sent("DELETE", `/api/v1/diagrams/${ID}/draft`).length, 1);
  assert.equal(p.state(), "Saved as version 3");
});

test("a refused draft says so, and leaving warns until it is kept", async (t) => {
  const p = await diagramPage(t, {
    refuse: {
      [`PUT /api/v1/diagrams/${ID}/draft`]: [503, "Service unavailable"],
    },
  });
  await p.edit(`${SAVED}\n    B --> C`);
  await p.wait();
  assert.equal(p.state(), "Draft not saved");
  assert.ok(p.$("draftState").classList.contains("text-danger"));
  assert.equal(p.leaving(), true);

  delete p.w.refuse[`PUT /api/v1/diagrams/${ID}/draft`];
  await p.edit(`${SAVED}\n    B --> D`);
  await p.wait();
  assert.match(p.state(), /^Draft saved/);
  assert.equal(p.leaving(), false);
});

test("a kept draft is offered on return, and restored or discarded", async (t) => {
  const draft = {
    diagram_type: "flowchart",
    source_text: `${SAVED}\n    B --> R["Rejected"]`,
    base_version_number: 2,
    current_version_number: 3,
    updated_at: "2026-12-07T16:20:00",
  };
  const p = await diagramPage(t, { draft });
  assert.match(
    p.banner(),
    /^You have an unsaved draft from .+, started from version 2 \(current version is 3\)\.$/,
  );
  // The editor keeps the saved version until the draft is restored.
  assert.equal(p.$("flowchartSource").value, SAVED);
  // The stored drawing of the saved version.
  assert.equal(
    p.$("flowchartPreview").querySelector("text").textContent,
    "Start",
  );
  await p.click("restoreDraftBtn");
  assert.equal(p.banner(), null);
  assert.equal(p.$("flowchartSource").value, draft.source_text);
  // The draft is drawn afresh, not shown as the saved version's drawing.
  assert.equal(
    p.$("flowchartPreview").querySelector("text").textContent,
    "3 lines",
  );
  assert.match(p.state(), /^Draft saved \d\d:\d\d — not yet a version$/);
  // Restoring writes nothing; the next edit keeps the draft's base version.
  assert.equal(p.drafts().length, 0);
  await p.edit(`${draft.source_text}\n    R --> S`);
  await p.wait();
  assert.equal(p.drafts()[0].base_version_number, 2);

  const again = await diagramPage(t, { draft: { ...draft } });
  await again.click("discardDraftBtn");
  assert.equal(again.banner(), null);
  assert.equal(again.sent("DELETE", `/api/v1/diagrams/${ID}/draft`).length, 1);
  assert.equal(again.$("flowchartSource").value, SAVED);
  assert.deepEqual(again.toasts().slice(-1), [["success", "Draft discarded."]]);
});

test("a kept draft that matches the version is removed without asking", async (t) => {
  const p = await diagramPage(t, {
    draft: {
      diagram_type: "flowchart",
      source_text: `${SAVED}\n`,
      base_version_number: 3,
      updated_at: "2026-12-07T16:20:00",
    },
  });
  assert.equal(p.banner(), null);
  assert.equal(p.sent("DELETE", `/api/v1/diagrams/${ID}/draft`).length, 1);
});

test("a version is saved from the dialog, where Cancel saves nothing", async (t) => {
  const p = await diagramPage(t);
  await p.edit(`${SAVED}\n    B --> C["Paid"]`);
  await p.wait();

  // Ctrl+S opens the dialog instead of the browser's save.
  const pressed = p.key({ key: "s", ctrlKey: true });
  assert.equal(pressed.defaultPrevented, true);
  assert.ok(p.$("saveVersionModal").classList.contains("show"));
  assert.equal(p.$("changeSummaryInput").value, "Updated diagram");
  await p.click("cancelSaveVersionBtn");
  assert.equal(p.$("saveVersionModal").classList.contains("show"), false);
  assert.deepEqual(p.sent("POST", `/api/v1/diagrams/${ID}/save`), []);
  // Other keys, and S with Alt, are left alone.
  assert.equal(p.key({ key: "s" }).defaultPrevented, false);
  assert.equal(
    p.key({ key: "s", metaKey: true, altKey: true }).defaultPrevented,
    false,
  );

  await p.click("saveBtn");
  p.$("changeSummaryInput").value = "  Added payment  ";
  p.$("saveVersionForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const [saved] = json(p.sent("POST", `/api/v1/diagrams/${ID}/save`));
  assert.equal(saved.change_summary, "Added payment");
  assert.equal(saved.flowchart_text, `${SAVED}\n    B --> C["Paid"]`);
  assert.match(saved.svg_xml, /^<svg/);
  assert.equal(p.state(), "Saved as version 4");
  assert.equal(p.leaving(), false);
  // The editor now holds version 4: going back to it is no change.
  assert.equal(p.$("flowchartSource").value, saved.flowchart_text);
});

test("a refused save keeps the draft waiting", async (t) => {
  const p = await diagramPage(t, {
    refuse: {
      [`POST /api/v1/diagrams/${ID}/save`]: [
        423,
        "Diagram is locked by another user",
      ],
    },
  });
  await p.edit(`${SAVED}\n    B --> C`);
  p.key({ key: "S", metaKey: true });
  p.$("saveVersionForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.deepEqual(p.toasts().slice(-1), [
    ["danger", "Diagram is locked by another user"],
  ]);
  // The draft write the save overtook goes out again.
  assert.equal(p.drafts().length, 1);
  assert.match(p.state(), /^Draft saved/);
});

test("readers who may not change the diagram keep no draft", async (t) => {
  const p = await diagramPage(t, {
    diagram: { can_write: false },
    me: account("normal", { permissions: [] }),
  });
  assert.equal(p.asked().includes(`GET /api/v1/diagrams/${ID}/draft`), false);
  await p.edit(`${SAVED}\n    B --> C`);
  await p.wait();
  assert.deepEqual(p.drafts(), []);
  assert.equal(p.state(), "");
  assert.equal(p.leaving(), false);
  p.key({ key: "s", ctrlKey: true });
  assert.equal(p.$("saveVersionModal").classList.contains("show"), false);
  assert.match(p.toasts().slice(-1)[0][1], /view this diagram but not change/);
  // Saving as a template is offered to template managers only.
  assert.ok(p.$("saveTemplateBtn").classList.contains("d-none"));
});

test("template managers save the diagram's current version as a template", async (t) => {
  const p = await diagramPage(t, {
    me: account("normal", {
      permissions: ["diagram.write", "template.manage"],
    }),
  });
  assert.equal(p.$("saveTemplateBtn").classList.contains("d-none"), false);
  await p.click("saveTemplateBtn");
  assert.ok(p.$("templateModal").classList.contains("show"));
  assert.equal(p.$("templateNameInput").value, "Expense approval");
  assert.equal(
    p.$("templateDescriptionInput").value,
    "How expenses are approved",
  );
  assert.ok(p.$("templateUnsavedNote").classList.contains("d-none"));
  await p.click("cancelTemplateBtn");
  assert.equal(p.$("templateModal").classList.contains("show"), false);

  // Unsaved work is not part of the template, and the dialog says so.
  await p.edit(`${SAVED}\n    B --> C`);
  await p.wait();
  await p.click("saveTemplateBtn");
  assert.equal(p.$("templateUnsavedNote").classList.contains("d-none"), false);
  p.$("templateNameInput").value = "Approvals";
  p.$("templateDescriptionInput").value = "";
  p.$("templateForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.deepEqual(json(p.sent("POST", "/api/v1/templates")), [
    { diagram_ref: ID, name: "Approvals", description: null },
  ]);
  assert.deepEqual(p.toasts().slice(-1), [
    ["success", "Template “Approvals” saved."],
  ]);
});

// --- Saves from a superseded version ---------------------------------------

async function saveFromDialog(p, summary = "Mine") {
  await p.click("saveBtn");
  p.$("changeSummaryInput").value = summary;
  p.$("saveVersionForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
}

const MINE = `${SAVED}\n    B --> M["Mine"]`;
const THEIRS = `${SAVED}\n    B --> T["Theirs"]`;

// Bea saves version 4 while the page still holds version 3.
function beaSaves(p) {
  p.w.versions = 4;
  p.w.diagram = {
    ...p.w.diagram,
    current_version_number: 4,
    flowchart_text: THEIRS,
    source_text: THEIRS,
  };
}

test("every save names the version it started from", async (t) => {
  const p = await diagramPage(t);
  await p.edit(MINE);
  await saveFromDialog(p);
  const [saved] = json(p.sent("POST", `/api/v1/diagrams/${ID}/save`));
  assert.equal(saved.base_version_number, 3);
  assert.equal(p.state(), "Saved as version 4");
  // The next save starts from the version just saved.
  await p.edit(`${MINE}\n    M --> N`);
  await saveFromDialog(p);
  assert.equal(
    json(p.sent("POST", `/api/v1/diagrams/${ID}/save`))[1].base_version_number,
    4,
  );
});

test("a save refused for a newer version asks, and saving mine anyway names theirs", async (t) => {
  const p = await diagramPage(t);
  await p.edit(MINE);
  beaSaves(p);
  await saveFromDialog(p, "My change");
  assert.ok(p.shown("conflictModal"));
  assert.match(
    p.$("conflictText").textContent,
    /^bea saved version 4 at \d\d:\d\d while you were editing\.$/,
  );
  // Nothing was saved, and the work is still in the editor and its draft.
  assert.equal(p.w.versions, 4);
  assert.equal(p.$("flowchartSource").value, MINE);
  assert.notEqual(p.state(), "Saved as version 4");

  // Compare shows their source beside the editor's, as text.
  assert.equal(p.$("conflictCompareBtn").classList.contains("d-none"), false);
  await p.click("conflictCompareBtn");
  assert.equal(p.$("conflictCompare").classList.contains("d-none"), false);
  assert.equal(p.$("conflictTheirs").textContent, THEIRS);
  assert.equal(p.$("conflictMine").textContent, MINE);
  assert.equal(p.$("conflictTheirsLabel").textContent, "Their version (4)");
  assert.equal(p.$("conflictTheirs").children.length, 0);

  await p.click("conflictOverwriteBtn");
  assert.equal(p.shown("conflictModal"), false);
  const sent = json(p.sent("POST", `/api/v1/diagrams/${ID}/save`));
  assert.deepEqual(
    sent.map((body) => [body.base_version_number, body.change_summary]),
    [
      [3, "My change"],
      [4, "My change"],
    ],
  );
  assert.equal(sent[1].flowchart_text, MINE);
  assert.equal(p.state(), "Saved as version 5");
});

test("reloading their version keeps my work as the draft the banner offers", async (t) => {
  const p = await diagramPage(t);
  await p.edit(MINE);
  beaSaves(p);
  await saveFromDialog(p);
  const before = p.drafts().length;
  await p.click("conflictReloadBtn");
  assert.equal(p.shown("conflictModal"), false);
  // The editor's work went to the draft, from version 3, before the reload.
  const kept = json(p.drafts()).slice(before);
  assert.deepEqual(kept.at(-1), {
    diagram_type: "flowchart",
    source_text: MINE,
    base_version_number: 3,
  });
  assert.equal(p.$("flowchartSource").value, THEIRS);
  assert.match(
    p.banner(),
    /started from version 3 \(current version is 4\)\.$/,
  );
  assert.equal(p.state(), "");
  // Nothing removed the draft on the way.
  assert.equal(p.sent("DELETE", `/api/v1/diagrams/${ID}/draft`).length, 0);
  assert.equal(p.w.draft.source_text, MINE);
  // The draft comes back on request, and saves from version 3 again.
  await p.click("restoreDraftBtn");
  assert.equal(p.$("flowchartSource").value, MINE);
});

// --- The edit lock -----------------------------------------------------------

test("the first edit takes the lock, editing renews it and leaving gives it up", async (t) => {
  const p = await diagramPage(t);
  // No manual lock buttons.
  assert.equal(p.$("lockBtn"), null);
  assert.equal(p.$("unlockBtn"), null);
  assert.deepEqual(p.locks(), []);

  await p.edit(MINE);
  await p.edit(`${MINE}\n    M --> N`);
  assert.deepEqual(p.locks(), [
    { method: "POST", body: { ttl_seconds: 600 }, keepalive: false },
  ]);
  assert.equal(p.$("lockState").textContent, "You are editing");
  assert.equal(p.$("releaseLockBtn").classList.contains("d-none"), false);

  // Three minutes on, work in hand renews it.
  await p.pass(180000);
  assert.equal(p.locks().length, 2);
  assert.equal(p.locks()[1].method, "POST");
  // Exactly one renewal waits at a time.
  assert.equal(p.later.filter((entry) => entry.ms === 180000).length, 1);

  p.window.dispatchEvent(new p.window.Event("pagehide"));
  await p.wait();
  assert.deepEqual(p.locks().at(-1), {
    method: "DELETE",
    body: undefined,
    keepalive: true,
  });
  assert.equal(p.$("lockState").textContent, "");
  // The release carries the CSRF header as every write does.
  const index = p.requests.findLastIndex(([method]) => method === "DELETE");
  assert.ok(p.requestHeaders[index]["X-CSRF-Token"]);
});

test("a page hidden for ten minutes gives the lock up, and takes it back on return", async (t) => {
  const p = await diagramPage(t);
  await p.edit(MINE);
  Object.defineProperty(p.doc, "visibilityState", {
    configurable: true,
    get: () => "hidden",
  });
  p.doc.dispatchEvent(new p.window.Event("visibilitychange"));
  // Renewals wait while hidden.
  await p.pass(180000);
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["POST"],
  );
  await p.pass(600000);
  assert.deepEqual(
    p.locks().map((lock) => [lock.method, lock.keepalive]),
    [
      ["POST", false],
      ["DELETE", false],
    ],
  );
  Object.defineProperty(p.doc, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
  p.doc.dispatchEvent(new p.window.Event("visibilitychange"));
  await p.wait();
  // Unsaved work waits, so the lock is taken again.
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["POST", "DELETE", "POST"],
  );
});

test("Release lock hands the diagram over, and the next edit takes it again", async (t) => {
  const p = await diagramPage(t);
  await p.edit(MINE);
  await p.click("releaseLockBtn");
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["POST", "DELETE"],
  );
  assert.equal(p.$("releaseLockBtn").classList.contains("d-none"), true);
  assert.deepEqual(p.toasts().slice(-1), [
    ["success", "Lock released. Someone else can edit now."],
  ]);
  // Within thirty seconds of the last request, a change waits its turn.
  await p.edit(`${MINE}\n    M --> N`);
  assert.equal(p.locks().length, 2);
});

test("someone else's lock makes the editor read-only, until they finish", async (t) => {
  const p = await diagramPage(t, {
    otherHolder: "bea",
    me: account("normal", { permissions: ["diagram.write"] }),
  });
  assert.match(
    p.presence(),
    /^bea is editing \(until \d\d:\d\d\)\. The editor is read only here until they finish\.$/,
  );
  assert.equal(p.$("flowchartSource").readOnly, true);
  for (const id of ["saveBtn", "importBtn"])
    assert.equal(p.$(id).disabled, true, id);
  // Only administrators clear another's lock.
  assert.equal(p.$("clearLockBtn").classList.contains("d-none"), true);
  // Nothing is sent: no lock, no draft, no save.
  await p.edit(MINE);
  p.key({ key: "s", ctrlKey: true });
  await p.wait();
  assert.deepEqual(p.locks(), []);
  assert.deepEqual(p.drafts(), []);
  assert.equal(p.shown("saveVersionModal"), false);
  assert.match(p.toasts().at(-1)[1], /^bea is editing this diagram/);

  // Still theirs.
  await p.click("checkLockBtn");
  assert.ok(p.presence());
  assert.deepEqual(p.toasts().at(-1), ["info", "bea is still editing."]);
  // They finish.
  p.w.otherHolder = null;
  await p.click("checkLockBtn");
  assert.equal(p.presence(), null);
  assert.equal(p.$("flowchartSource").readOnly, false);
  assert.equal(p.$("saveBtn").disabled, false);
  await p.edit(`${SAVED}\n    B --> C`);
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["POST"],
  );
});

test("a lock someone took meanwhile stops editing at the next request", async (t) => {
  const p = await diagramPage(t);
  p.w.otherHolder = "bea";
  await p.edit(MINE);
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["POST"],
  );
  assert.match(p.presence(), /^bea is editing/);
  assert.equal(p.$("flowchartSource").readOnly, true);
  // The draft is not sent against their lock; leaving warns.
  assert.deepEqual(p.drafts(), []);
  assert.equal(p.state(), "Draft not saved");
  assert.equal(p.leaving(), true);
});

test("administrators clear another's lock", async (t) => {
  const p = await diagramPage(t, { otherHolder: "bea" });
  assert.equal(p.$("clearLockBtn").classList.contains("d-none"), false);
  await p.click("clearLockBtn");
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["DELETE"],
  );
  assert.equal(p.presence(), null);
  assert.equal(p.$("flowchartSource").readOnly, false);
});

test("a page reopened while holding the lock keeps renewing it", async (t) => {
  const p = await diagramPage(t, { diagram: { lock_held_by_me: true } });
  assert.equal(p.presence(), null);
  assert.equal(p.$("lockState").textContent, "You are editing");
  assert.deepEqual(p.locks(), []);
  await p.pass(180000);
  assert.deepEqual(
    p.locks().map((lock) => lock.method),
    ["POST"],
  );
});

// --- Replacing the editor's content -----------------------------------------

const IMPORTED = 'flowchart TB\n    X["Imported"] --> Y';

async function importText(p, text) {
  await p.click("importBtn");
  p.$("importSource").value = text;
  await p.click("applyImportBtn");
}

test("an import over unsaved work asks first, and Undo puts the work back", async (t) => {
  const p = await diagramPage(t);
  // Nothing unsaved: no question.
  await importText(p, IMPORTED);
  assert.equal(p.shown("replaceModal"), false);
  assert.equal(p.$("flowchartSource").value, IMPORTED);
  await p.edit(MINE);

  await importText(p, `${IMPORTED}\n    Y --> Z`);
  assert.ok(p.shown("replaceModal"));
  assert.equal(p.shown("importModal"), false);
  assert.match(
    p.$("replaceModalText").textContent,
    /^Importing replaces the changes you have not saved as a version\./,
  );
  // Keeping the work goes back to the import dialog, unchanged.
  await p.click("cancelReplaceBtn");
  assert.equal(p.shown("replaceModal"), false);
  assert.ok(p.shown("importModal"));
  assert.equal(p.$("flowchartSource").value, MINE);

  await p.click("applyImportBtn");
  await p.click("confirmReplaceBtn");
  assert.equal(p.$("flowchartSource").value, `${IMPORTED}\n    Y --> Z`);
  assert.equal(p.shown("importModal"), false);
  assert.equal(p.drafts().at(-1).source_text, `${IMPORTED}\n    Y --> Z`);
  // One Undo is offered at a time: the latest replacement's.
  const undos = p.doc.querySelectorAll(".toast [data-toast-action]");
  assert.equal(undos.length, 1);
  assert.equal(undos[0].textContent, "Undo");
  assert.match(
    undos[0].closest(".toast").querySelector(".toast-body").textContent,
    /^Flowchart source imported\./,
  );
  await p.click(undos[0]);
  assert.equal(p.$("flowchartSource").value, MINE);
  assert.equal(p.drafts().at(-1).source_text, MINE);
  assert.equal(p.doc.querySelector("[data-toast-action]"), null);
});

test("Undo after further edits asks before it drops them", async (t) => {
  const p = await diagramPage(t);
  await p.edit(MINE);
  await importText(p, IMPORTED);
  await p.click("confirmReplaceBtn");
  await p.edit(`${IMPORTED}\n    Y --> Later`);
  await p.click(p.doc.querySelector(".toast [data-toast-action]"));
  assert.ok(p.shown("replaceModal"));
  assert.match(p.$("replaceModalText").textContent, /^Undoing the import /);
  await p.click("cancelReplaceBtn");
  assert.equal(p.$("flowchartSource").value, `${IMPORTED}\n    Y --> Later`);
});

test("restoring an earlier version over unsaved work asks first, with Undo", async (t) => {
  const p = await diagramPage(t, {
    history: [
      {
        id: 7,
        version_number: 2,
        diagram_type: "flowchart",
        created_at: "2026-12-01T10:00:00",
        change_summary: "Older",
        source_text: THEIRS,
      },
    ],
  });
  await p.edit(MINE);
  // Viewing the version replaces nothing.
  await p.click(p.doc.querySelector('[data-version="7"]'));
  assert.equal(p.shown("replaceModal"), false);
  assert.equal(p.$("flowchartSource").value, MINE);
  await p.click("restoreVersionBtn");
  assert.ok(p.shown("replaceModal"));
  assert.match(p.$("replaceModalText").textContent, /^Restoring version 2 /);
  await p.click("cancelReplaceBtn");
  assert.equal(p.$("flowchartSource").value, MINE);

  await p.click("restoreVersionBtn");
  await p.click("confirmReplaceBtn");
  // The version is saved as a new one, from the version the work began at.
  const [saved] = json(p.sent("POST", `/api/v1/diagrams/${ID}/save`));
  assert.equal(saved.flowchart_text, THEIRS);
  assert.equal(saved.base_version_number, 3);
  assert.equal(saved.change_summary, "Restored version 2");
  assert.equal(p.state(), "Saved as version 4");
  // Undo puts the work back, as a draft over the new version.
  await p.click(p.doc.querySelector(".toast [data-toast-action]"));
  assert.equal(p.$("flowchartSource").value, MINE);
  await p.wait();
  assert.equal(p.drafts().at(-1).source_text, MINE);
});

test("AI code over unsaved work asks first, with Undo", async (t) => {
  const generated = 'flowchart LR\n    G["Generated"] --> H';
  const p = await diagramPage(t, { ai: generated });
  await p.edit(MINE);
  await p.click("askAiFlowchartBtn");
  assert.ok(p.shown("aiModal"));
  p.$("aiPrompt").value = "Add a generated step";
  await p.click("sendAiPromptBtn");
  assert.ok(p.shown("replaceModal"));
  assert.equal(p.shown("aiModal"), false);
  assert.match(p.$("replaceModalText").textContent, /^Using the AI code /);
  await p.click("cancelReplaceBtn");
  // The code waits in the dialog; the editor keeps the work.
  assert.ok(p.shown("aiModal"));
  assert.equal(p.$("flowchartSource").value, MINE);
  assert.equal(p.$("useAiCodeBtn").disabled, false);

  await p.click("useAiCodeBtn");
  await p.click("confirmReplaceBtn");
  assert.equal(p.$("flowchartSource").value, generated);
  assert.ok(p.shown("aiModal"));
  await p.click(p.doc.querySelector(".toast [data-toast-action]"));
  assert.equal(p.$("flowchartSource").value, MINE);
});
