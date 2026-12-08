// The folders beside the diagram list and on the Folders page: the design
// system's tree (its keyboard, editing and drag rules are tested there), as
// MIDENA hands it folders by UUID, lists what each view holds, keeps the
// address in step, files diagrams the account may change, and describes
// folders. Requests reach the API as services/api/app/api/routes/diagrams.py
// answers them.
import test from "node:test";
import assert from "node:assert/strict";
import { account, appPage } from "./support/app-page.mjs";

const hostile = "<img src=x onerror=alert(1)>";
const OPS = "11111111-1111-4111-8111-111111111111";
const ONB = "22222222-2222-4222-8222-222222222222";
const ARC = "33333333-3333-4333-8333-333333333333";
const D1 = "aaaaaaaa-0000-4000-8000-000000000001";
const D2 = "aaaaaaaa-0000-4000-8000-000000000002";
const D3 = "aaaaaaaa-0000-4000-8000-000000000003";

const folder = (id, name, parent_id = null, extra = {}) => ({
  id,
  name,
  parent_id,
  description: null,
  sort_order: 0,
  ...extra,
});
const diagram = (uuid, name, folder_id, extra = {}) => ({
  uuid,
  name,
  folder_id,
  folder_name: null,
  diagram_type: "bpmn",
  visibility: "internal",
  tags: [],
  can_write: true,
  locked: false,
  ...extra,
});

// Operations › Onboarding, and Architecture beside Operations.
function world(options = {}) {
  return {
    folders: structuredClone(
      options.folders || [
        folder(OPS, "Operations", null, { description: "Day-to-day work" }),
        folder(ONB, "Onboarding", OPS),
        folder(ARC, "Architecture"),
      ],
    ),
    diagrams: structuredClone(
      options.diagrams || [
        diagram(D1, "Customer onboarding", ONB),
        diagram(D2, `${hostile}Escalation`, OPS),
        diagram(D3, "Login sequence", null),
      ],
    ),
    refuse: { ...options.refuse },
    aiStatus: options.aiStatus || { enabled: false, allowed: false },
    templates: structuredClone(options.templates || []),
  };
}

function fixture(w) {
  return (method, path, body, query) => {
    const refused = w.refuse[`${method} ${path}`];
    if (refused) return [refused[0], { detail: refused[1] }];
    if (path === "/api/v1/folders" && method === "GET") {
      const count = (id) => w.diagrams.filter((d) => d.folder_id === id).length;
      return [
        200,
        {
          items: w.folders.map((f) => ({ ...f, diagram_count: count(f.id) })),
          total: w.diagrams.length,
          unfiled_count: count(null),
        },
      ];
    }
    if (path === "/api/v1/folders" && method === "POST") {
      const made = folder(
        `44444444-4444-4444-8444-00000000000${w.folders.length}`,
        body.name,
        body.parent_id,
      );
      w.folders.push(made);
      return [200, made];
    }
    const one = path.match(/^\/api\/v1\/folders\/([^/]+)$/);
    if (one) {
      const id = decodeURIComponent(one[1]);
      if (method === "DELETE") {
        w.folders = w.folders.filter((f) => f.id !== id);
        for (const d of w.diagrams) if (d.folder_id === id) d.folder_id = null;
        return [200, { ok: true }];
      }
      Object.assign(
        w.folders.find((f) => f.id === id),
        body,
      );
      return [200, w.folders.find((f) => f.id === id)];
    }
    if (path === "/api/v1/diagrams" && method === "GET") {
      const id = query.get("folder_id");
      const items = w.diagrams.filter((d) =>
        query.get("unfiled") === "true"
          ? !d.folder_id
          : id
            ? d.folder_id === id
            : true,
      );
      return [200, { total: items.length, limit: 50, offset: 0, items }];
    }
    const moved = path.match(/^\/api\/v1\/diagrams\/([^/]+)$/);
    if (moved && method === "PATCH") {
      const d = w.diagrams.find((x) => x.uuid === decodeURIComponent(moved[1]));
      d.folder_id = body.folder_id;
      return [200, d];
    }
    if (path === "/api/v1/tags" || path === "/api/v1/diagram-tags")
      return [200, { items: [] }];
    if (path === "/api/v1/diagram-ai/status") return [200, w.aiStatus];
    if (path === "/api/v1/templates" && method === "GET") {
      const items = w.templates.filter(
        (t) => t.diagram_type === query.get("diagram_type"),
      );
      return [200, { total: items.length, limit: 200, offset: 0, items }];
    }
    if (path === "/api/v1/diagrams" && method === "POST") {
      w.created = body;
      return [201, { ...diagram(D1, body.name, null), uuid: D1 }];
    }
    return undefined;
  };
}

async function diagrams(t, options = {}) {
  const w = world(options);
  const page = await appPage(
    t,
    "index.html",
    [
      "rendered-diagram-interactions.js",
      "pages/canvas-model.js",
      "pages/index.js",
    ],
    {
      me: options.me,
      query: options.query,
      setup: (window) => {
        window.localStorage.clear();
        if (options.hidden)
          window.localStorage.setItem("midena.index.folders", "hidden");
      },
      api: fixture(w),
    },
  );
  const item = (key) =>
    page.doc.querySelector(`#folderPanel [data-folder-key="${key}"]`);
  const row = (key) => item(key).querySelector(":scope > .mosp-folder-row");
  const shown = () =>
    [...page.$("diagramRows").querySelectorAll("tr")].map(
      (tr) => tr.querySelector("a")?.textContent ?? tr.textContent.trim(),
    );
  const crumbs = () => page.texts("#folderPath li");
  const listed = () =>
    page.asked().filter((r) => r.startsWith("GET /api/v1/diagrams?"));
  const dialog = () => page.doc.querySelector("dialog.mosp-dialog");
  const choose = async (value) => {
    await page.wait();
    dialog().querySelector("select").value = value;
    dialog().querySelector("[data-move-confirm]").click();
    await page.wait();
  };
  return { ...page, w, item, row, shown, crumbs, listed, dialog, choose };
}

test("the tree lists the folders by UUID with what this account may see in each", async (t) => {
  const p = await diagrams(t, {
    folders: [
      folder(OPS, "Operations"),
      folder(ONB, hostile, OPS),
      folder(ARC, "Architecture"),
    ],
  });
  assert.deepEqual(p.errors, []);
  // Folders inside a closed folder are in the tree, hidden until it opens.
  assert.deepEqual(p.texts("#folderPanel [data-folder-name]"), [
    "All diagrams",
    "Unfiled",
    "Architecture",
    "Operations",
    hostile,
  ]);
  assert.equal(p.item(OPS).querySelector('[role="group"]').hidden, true);
  const count = (key) => p.row(key).querySelector(".badge").textContent;
  // A folder counts the diagrams in the folders inside it too.
  assert.deepEqual(["all", "unfiled", OPS, ARC].map(count), [
    "3",
    "1",
    "2",
    "0",
  ]);
  assert.equal(p.doc.querySelector("img"), null);
  assert.equal(
    p.doc
      .querySelector('#folderPanel [role="tree"]')
      .getAttribute("aria-label"),
    "Diagram folders",
  );
  // In All diagrams each row shows where it is filed, from the top level down.
  assert.deepEqual(p.texts("[data-open-folder]"), [
    `Operations › ${hostile}`,
    "Operations",
  ]);
  assert.match(p.$("diagramRows").textContent, /Unfiled/);
  // Administrators arrange folders, drag diagrams and describe folders.
  assert.ok(p.doc.querySelector('#folderPanel [role="toolbar"]'));
  assert.equal(
    p.$("diagramRows").querySelector(`[data-folder-item="${D1}"]`).draggable,
    true,
  );
  assert.equal(p.$("folderDetailsLink").hidden, false);
  assert.match(p.$("folderHint").textContent, /Drag diagrams and folders/);
  // The new-diagram form offers the folders under one another, as text.
  assert.deepEqual(
    [...p.$("diagramFolder").options].map((o) => [o.value, o.textContent]),
    [
      ["", "No folder"],
      [ARC, "Architecture"],
      [OPS, "Operations"],
      [ONB, `\u00a0\u00a0↳ ${hostile}`],
    ],
  );
});

test("choosing a folder lists what is filed in it and keeps the address in step", async (t) => {
  const p = await diagrams(t);
  p.row(OPS).querySelector("[data-folder-toggle]").click();
  await p.click(p.row(ONB));
  assert.deepEqual(p.shown(), ["Customer onboarding"]);
  assert.match(p.listed().at(-1), new RegExp(`folder_id=${ONB}`));
  assert.deepEqual(p.crumbs(), ["All diagrams", "Operations", "Onboarding"]);
  assert.equal(p.window.location.search, `?folder_id=${ONB}`);
  assert.equal(p.$("folderAbout").hidden, true);
  assert.equal(
    p.$("folderDetailsLink").getAttribute("href"),
    `/folders.html?folder_id=${ONB}`,
  );
  // The path opens a folder further up, with its description.
  await p.click(p.$("folderPath").querySelectorAll("button")[1]);
  assert.deepEqual(p.shown(), [`${hostile}Escalation`]);
  assert.equal(p.$("folderAbout").textContent, "Day-to-day work");
  assert.equal(p.$("folderAbout").hidden, false);
  await p.click(p.item("unfiled"));
  assert.deepEqual(p.shown(), ["Login sequence"]);
  assert.match(p.listed().at(-1), /unfiled=true/);
  assert.equal(p.window.location.search, "?unfiled=1");
  assert.deepEqual(p.crumbs(), ["All diagrams", "Unfiled"]);
  // A folder named in a row opens it.
  await p.click(p.item("all"));
  assert.equal(p.window.location.search, "");
  await p.click(
    p.$("diagramRows").querySelector(`[data-open-folder="${ONB}"]`),
  );
  assert.equal(p.item(ONB).getAttribute("aria-selected"), "true");
  // Back returns to the view before without adding another entry.
  const entries = p.window.history.length;
  p.window.history.back();
  await new Promise((resolve) => setTimeout(resolve, 20));
  await p.wait();
  assert.equal(p.item("all").getAttribute("aria-selected"), "true");
  assert.equal(p.window.history.length, entries);
});

test("an address opens its folder, and one naming no folder opens All diagrams", async (t) => {
  const opened = await diagrams(t, {
    query: `?folder_id=${ONB.toUpperCase()}`,
  });
  assert.equal(opened.item(ONB).getAttribute("aria-selected"), "true");
  assert.equal(opened.item(OPS).getAttribute("aria-expanded"), "true");
  assert.deepEqual(opened.shown(), ["Customer onboarding"]);
  // A new diagram is filed in the folder the tree has open.
  await opened.click("newDiagramBtn");
  assert.equal(opened.$("diagramFolder").value, ONB);

  const unfiled = await diagrams(t, { query: "?unfiled=1" });
  assert.deepEqual(unfiled.shown(), ["Login sequence"]);
  await unfiled.click("newDiagramBtn");
  assert.equal(unfiled.$("diagramFolder").value, "");

  for (const query of [
    "?folder_id=12",
    "?folder_id=55555555-5555-4555-8555-555555555555",
  ]) {
    const gone = await diagrams(t, { query });
    assert.equal(gone.item("all").getAttribute("aria-selected"), "true", query);
    assert.equal(gone.shown().length, 3, query);
    assert.equal(gone.window.location.search, "", query);
  }
});

test("a diagram is filed by dragging it onto a folder or from its Move button", async (t) => {
  const p = await diagrams(t);
  const transfer = { data: {}, setData: (k, v) => (transfer.data[k] = v) };
  const fire = (el, type) => {
    const ev = new p.window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(ev, "dataTransfer", { value: transfer });
    el.dispatchEvent(ev);
  };
  fire(
    p.$("diagramRows").querySelector(`[data-folder-item="${D3}"] td`),
    "dragstart",
  );
  fire(p.row(ARC), "dragover");
  fire(p.row(ARC), "drop");
  await p.wait();
  assert.deepEqual(p.sent("PATCH", `/api/v1/diagrams/${D3}`), [
    { folder_id: ARC },
  ]);
  assert.deepEqual(p.toasts().at(-1), [
    "success",
    "Moved “Login sequence” into “Architecture”.",
  ]);
  assert.equal(p.row(ARC).querySelector(".badge").textContent, "1");
  assert.equal(p.row("unfiled").querySelector(".badge").textContent, "0");
  // The Move button is the keyboard's way.
  await p.click(
    p.$("diagramRows").querySelector(`[data-move-diagram="${D1}"]`),
  );
  assert.equal(
    p.dialog().querySelector("h2").textContent,
    "Move “Customer onboarding”",
  );
  await p.choose("unfiled");
  assert.deepEqual(p.sent("PATCH", `/api/v1/diagrams/${D1}`), [
    { folder_id: null },
  ]);
  assert.deepEqual(p.toasts().at(-1), [
    "success",
    "“Customer onboarding” is now unfiled.",
  ]);
});

test("a refused change is reported and the tree reloads what the server holds", async (t) => {
  const p = await diagrams(t, {
    refuse: {
      [`PATCH /api/v1/diagrams/${D2}`]: [
        423,
        "Diagram is locked by another user",
      ],
      [`DELETE /api/v1/folders/${OPS}`]: [
        409,
        "Move the folders inside this folder out first",
      ],
    },
  });
  await p.click(
    p.$("diagramRows").querySelector(`[data-move-diagram="${D2}"]`),
  );
  await p.choose(ARC);
  assert.deepEqual(p.toasts().at(-1), [
    "danger",
    `Could not move “${hostile}Escalation”: Diagram is locked by another user`,
  ]);
  await p.click(p.row(OPS));
  await p.click(p.doc.querySelector('[data-folder-action="remove"]'));
  assert.match(
    p.record.confirms.at(-1),
    /^Delete the folder “Operations”\? The diagrams in it become unfiled\./,
  );
  assert.deepEqual(p.toasts().at(-1), [
    "danger",
    "Could not delete the folder: Move the folders inside this folder out first",
  ]);
  assert.ok(p.item(OPS));
});

test("folders are created and deleted by UUID, and the form's choices follow", async (t) => {
  const p = await diagrams(t);
  await p.click(p.row(ARC));
  await p.click(p.doc.querySelector('[data-folder-action="create"]'));
  const input = p.doc.querySelector(".mosp-folder-input");
  input.value = "Diagrams of record";
  input.dispatchEvent(
    new p.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  await p.wait();
  assert.deepEqual(p.sent("POST", "/api/v1/folders"), [
    { name: "Diagrams of record", parent_id: ARC },
  ]);
  assert.ok(
    [...p.$("diagramFolder").options].some(
      (o) => o.textContent === "\u00a0\u00a0↳ Diagrams of record",
    ),
  );
  await p.click(p.row(ONB));
  await p.click(p.doc.querySelector('[data-folder-action="remove"]'));
  assert.equal(p.sent("DELETE", `/api/v1/folders/${ONB}`).length, 1);
  assert.equal(p.item(ONB), null);
  // Its diagram is unfiled, and the list shows it so.
  assert.equal(p.row("unfiled").querySelector(".badge").textContent, "2");
  assert.equal(p.item(OPS).getAttribute("aria-selected"), "true");
});

test("only diagrams the account may change, and nobody else holds, can be filed", async (t) => {
  const p = await diagrams(t, {
    me: account("normal", { permissions: ["diagram.write"] }),
    diagrams: [
      diagram(D1, "Mine", null),
      diagram(D2, "Theirs", null, { can_write: false }),
      diagram(D3, "Locked", null, { locked: true, locked_by: "bob" }),
      diagram("aaaaaaaa-0000-4000-8000-000000000004", "My lock", null, {
        locked: true,
        locked_by: "ada",
      }),
    ],
  });
  // Without folder.manage there is no toolbar and no folder dragging.
  assert.equal(p.doc.querySelector('#folderPanel [role="toolbar"]'), null);
  assert.equal(p.$("folderDetailsLink").hidden, true);
  assert.match(
    p.$("folderHint").textContent,
    /^Choose a folder to see what is filed in it\.$/,
  );
  const movable = [
    ...p.$("diagramRows").querySelectorAll("[data-folder-item]"),
  ].map((tr) => tr.querySelector("a").textContent);
  assert.deepEqual(movable, ["Mine", "My lock"]);
  assert.equal(p.doc.querySelectorAll("[data-move-diagram]").length, 2);
});

test("the folder panel can be put away and brought back, and the choice is kept", async (t) => {
  const p = await diagrams(t);
  await p.click("hideFolders");
  assert.equal(p.$("folderColumn").hidden, true);
  assert.equal(p.$("showFolders").hidden, false);
  assert.equal(p.$("diagramListColumn").classList.contains("col-xl-9"), false);
  assert.equal(p.doc.activeElement, p.$("showFolders"));
  assert.equal(p.window.localStorage.getItem("midena.index.folders"), "hidden");
  await p.click("showFolders");
  assert.equal(p.$("folderColumn").hidden, false);
  assert.equal(p.doc.activeElement, p.$("hideFolders"));

  const hidden = await diagrams(t, { hidden: true });
  assert.equal(hidden.$("folderColumn").hidden, true);
});

// -- The Folders page ---------------------------------------------------------

async function foldersPage(t, options = {}) {
  const w = world(options);
  const page = await appPage(t, "folders.html", ["pages/folders.js"], {
    me: options.me,
    query: options.query,
    api: fixture(w),
  });
  const item = (key) =>
    page.doc.querySelector(`#folderPanel [data-folder-key="${key}"]`);
  return { ...page, w, item };
}

test("the Folders page describes the chosen folder and saves its description", async (t) => {
  const p = await foldersPage(t, { query: `?folder_id=${OPS}` });
  assert.deepEqual(p.errors, []);
  assert.equal(p.item(OPS).getAttribute("aria-selected"), "true");
  assert.equal(p.$("detailsTitle").textContent, "Operations");
  assert.equal(p.$("folderDescription").value, "Day-to-day work");
  assert.equal(
    p.$("openDiagrams").getAttribute("href"),
    `/index.html?folder_id=${OPS}`,
  );
  assert.equal(p.$("detailsFields").disabled, false);
  await p.type("folderDescription", `${hostile} handbook`);
  p.$("detailsForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.deepEqual(p.sent("PATCH", `/api/v1/folders/${OPS}`), [
    { description: `${hostile} handbook` },
  ]);
  assert.deepEqual(p.toasts().at(-1), ["success", "Description saved."]);
  assert.equal(p.doc.querySelector("img"), null);
  // A folder inside another shows where it sits.
  p.item(OPS).querySelector("[data-folder-toggle]").click();
  await p.click(p.item(ONB).querySelector(".mosp-folder-row"));
  assert.equal(p.$("detailsPath").textContent, "Operations › Onboarding");
  assert.equal(p.$("folderDescription").value, "");
  // A view is not a folder: there is nothing to describe.
  await p.click(p.item("all"));
  assert.equal(p.$("detailsForm").hidden, true);
  assert.equal(p.$("detailsEmpty").hidden, false);
  // Arranging folders works as beside the list.
  assert.ok(p.doc.querySelector('#folderPanel [role="toolbar"]'));
  assert.match(p.$("folderHint").textContent, /F2 renames/);
});

test("a refused description is reported, and readers see descriptions without changing them", async (t) => {
  const refused = await foldersPage(t, {
    query: `?folder_id=${ARC}`,
    refuse: {
      [`PATCH /api/v1/folders/${ARC}`]: [
        403,
        "Folder management permission required",
      ],
    },
  });
  refused
    .$("detailsForm")
    .dispatchEvent(new refused.window.Event("submit", { cancelable: true }));
  await refused.wait();
  assert.deepEqual(refused.toasts().at(-1), [
    "danger",
    "Folder management permission required",
  ]);

  const reader = await foldersPage(t, {
    me: account("normal", { permissions: [] }),
    query: `?folder_id=${OPS}`,
  });
  assert.equal(reader.doc.querySelector('#folderPanel [role="toolbar"]'), null);
  assert.equal(reader.$("detailsFields").disabled, true);
  assert.match(reader.$("descriptionHelp").textContent, /Folder managers/);
  // An address naming no folder opens All diagrams.
  const none = await foldersPage(t, { query: "?folder_id=nonsense" });
  assert.equal(none.item("all").getAttribute("aria-selected"), "true");
});

test("a failed folder load is reported on both pages", async (t) => {
  const refuse = { "GET /api/v1/folders": [503, "Database unavailable"] };
  const list = await diagrams(t, { refuse });
  assert.deepEqual(list.toasts().at(-1), ["danger", "Database unavailable"]);
  const page = await foldersPage(t, { refuse });
  assert.deepEqual(page.toasts().at(-1), ["danger", "Database unavailable"]);
});

test("folder choices list each folder once under its parents, whatever the parents say", async (t) => {
  const p = await diagrams(t);
  const { folderChoices, fillFolderSelect } = p.window.MIDENA;
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const loopA = "66666666-6666-4666-8666-000000000001";
  const loopB = "66666666-6666-4666-8666-000000000002";
  const list = [
    folder(OPS, "b2", null, { sort_order: 1 }),
    folder(ARC, "b10", null, { sort_order: 1 }),
    folder(ONB, "first", null, { sort_order: -1 }),
    folder("77777777-7777-4777-8777-000000000001", "Orphan", "gone"),
    folder(loopA, "Loop A", loopB),
    folder(loopB, "Loop B", loopA),
  ];
  assert.deepEqual(
    plain(folderChoices(list).map((f) => [f.name, f.depth, f.path])),
    [
      ["first", 0, "first"],
      ["Orphan", 0, "Orphan"],
      // Numbers in names sort as numbers.
      ["b2", 0, "b2"],
      ["b10", 0, "b10"],
      // Folders only reachable through a loop are offered once.
      ["Loop A", 0, "Loop A"],
      ["Loop B", 1, "Loop A / Loop B"],
    ],
  );
  assert.deepEqual(plain(folderChoices(null)), []);
  const select = p.doc.createElement("select");
  fillFolderSelect(select, list, { value: ARC, exclude: new Set([OPS]) });
  assert.equal(select.value, ARC);
  assert.equal(select.options.length, list.length);
  assert.equal(select.querySelector(`option[value="${ARC}"]`).title, "b10");
  // The choice is kept across a refill, and a folder that has gone falls back to none.
  fillFolderSelect(select, list, { empty: "Unfiled" });
  assert.equal(select.value, ARC);
  assert.equal(select.options[0].textContent, "Unfiled");
  fillFolderSelect(select, list.slice(0, 2));
  assert.equal(select.value, ARC);
  fillFolderSelect(select, list.slice(0, 1));
  assert.equal(select.value, "");
});

test("the new-diagram dialog offers AI only to accounts that may use it", async (t) => {
  const askAi = (p) => p.$("newDiagramAskAiBtn").classList.contains("d-none");
  const off = await diagrams(t);
  await off.wait();
  assert.equal(askAi(off), true);

  const refused = await diagrams(t, {
    aiStatus: { enabled: true, allowed: false, model: "m" },
  });
  await refused.wait();
  assert.equal(askAi(refused), true);
  refused.$("diagramType").value = "flowchart";
  refused.$("diagramType").dispatchEvent(new refused.window.Event("change"));
  await refused.wait();
  assert.match(
    refused.$("newDiagramAiConfigWarning").textContent,
    /diagram\.ai permission/,
  );
  assert.equal(refused.$("newDiagramSendAiPromptBtn").disabled, true);

  const allowed = await diagrams(t, {
    aiStatus: { enabled: true, allowed: true, model: "m" },
  });
  await allowed.wait();
  assert.equal(askAi(allowed), false);
});

test("visibility reads as who can see the diagram, and API access is opt-in", async (t) => {
  const p = await diagrams(t, {
    diagrams: [
      diagram(D1, "Mine", null, { visibility: "private" }),
      diagram(D2, "Team", null, { visibility: "internal" }),
      diagram(D3, "Open", null, { visibility: "public" }),
    ],
  });
  await p.wait();
  assert.deepEqual(
    p.texts("#diagramRows .badge").filter((x) => x !== "BPMN"),
    [
      "Only me and people I share with",
      "Shared internally",
      "Public link and embed",
    ],
  );
  assert.match(
    p.$("diagramForm").textContent,
    /Administrators can always see every diagram/,
  );
  assert.equal(p.$("diagramApiAccess").checked, false);
  p.$("diagramName").value = "Policy flow";
  p.$("diagramApiAccess").checked = true;
  p.$("diagramForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.equal(p.w.created.name, "Policy flow");
  assert.equal(p.w.created.api_access, true);
  assert.equal(p.w.created.visibility, "private");
});

const TEMPLATES = [
  {
    id: "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01",
    name: `${hostile}Approval flow`,
    description: "Approve or reject",
    diagram_type: "flowchart",
  },
  {
    id: "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a03",
    name: "Simple process",
    description: null,
    diagram_type: "bpmn",
  },
];

// The "Start from" tests choose a type as a person does (this file's
// `choose` answers the folder dialog).
async function pick(p, id, value) {
  p.$(id).value = value;
  p.$(id).dispatchEvent(new p.window.Event("change", { bubbles: true }));
  await p.wait();
}

test("a new diagram starts from a template of its type, sent by its id", async (t) => {
  const p = await diagrams(t, { templates: TEMPLATES });
  await p.click("newDiagramBtn");
  const choices = () =>
    [...p.$("diagramTemplate").options].map((o) => [o.value, o.textContent]);
  // Flowchart first, never BPMN by default: Blank, then its templates.
  assert.equal(p.$("diagramType").value, "flowchart");
  assert.deepEqual(choices(), [
    ["", "Blank"],
    ["6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01", `${hostile}Approval flow`],
  ]);
  // A hostile name is an option's text, never markup.
  assert.equal(p.doc.querySelector("#diagramTemplate img"), null);
  assert.equal(p.$("diagramTemplate").options[1].title, "Approve or reject");
  await pick(p, "diagramType", "bpmn");
  assert.deepEqual(choices(), [
    ["", "Blank"],
    ["6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a03", "Simple process"],
  ]);
  // Each type's list is asked for once.
  await pick(p, "diagramType", "flowchart");
  assert.deepEqual(
    p.asked().filter((r) => r.startsWith("GET /api/v1/templates")),
    [
      "GET /api/v1/templates?diagram_type=flowchart",
      "GET /api/v1/templates?diagram_type=bpmn",
    ],
  );

  p.$("diagramName").value = "Expenses";
  p.$("diagramTemplate").value = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01";
  p.$("diagramFolder").value = OPS;
  p.$("diagramForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const sent = JSON.parse(JSON.stringify(p.w.created));
  assert.equal(sent.template_id, "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01");
  assert.equal(sent.diagram_type, "flowchart");
  // Folders are named by UUID.
  assert.equal(sent.folder_id, OPS);
  for (const field of ["flowchart_text", "bpmn_xml", "sequence_text"])
    assert.equal(field in sent, false, field);
});

test("a template and imported code are not sent together", async (t) => {
  const p = await diagrams(t, { templates: TEMPLATES });
  await p.click("newDiagramBtn");
  await pick(p, "diagramType", "flowchart");
  p.$("diagramName").value = "Expenses";
  p.$("diagramTemplate").value = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01";
  p.$("diagramImportCode").value = "flowchart LR\n  A-->B";
  p.$("diagramForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.equal(p.w.created, undefined);
  assert.match(p.toasts().slice(-1)[0][1], /Choose Blank to import code/);

  // Blank with imported code sends the code, and no template.
  p.$("diagramTemplate").value = "";
  p.$("diagramForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const sent = JSON.parse(JSON.stringify(p.w.created));
  assert.equal(sent.flowchart_text, "flowchart LR\n  A-->B");
  assert.equal("template_id" in sent, false);
  assert.equal(sent.folder_id, null);
});

test("templates that cannot be listed leave Blank and say why", async (t) => {
  const p = await diagrams(t, {
    refuse: { "GET /api/v1/templates": [500, "Templates are unavailable"] },
  });
  await p.click("newDiagramBtn");
  assert.deepEqual(
    [...p.$("diagramTemplate").options].map((o) => o.textContent),
    ["Blank"],
  );
  assert.deepEqual(p.toasts().slice(-1), [
    ["danger", "Templates are unavailable"],
  ]);
  await pick(p, "diagramType", "sequence");
  assert.equal(p.toasts().length, 2);
});
