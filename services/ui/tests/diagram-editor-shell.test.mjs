// The diagram editor's shell: the header (renaming in place, the primary
// actions and the overflow menu), the Share dialog, the tabbed inspector,
// viewing, comparing and restoring versions, deleting comments with Undo,
// the Export dialog and the keyboard shortcuts sheet. The page's real markup
// and scripts run against an API fixture that answers as
// services/api/app/api/routes/diagrams.py does; Mermaid is a stand-in that
// draws a fixed picture.
import test from "node:test";
import assert from "node:assert/strict";
import { FEATURES, account, appPage } from "./support/app-page.mjs";
import { pageScripts } from "./support/load-page.mjs";

const ID = "aaaaaaaa-0000-4000-8000-0000000000e5";
const TOKEN = "tok_abcdefghijklmnopqrstuvwxyz012345";
const SAVED = 'flowchart LR\n    A["Start"] --> B["End"]';
const MINE = `${SAVED}\n    B --> M["Mine"]`;
const OLDER = 'flowchart LR\n    A["Start"] --> C["Check"]\n    C --> B["End"]';
const HOSTILE = '<img src=x onerror="window.pwned=1">';
const DRAWN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><g class="node" id="flowchart-A-0"><text>Start</text></g></svg>';
const SCRIPTS = await pageScripts("diagram.html");
const json = (value) => JSON.parse(JSON.stringify(value));

function details(extra = {}) {
  return {
    id: 1,
    uuid: ID,
    name: "Expense approval",
    description: "How expenses are approved",
    diagram_type: "flowchart",
    visibility: "internal",
    tags: ["finance"],
    folder_id: null,
    current_version_number: 3,
    created_by_user_id: account().id,
    locked: false,
    flowchart_text: SAVED,
    source_text: SAVED,
    bpmn_xml: SAVED,
    svg_xml: DRAWN,
    entity_links: [
      {
        id: 4,
        element_id: "A",
        label: "Runbook",
        url: "https://docs.example/",
      },
    ],
    metadata_links: [],
    can_write: true,
    can_delete: true,
    can_manage_sharing: true,
    api_access: false,
    embed_url: null,
    public_view_url: null,
    ...extra,
  };
}

const HISTORY = [
  {
    id: 9,
    version_number: 3,
    diagram_type: "flowchart",
    created_at: "2026-12-08T09:00:00",
    created_by_username: "ada",
    change_summary: "Current",
  },
  {
    id: 7,
    version_number: 2,
    diagram_type: "flowchart",
    created_at: "2026-12-01T10:00:00",
    created_by_username: "bea",
    change_summary: "Older",
  },
];

function world(options) {
  return {
    diagram: details(options.diagram),
    versions: 3,
    history: options.history || HISTORY,
    versionBodies: {
      7: {
        id: 7,
        version_number: 2,
        diagram_type: "flowchart",
        created_at: "2026-12-01T10:00:00",
        created_by_username: "bea",
        change_summary: "Older",
        source_text: OLDER,
        svg_xml: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" onload="window.pwned=2"><script>window.pwned=3</script><g class="node"><text>Older</text></g></svg>`,
      },
      ...options.versionBodies,
    },
    comments: options.comments || [
      {
        id: 31,
        body: `Open one ${HOSTILE}`,
        username: "bea",
        element_id: null,
        created_at: "2026-12-08T09:00:00",
        is_resolved: false,
      },
      {
        id: 32,
        body: "Second open",
        username: "cy",
        element_id: null,
        created_at: "2026-12-08T09:05:00",
        is_resolved: false,
      },
      {
        id: 33,
        body: "Settled",
        username: "cy",
        element_id: null,
        created_at: "2026-12-07T09:05:00",
        is_resolved: true,
      },
    ],
    shares: options.shares || [
      { id: 51, username: HOSTILE, role: "editor", email: "x@example.org" },
    ],
    canManage: options.canManage ?? true,
    refuse: { ...options.refuse },
  };
}

function fixture(w) {
  return (method, path, body) => {
    const refused = w.refuse[`${method} ${path}`];
    if (refused) return [refused[0], { detail: refused[1] }];
    if (path === `/api/v1/diagrams/${ID}`) {
      if (method === "PATCH") {
        const next = { ...w.diagram, ...body };
        const isPublic = next.visibility === "public";
        next.embed_url = isPublic ? `/embed/${ID}/${TOKEN}` : null;
        next.public_view_url = isPublic
          ? `/public/diagrams/${ID}/${TOKEN}.html`
          : null;
        w.diagram = next;
      }
      return [200, w.diagram];
    }
    if (path.endsWith("/draft")) {
      if (method === "GET") return [404, { detail: "Draft not found" }];
      return [200, { updated_at: "2026-12-08T09:41:00" }];
    }
    if (path.endsWith("/lock")) return [200, { ok: true }];
    if (path.endsWith("/versions")) return [200, { items: w.history }];
    if (path.startsWith("/api/v1/diagram-versions/"))
      return [200, w.versionBodies[path.split("/").pop()]];
    if (path.endsWith("/comments")) return [200, { items: w.comments }];
    if (path.startsWith("/api/v1/comments/")) {
      const id = Number(path.split("/").pop());
      if (method === "DELETE")
        w.comments = w.comments.filter((c) => c.id !== id);
      if (method === "PATCH")
        w.comments = w.comments.map((c) =>
          c.id === id ? { ...c, is_resolved: body.is_resolved } : c,
        );
      return [200, { ok: true }];
    }
    if (path.endsWith("/shares")) {
      if (method === "POST") return [200, { id: 52 }];
      return [200, { items: w.shares, can_manage: w.canManage }];
    }
    if (path === `/api/v1/diagrams/${ID}/save`) {
      if (body.base_version_number !== w.versions)
        return [
          409,
          {
            detail: {
              message: "A newer version was saved while you were editing",
              current_version_number: w.versions,
              updated_by: "bea",
              updated_at: "2026-12-08T09:30:00",
            },
          },
        ];
      w.versions += 1;
      w.diagram = {
        ...w.diagram,
        current_version_number: w.versions,
        flowchart_text: body.flowchart_text,
        source_text: body.flowchart_text,
        svg_xml: body.svg_xml,
      };
      return [200, { id: 10, version_number: w.versions }];
    }
    if (path.endsWith("/export/google-drive"))
      return [200, { name: "expense-approval.svg" }];
    if (path === "/api/v1/tags") return [200, { items: [] }];
    if (path === "/api/v1/folders") return [200, { items: [] }];
    return undefined;
  };
}

async function shell(t, options = {}) {
  const w = world(options);
  // Waits of five seconds (a comment's Undo, its toast) run when the test
  // says; the autosave's quiet and a modal's closing pass at once.
  const later = [];
  const page = await appPage(t, "diagram.html", SCRIPTS, {
    me: options.me,
    query: `?id=${ID}`,
    api: fixture(w),
    setup(window) {
      const wait = window.setTimeout.bind(window);
      const stop = window.clearTimeout.bind(window);
      window.setTimeout = (fn, ms, ...rest) => {
        if (ms === 5000 || ms >= 60000) {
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
      window.mermaid = {
        initialize() {},
        render: async (_id, source) => ({
          svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60" width="120" height="60"><text>${source.split("\n").length} lines</text></svg>`,
        }),
      };
      if (options.innerWidth)
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          value: options.innerWidth,
        });
      if (options.stored)
        window.localStorage.setItem(
          "midena.inspector",
          JSON.stringify(options.stored),
        );
      options.setup?.(window);
    },
  });
  const pass = async (ms) => {
    const due = later.filter((entry) => entry.ms === ms);
    for (const entry of due) later.splice(later.indexOf(entry), 1);
    for (const entry of due) entry.fn();
    await page.wait();
  };
  const key = (target, init) => {
    const ev = new page.window.KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(ev);
    return ev;
  };
  const shown = (id) => page.$(id).classList.contains("show");
  const submit = async (id) => {
    page
      .$(id)
      .dispatchEvent(new page.window.Event("submit", { cancelable: true }));
    await page.wait();
  };
  const patches = () => json(page.sent("PATCH", `/api/v1/diagrams/${ID}`));
  return { ...page, w, pass, key, shown, submit, patches };
}

// --- The header ---------------------------------------------------------------

test("the title renames in place for those who may change it", async (t) => {
  const p = await shell(t);
  const title = p.$("diagramTitle");
  const input = p.$("diagramTitleInput");
  assert.equal(title.tabIndex, 0);
  assert.equal(title.getAttribute("aria-describedby"), "diagramTitleHint");
  assert.equal(p.doc.title, "MIDENA · Expense approval");

  // Escape keeps the name.
  await p.click(title);
  assert.equal(input.classList.contains("d-none"), false);
  assert.ok(title.classList.contains("d-none"));
  assert.equal(input.value, "Expense approval");
  input.value = "Something else";
  p.key(input, { key: "Escape" });
  await p.wait();
  assert.ok(input.classList.contains("d-none"));
  assert.equal(title.textContent, "Expense approval");
  assert.deepEqual(p.patches(), []);

  // Enter (or F2) on the focused title starts, Enter saves, once.
  p.key(title, { key: "F2" });
  input.value = `  Expense approval ${HOSTILE}  `;
  p.key(input, { key: "Enter" });
  input.dispatchEvent(new p.window.Event("blur"));
  await p.wait();
  assert.deepEqual(p.patches(), [{ name: `Expense approval ${HOSTILE}` }]);
  assert.equal(title.textContent, `Expense approval ${HOSTILE}`);
  assert.equal(title.querySelectorAll("img").length, 0);
  assert.ok(input.classList.contains("d-none"));
  assert.equal(p.$("nameInput").value, `Expense approval ${HOSTILE}`);

  // An empty name changes nothing.
  await p.click(title);
  input.value = "   ";
  p.key(input, { key: "Enter" });
  await p.wait();
  assert.equal(p.patches().length, 1);
  assert.ok(input.classList.contains("d-none"));
});

test("a refused rename says why and keeps what was typed", async (t) => {
  const p = await shell(t, {
    refuse: { [`PATCH /api/v1/diagrams/${ID}`]: [400, "Name is too long"] },
  });
  await p.click("diagramTitle");
  p.$("diagramTitleInput").value = "New name";
  p.key(p.$("diagramTitleInput"), { key: "Enter" });
  await p.wait();
  assert.deepEqual(p.toasts().at(-1), [
    "danger",
    "The diagram was not renamed: Name is too long",
  ]);
  assert.equal(p.$("diagramTitleInput").classList.contains("d-none"), false);
  assert.equal(p.$("diagramTitleInput").value, "New name");
  assert.equal(p.$("diagramTitle").textContent, "Expense approval");
});

test("readers cannot rename, and their details are read-only", async (t) => {
  const p = await shell(t, {
    diagram: { can_write: false, can_delete: false, can_manage_sharing: false },
    me: account("normal", { permissions: [] }),
  });
  const title = p.$("diagramTitle");
  assert.equal(title.hasAttribute("tabindex"), false);
  await p.click(title);
  p.key(title, { key: "Enter" });
  assert.ok(p.$("diagramTitleInput").classList.contains("d-none"));
  assert.equal(p.$("nameInput").disabled, true);
  assert.ok(p.$("saveMetaBtn").classList.contains("d-none"));
  assert.match(p.$("detailsState").textContent, /view these details/);
  assert.ok(p.$("deleteDiagramBtn").classList.contains("d-none"));
  assert.deepEqual(p.patches(), []);
});

// Every action the header and sidebar offered before the shell was tidied,
// by its former control, and where it is now.
const FORMER_ACTIONS = {
  toggleSidebarBtn: "#editorHeader #toggleSidebarBtn",
  toggleEditorBtn: "#editorHeader .dropdown-menu #toggleEditorBtn",
  saveBtn: "#editorHeader #saveBtn",
  saveTemplateBtn: "#editorHeader .dropdown-menu #saveTemplateBtn",
  importBtn: "#editorHeader .dropdown-menu #importBtn",
  cloneBtn: "#editorHeader .dropdown-menu #cloneBtn",
  releaseLockBtn: "#editorHeader .dropdown-menu #releaseLockBtn",
  deleteDiagramBtn: "#editorHeader .dropdown-menu #deleteDiagramBtn",
  embedBtn: "#shareModal #embedCode",
  copyEmbedBtn: "#shareModal #copyEmbedBtn",
  openSharingBtn: "#editorHeader #shareBtn",
  visibilityInput: '#shareModal input[name="visibility"]',
  apiAccessInput: "#shareModal #apiAccessInput",
  shareForm: "#shareModal #shareForm",
  'data-export="bpmn"': "#exportModal #exportFormatSource",
  'data-export="svg"': "#exportModal #exportFormatSvg",
  'data-export="png"': "#exportModal #exportFormatPng",
  'data-export="jpg"': "#exportModal #exportFormatJpg",
  'data-export="pdf"': "#exportModal #exportFormatPdf",
  googleDriveBtn: "#exportModal #exportToDrive",
  saveMetaBtn: "#diagramSidebar #inspectorDetails #saveMetaBtn",
  commentForm: "#diagramSidebar #inspectorComments #commentForm",
  versions: "#diagramSidebar #inspectorVersions #versions",
  entityLinkForm: "#diagramSidebar #inspectorLinks #entityLinkForm",
  metadataLinkForm: "#diagramSidebar #inspectorLinks #metadataLinkForm",
  restoreDraftBtn: "#draftBanner #restoreDraftBtn",
  discardDraftBtn: "#draftBanner #discardDraftBtn",
  checkLockBtn: "#lockBanner #checkLockBtn",
  clearLockBtn: "#lockBanner #clearLockBtn",
};

// The dialogs and panel the former actions live in now, and what opens them.
const OPENERS = {
  shareModal: "shareBtn",
  exportModal: "exportBtn",
  shortcutsModal: "shortcutsBtn",
};

test("every action the editor offered is still reachable", async (t) => {
  const p = await shell(t, {
    me: account("admin", { permissions: ["template.manage"] }),
  });
  for (const [former, now] of Object.entries(FORMER_ACTIONS))
    assert.ok(p.doc.querySelector(now), `${former} → ${now}`);
  // The header holds the primary actions and the menu, nothing more.
  assert.deepEqual(
    [...p.doc.querySelectorAll(".editor-actions > button")].map((b) => b.id),
    ["saveBtn", "shareBtn", "exportBtn", "toggleSidebarBtn"],
  );
  for (const [modal, opener] of Object.entries(OPENERS)) {
    await p.click(opener);
    assert.ok(p.shown(modal), `${opener} opens ${modal}`);
    p.$(modal).classList.remove("show");
  }
  // The inspector toggle shows the panel the inspector's actions live in.
  const open = !p.$("diagramSidebar").classList.contains("d-none");
  await p.click("toggleSidebarBtn");
  assert.equal(!p.$("diagramSidebar").classList.contains("d-none"), !open);
  // The check finds an action left out.
  assert.equal(p.doc.querySelector("#editorHeader #embedBtn"), null);
  assert.deepEqual(p.errors.map(String), []);
});

// --- The Share dialog ------------------------------------------------------------

test("the Share dialog lists people as text and adds them by name or email", async (t) => {
  const p = await shell(t);
  await p.click("shareBtn");
  assert.ok(p.shown("shareModal"));
  assert.equal(p.$("shareModalTitle").textContent, "Share “Expense approval”");
  await p.wait();
  assert.match(p.$("shares").textContent, /<img src=x/);
  assert.equal(p.$("shares").querySelectorAll("img").length, 0);
  assert.equal(p.window.pwned, undefined);
  assert.match(p.$("shares").textContent, /Editor/);
  assert.match(p.$("shareHelp").textContent, /^You own this diagram\./);
  p.$("shareIdentifier").value = " bea@example.org ";
  p.$("shareRole").value = "editor";
  p.$("shareNotify").checked = false;
  await p.submit("shareForm");
  assert.deepEqual(json(p.sent("POST", `/api/v1/diagrams/${ID}/shares`)), [
    { identifier: "bea@example.org", role: "editor", notify: false },
  ]);
  // The editor's own address, always.
  assert.equal(
    p.$("editorLinkInput").value,
    `https://midena.example/diagram.html?id=${ID}`,
  );
});

test("making a diagram public asks first, then offers its link and embed code", async (t) => {
  const p = await shell(t);
  await p.click("shareBtn");
  const choice = (value) => p.$(`visibility-${value}`);
  // The names are app.js's.
  for (const value of ["private", "internal", "public"])
    assert.equal(
      p.doc.querySelector(`label[for="visibility-${value}"]`).textContent,
      p.window.MIDENA.visibilityLabel(value),
    );
  assert.equal(choice("internal").checked, true);
  assert.ok(p.$("publicLinkBlock").classList.contains("d-none"));
  assert.match(p.$("publicLinkNote").textContent, /Public link and embed/);

  await p.choose(choice("public"), "public");
  assert.equal(
    p.$("visibilityConfirmText").textContent,
    "Anyone with the link can view this diagram.",
  );
  assert.equal(p.$("visibilityConfirm").classList.contains("d-none"), false);
  assert.deepEqual(p.patches(), []);
  await p.click("visibilityCancelBtn");
  assert.equal(choice("internal").checked, true);
  assert.deepEqual(p.patches(), []);

  choice("public").checked = true;
  await p.choose(choice("public"), "public");
  await p.click("visibilityConfirmBtn");
  assert.deepEqual(p.patches(), [{ visibility: "public" }]);
  assert.equal(choice("public").checked, true);
  assert.equal(p.$("publicLinkBlock").classList.contains("d-none"), false);
  assert.equal(
    p.$("publicLinkInput").value,
    `https://midena.example/public/diagrams/${ID}/${TOKEN}.html`,
  );
  assert.match(
    p.$("embedCode").value,
    new RegExp(`^<iframe src="https://midena\\.example/embed/${ID}/${TOKEN}"`),
  );
  assert.match(p.$("diagramMeta").textContent, /Public link and embed$/);

  // Leaving public warns that the links stop working.
  await p.choose(choice("private"), "private");
  assert.match(p.$("visibilityConfirmText").textContent, /stop working/);
  await p.click("visibilityConfirmBtn");
  assert.deepEqual(p.patches().at(-1), { visibility: "private" });
  assert.ok(p.$("publicLinkBlock").classList.contains("d-none"));
  // Between the other two, the change applies at once.
  await p.choose(choice("internal"), "internal");
  assert.deepEqual(p.patches().at(-1), { visibility: "internal" });
});

test("API access is its own change, for the author and administrators only", async (t) => {
  const p = await shell(t);
  await p.click("shareBtn");
  assert.equal(p.$("apiAccessInput").disabled, false);
  assert.ok(p.$("apiAccessNote").classList.contains("d-none"));
  p.$("apiAccessInput").checked = true;
  await p.choose("apiAccessInput", "on");
  assert.deepEqual(p.patches(), [{ api_access: true }]);
  assert.equal(p.$("apiAccessInput").checked, true);

  // An editor who is not the author changes general access, not API access
  // or the people it is shared with.
  const editor = await shell(t, {
    diagram: { can_manage_sharing: false, created_by_user_id: "someone" },
    canManage: false,
    me: account("normal", { permissions: ["diagram.write"] }),
  });
  await editor.click("shareBtn");
  assert.equal(editor.$("apiAccessInput").disabled, true);
  assert.equal(editor.$("apiAccessNote").classList.contains("d-none"), false);
  assert.ok(editor.$("shareForm").classList.contains("d-none"));
  assert.match(editor.$("shareHelp").textContent, /^Only the diagram's author/);
  assert.equal(editor.$("visibility-private").disabled, false);
  assert.equal(editor.doc.querySelectorAll("#shares button").length, 0);

  // Readers change nothing, and are told why.
  const reader = await shell(t, {
    diagram: { can_write: false, can_manage_sharing: false },
    canManage: false,
    me: account("normal", { permissions: [] }),
  });
  await reader.click("shareBtn");
  for (const value of ["private", "internal", "public"])
    assert.equal(reader.$(`visibility-${value}`).disabled, true);
  assert.match(
    reader.$("visibilityNote").textContent,
    /Only people who can change/,
  );
});

test("public links and embed code follow the public_diagrams switch", async (t) => {
  const p = await shell(t, {
    diagram: {
      visibility: "public",
      embed_url: `/embed/${ID}/${TOKEN}`,
      public_view_url: `/public/diagrams/${ID}/${TOKEN}.html`,
    },
    me: account("admin", { features: { ...FEATURES, public_diagrams: false } }),
  });
  await p.click("shareBtn");
  assert.ok(p.$("publicLinkBlock").classList.contains("d-none"));
  assert.equal(p.$("embedCode").value, "");
  assert.equal(p.$("visibility-public").disabled, true);
  assert.match(p.$("visibility-public-help").textContent, /turned off/);
  assert.equal(p.$("publicLinkNote").textContent, "");
});

// --- The inspector -------------------------------------------------------------

test("the inspector's tabs answer the keyboard, show counts and are remembered", async (t) => {
  const p = await shell(t);
  // Closed on a narrower screen, at Details.
  assert.ok(p.$("diagramSidebar").classList.contains("d-none"));
  assert.equal(p.$("toggleSidebarBtn").getAttribute("aria-expanded"), "false");
  assert.equal(
    p.$("inspectorTabDetails").getAttribute("aria-selected"),
    "true",
  );
  assert.equal(p.$("inspectorComments").hidden, true);
  // Counts: open comments, versions and links.
  assert.equal(p.$("commentCount").textContent, "2");
  assert.equal(p.$("versionCount").textContent, "2");
  assert.equal(p.$("linkCount").textContent, "1");

  await p.click("toggleSidebarBtn");
  assert.equal(p.$("diagramSidebar").classList.contains("d-none"), false);
  await p.click("inspectorTabComments");
  assert.equal(p.$("inspectorComments").hidden, false);
  assert.equal(p.$("inspectorDetails").hidden, true);
  p.key(p.$("inspectorTabComments"), { key: "ArrowRight" });
  assert.equal(
    p.$("inspectorTabVersions").getAttribute("aria-selected"),
    "true",
  );
  assert.equal(p.doc.activeElement, p.$("inspectorTabVersions"));
  assert.equal(p.$("inspectorTabVersions").tabIndex, 0);
  assert.equal(p.$("inspectorTabComments").tabIndex, -1);
  p.key(p.$("inspectorTabVersions"), { key: "End" });
  assert.equal(p.$("inspectorTabLinks").getAttribute("aria-selected"), "true");
  p.key(p.$("inspectorTabLinks"), { key: "ArrowRight" });
  assert.equal(
    p.$("inspectorTabDetails").getAttribute("aria-selected"),
    "true",
  );
  await p.click("inspectorTabVersions");
  assert.deepEqual(
    JSON.parse(p.window.localStorage.getItem("midena.inspector")),
    { tab: "versions", open: true },
  );

  // The next visit opens where this one left off.
  const again = await shell(t, { stored: { open: true, tab: "versions" } });
  assert.equal(again.$("diagramSidebar").classList.contains("d-none"), false);
  assert.equal(again.$("inspectorVersions").hidden, false);
  // A wide screen opens it by default; a choice made here wins.
  const wide = await shell(t, { innerWidth: 1600 });
  assert.equal(wide.$("diagramSidebar").classList.contains("d-none"), false);
  const closed = await shell(t, { innerWidth: 1600, stored: { open: false } });
  assert.ok(closed.$("diagramSidebar").classList.contains("d-none"));
});

test("details save together, and a refresh keeps changes not yet saved", async (t) => {
  const p = await shell(t);
  assert.equal(p.$("saveMetaBtn").disabled, true);
  await p.type("descriptionInput", "Who approves what");
  assert.equal(p.$("saveMetaBtn").disabled, false);
  assert.equal(p.$("detailsState").textContent, "Unsaved changes");
  // Renaming from the title refreshes the details; the typed description stays.
  await p.click("diagramTitle");
  p.$("diagramTitleInput").value = "Expenses";
  p.key(p.$("diagramTitleInput"), { key: "Enter" });
  await p.wait();
  assert.equal(p.$("descriptionInput").value, "Who approves what");
  assert.equal(p.$("nameInput").value, "Expenses");
  await p.submit("detailsForm");
  // Only what changed is sent.
  assert.deepEqual(p.patches().at(-1), { description: "Who approves what" });
  assert.equal(p.$("saveMetaBtn").disabled, true);
  assert.equal(p.$("detailsState").textContent, "");
  // The tags under the title are links, as text.
  const pill = p.$("diagramTagsDisplay").querySelector("a");
  assert.equal(pill.getAttribute("href"), "/index.html?tag=finance");
});

// --- Comments --------------------------------------------------------------------

test("comments filter by state, and a deletion waits for its Undo", async (t) => {
  const p = await shell(t);
  const shownComments = () =>
    [...p.$("comments").querySelectorAll(".comment-body")].map(
      (n) => n.textContent,
    );
  assert.deepEqual(shownComments(), [`Open one ${HOSTILE}`, "Second open"]);
  assert.equal(p.$("comments").querySelectorAll("img").length, 0);
  await p.click("commentFilterResolved");
  assert.deepEqual(shownComments(), ["Settled"]);
  await p.click("commentFilterAll");
  assert.equal(shownComments().length, 3);
  await p.click("commentFilterOpen");

  const del = () => p.sent("DELETE", "/api/v1/comments/32");
  await p.click(p.doc.querySelector('[data-delete-comment="32"]'));
  assert.deepEqual(shownComments(), [`Open one ${HOSTILE}`]);
  assert.equal(p.$("commentCount").textContent, "1");
  assert.deepEqual(del(), []);
  const undo = p.doc.querySelector(".toast [data-toast-action]");
  assert.equal(undo.textContent, "Undo");
  await p.click(undo);
  assert.deepEqual(shownComments(), [`Open one ${HOSTILE}`, "Second open"]);
  await p.pass(5000);
  assert.deepEqual(del(), []);

  // Left alone, it is deleted once its Undo runs out.
  await p.click(p.doc.querySelector('[data-delete-comment="32"]'));
  assert.deepEqual(del(), []);
  await p.pass(5000);
  assert.equal(del().length, 1);
  assert.deepEqual(shownComments(), [`Open one ${HOSTILE}`]);

  // Leaving the page deletes what waits, with a request that outlives it.
  await p.click(p.doc.querySelector('[data-delete-comment="31"]'));
  p.window.dispatchEvent(new p.window.Event("pagehide"));
  await p.wait();
  const index = p.requests.findIndex(
    ([method, path]) => method === "DELETE" && path === "/api/v1/comments/31",
  );
  assert.ok(index >= 0);
  assert.equal(p.requestOptions[index].keepalive, true);
});

// --- Versions --------------------------------------------------------------------

test("a version shows read-only in place of the editor, which it leaves alone", async (t) => {
  const p = await shell(t);
  const rows = p.$("versions").querySelectorAll("[data-version]");
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /^Version 3 Current/);
  assert.match(rows[1].textContent, /bea/);
  await p.type("flowchartSource", MINE);
  await p.click(p.doc.querySelector('[data-version="7"]'));
  assert.equal(p.$("versionView").classList.contains("d-none"), false);
  assert.ok(
    p.doc.querySelector(".diagram-card").classList.contains("version-viewing"),
  );
  assert.match(
    p.$("versionViewTitle").textContent,
    /^Viewing version 2 \(.+, bea, “Older”\)$/,
  );
  // Its stored drawing, filtered: no script, no handler.
  const drawing = p.$("versionViewDrawing");
  assert.match(drawing.textContent, /Older/);
  assert.equal(drawing.querySelectorAll("script").length, 0);
  assert.equal(drawing.querySelectorAll("svg").length > 0, true);
  assert.equal(drawing.querySelectorAll("[onload]").length, 0);
  assert.equal(p.window.pwned, undefined);
  // Nothing replaced the editor's work.
  assert.equal(p.$("flowchartSource").value, MINE);
  assert.equal(p.shown("replaceModal"), false);
  assert.equal(
    p.doc.querySelector('[data-version="7"]').getAttribute("aria-current"),
    "true",
  );

  await p.click("backToCurrentBtn");
  assert.ok(p.$("versionView").classList.contains("d-none"));
  assert.equal(
    p.doc.querySelector(".diagram-card").classList.contains("version-viewing"),
    false,
  );
  // Escape leaves it too.
  await p.click(p.doc.querySelector('[data-version="7"]'));
  p.key(p.doc.body, { key: "Escape" });
  assert.ok(p.$("versionView").classList.contains("d-none"));
  // Choosing the current version is going back to it.
  await p.click(p.doc.querySelector('[data-version="9"]'));
  assert.ok(p.$("versionView").classList.contains("d-none"));
  assert.equal(p.$("flowchartSource").value, MINE);
});

test("comparing with the current version shows each line as text, within bounds", async (t) => {
  const many = Array.from(
    { length: 5001 },
    (_, i) => `    N${i} --> N${i + 1}`,
  );
  const p = await shell(t, {
    diagram: {
      source_text: `${SAVED}\n    B --> X["${HOSTILE}"]`,
      flowchart_text: `${SAVED}\n    B --> X["${HOSTILE}"]`,
    },
    history: [
      ...HISTORY,
      {
        id: 6,
        version_number: 1,
        diagram_type: "flowchart",
        created_at: "2026-11-01T10:00:00",
      },
    ],
    versionBodies: {
      6: {
        id: 6,
        version_number: 1,
        diagram_type: "flowchart",
        created_at: "2026-11-01T10:00:00",
        source_text: ["flowchart LR", ...many].join("\n"),
        svg_xml: null,
      },
    },
  });
  await p.click(p.doc.querySelector('[data-version="7"]'));
  assert.equal(p.$("compareVersionBtn").classList.contains("d-none"), false);
  await p.click("compareVersionBtn");
  assert.equal(p.$("compareVersionBtn").getAttribute("aria-pressed"), "true");
  assert.ok(p.$("versionViewDrawing").classList.contains("d-none"));
  const lines = [...p.$("versionDiffLines").querySelectorAll(".diff-line")];
  const of = (kind) =>
    lines
      .filter((line) => line.classList.contains(`diff-${kind}`))
      .map((line) => line.querySelector(".diff-text").textContent);
  assert.deepEqual(of("del"), [
    '    A["Start"] --> C["Check"]',
    '    C --> B["End"]',
  ]);
  assert.deepEqual(of("add"), [
    '    A["Start"] --> B["End"]',
    `    B --> X["${HOSTILE}"]`,
  ]);
  assert.equal(p.$("versionDiffLines").querySelectorAll("img").length, 0);
  assert.match(
    p.$("versionDiffSummary").textContent,
    /^From version 2 to the current version \(3\): 2 lines added, 2 removed\.$/,
  );

  // A version too long to compare says so, and its source shows as text.
  await p.click(p.doc.querySelector('[data-version="6"]'));
  assert.match(p.$("versionViewDrawing").textContent, /no stored drawing/);
  await p.click("compareVersionBtn");
  assert.match(
    p.$("versionDiffSummary").textContent,
    /too long to compare here \(over 5,000 lines\)/,
  );
  assert.equal(p.$("versionDiffLines").children.length, 0);
});

test("the line diff folds unchanged runs and matches moved lines", async (t) => {
  const p = await shell(t);
  const DIFF = p.window.MIDENA_LINE_DIFF;
  const before = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  const after = [...before];
  after[10] = "changed";
  const result = DIFF.diffLines(before.join("\n"), after.join("\n"));
  assert.equal(result.added, 1);
  assert.equal(result.removed, 1);
  assert.deepEqual(
    json(DIFF.folded(result.lines)).map((line) => line.kind),
    [
      "fold",
      "same",
      "same",
      "same",
      "del",
      "add",
      "same",
      "same",
      "same",
      "fold",
    ],
  );
  assert.deepEqual(json(DIFF.diffLines("", "a")), {
    tooLarge: false,
    lines: [{ kind: "add", text: "a" }],
    added: 1,
    removed: 0,
  });
  // The longest common run is kept, whatever lies between.
  const moved = DIFF.diffLines("a\nb\nc\nd", "b\nc\na\nd");
  assert.deepEqual(
    json(moved.lines).map((l) => `${l.kind}:${l.text}`),
    ["del:a", "same:b", "same:c", "add:a", "same:d"],
  );
  // The largest table the diff fills, and the costliest accepted pair, all
  // lines different, stay within bounds.
  const side = Math.floor(Math.sqrt(DIFF.MAX_CELLS)) - 1;
  const tableStart = Date.now();
  const filled = DIFF.diffLines(
    Array.from({ length: side }, (_, i) => `a${i % 7}`).join("\n"),
    Array.from({ length: side }, (_, i) => `a${i % 5}`).join("\n"),
  );
  assert.ok(filled.added > 0);
  assert.ok(Date.now() - tableStart < 3000);
  const left = Array.from({ length: DIFF.MAX_LINES }, (_, i) => `l${i}`);
  const right = Array.from({ length: DIFF.MAX_LINES }, (_, i) => `r${i}`);
  const started = Date.now();
  const wide = DIFF.diffLines(left.join("\n"), right.join("\n"));
  assert.equal(wide.removed, DIFF.MAX_LINES);
  assert.ok(Date.now() - started < 2000);
});

test("restoring a version saves it as a new one, asking before it replaces work", async (t) => {
  const p = await shell(t);
  await p.type("flowchartSource", MINE);
  await p.wait();
  await p.click(p.doc.querySelector('[data-version="7"]'));
  await p.click("restoreVersionBtn");
  assert.ok(p.shown("replaceModal"));
  assert.match(p.$("replaceModalText").textContent, /^Restoring version 2 /);
  await p.click("cancelReplaceBtn");
  assert.equal(p.$("flowchartSource").value, MINE);
  assert.equal(p.$("versionView").classList.contains("d-none"), false);
  assert.deepEqual(p.sent("POST", `/api/v1/diagrams/${ID}/save`), []);

  await p.click("restoreVersionBtn");
  await p.click("confirmReplaceBtn");
  const [saved] = json(p.sent("POST", `/api/v1/diagrams/${ID}/save`));
  assert.equal(saved.base_version_number, 3);
  assert.equal(saved.change_summary, "Restored version 2");
  assert.equal(saved.flowchart_text, OLDER);
  assert.ok(p.$("versionView").classList.contains("d-none"));
  assert.equal(p.$("draftState").textContent, "Saved as version 4");
  // Undo brings the work the restore replaced back to the editor.
  await p.click(p.doc.querySelector(".toast [data-toast-action]"));
  assert.equal(p.$("flowchartSource").value, MINE);
});

test("a restore after someone else saved asks what to do, and readers cannot restore", async (t) => {
  const p = await shell(t);
  p.w.versions = 4;
  await p.click(p.doc.querySelector('[data-version="7"]'));
  await p.click("restoreVersionBtn");
  assert.ok(p.shown("conflictModal"));
  assert.equal(p.$("flowchartSource").value, OLDER);

  const reader = await shell(t, {
    diagram: { can_write: false },
    me: account("normal", { permissions: [] }),
  });
  await reader.click(reader.doc.querySelector('[data-version="7"]'));
  assert.equal(reader.$("restoreVersionBtn").disabled, true);
  assert.match(reader.$("restoreVersionBtn").title, /not change it/);
});

// --- Export -------------------------------------------------------------------------

test("the Export dialog offers each format with the options it takes", async (t) => {
  const written = [];
  const p = await shell(t, {
    setup(window) {
      window.ClipboardItem = class {
        constructor(items) {
          this.items = items;
        }
      };
      Object.defineProperty(window.navigator, "clipboard", {
        configurable: true,
        value: { write: async (items) => written.push(...items) },
      });
    },
  });
  await p.click("exportBtn");
  assert.ok(p.shown("exportModal"));
  assert.equal(p.$("exportSourceLabel").textContent, "Flowchart source (.mmd)");
  const pick = (id) => p.click(id);
  // SVG: no image options.
  assert.equal(p.$("exportRasterOptions").hidden, true);
  await pick("exportFormatJpg");
  assert.equal(p.$("exportRasterOptions").hidden, false);
  assert.equal(p.$("exportTransparentField").hidden, true);
  await pick("exportFormatPng");
  assert.equal(p.$("exportTransparentField").hidden, false);
  assert.equal(p.$("exportDestination").hidden, false);
  assert.equal(p.$("copyImageBtn").classList.contains("d-none"), false);

  // A PNG at 4×, transparent: the drawing loses its white page.
  p.$("exportScale4").checked = true;
  p.$("exportTransparent").checked = true;
  await p.submit("exportForm");
  assert.deepEqual(p.record.downloads.at(-1).name, "expense-approval.png");
  const transparent = p.record.canvases.at(-1);
  assert.equal(transparent.fill, undefined);
  const page =
    /data-midena-svg-bg|<rect x="0" y="0" width="[\d.]+" height="[\d.]+" fill="#ffffff"\/>/;
  assert.doesNotMatch(await p.blobText(p.record.blobs.at(-1)), page);
  assert.equal(p.shown("exportModal"), false);

  // At 1× on white: a quarter of the width.
  await p.click("exportBtn");
  p.$("exportScale1").checked = true;
  p.$("exportTransparent").checked = false;
  await p.submit("exportForm");
  const plain = p.record.canvases.at(-1);
  assert.equal(plain.fill, "#ffffff");
  assert.match(await p.blobText(p.record.blobs.at(-1)), page);
  assert.equal(transparent.width, plain.width * 4);

  // Copy image puts a PNG on the clipboard.
  await p.click("exportBtn");
  await p.click("copyImageBtn");
  assert.equal(written.length, 1);
  const png = await written[0].items["image/png"];
  assert.equal(png.type, "image/png");
  assert.deepEqual(p.toasts().at(-1), ["success", "Image copied."]);

  // Google Drive is a destination: SVG and source come from the saved version.
  await pick("exportFormatSvg");
  await pick("exportToDrive");
  assert.equal(p.$("exportConfirmBtn").textContent, "Export to Google Drive");
  assert.equal(p.$("copyImageBtn").classList.contains("d-none"), true);
  await p.submit("exportForm");
  assert.deepEqual(
    json(p.sent("POST", `/api/v1/diagrams/${ID}/export/google-drive`)),
    [{ format: "svg" }],
  );
  // The source, with its fixed name.
  await p.click("exportBtn");
  await pick("exportToDevice");
  await pick("exportFormatSource");
  await p.submit("exportForm");
  assert.equal(p.record.downloads.at(-1).name, "expense-approval.mmd");
  assert.deepEqual(p.errors.map(String), []);
});

test("Google Drive is not offered while its feature is off", async (t) => {
  const p = await shell(t, {
    me: account("admin", {
      features: { ...FEATURES, google_drive_export: false },
    }),
  });
  await p.click("exportBtn");
  assert.equal(p.$("exportDestination").hidden, true);
  // Even a destination chosen by hand downloads.
  p.$("exportToDrive").checked = true;
  await p.submit("exportForm");
  assert.deepEqual(
    p.sent("POST", `/api/v1/diagrams/${ID}/export/google-drive`),
    [],
  );
  assert.equal(p.record.downloads.at(-1).name, "expense-approval.svg");
});

// --- Keyboard shortcuts ---------------------------------------------------------

test("? opens the shortcuts sheet, except where another reads the key", async (t) => {
  const p = await shell(t);
  for (const target of [
    p.$("flowchartSource"),
    p.$("nameInput"),
    (() => {
      const editor = p.doc.createElement("div");
      editor.className = "cm-editor";
      const line = p.doc.createElement("div");
      editor.append(line);
      p.doc.body.append(editor);
      return line;
    })(),
    (() => {
      const area = p.doc.createElement("div");
      area.setAttribute("contenteditable", "true");
      p.doc.body.append(area);
      return area;
    })(),
    p.$("canvas"),
  ]) {
    const ev = p.key(target, { key: "?" });
    assert.equal(ev.defaultPrevented, false);
    assert.equal(p.shown("shortcutsModal"), false);
  }
  assert.equal(
    p.key(p.doc.body, { key: "?", ctrlKey: true }).defaultPrevented,
    false,
  );
  assert.equal(p.key(p.doc.body, { key: "?" }).defaultPrevented, true);
  assert.ok(p.shown("shortcutsModal"));
  const groups = [...p.doc.querySelectorAll("[data-shortcut-group]")].map(
    (g) => g.dataset.shortcutGroup,
  );
  assert.deepEqual(groups, [
    "Diagram",
    "View (with the drawing focused)",
    "Source editor",
    "Flowchart (with the drawing focused)",
  ]);
  const sheet = p.$("shortcutSheet").textContent;
  assert.match(sheet, /Ctrl\+SSave a version/);
  const listed = p.window.MIDENA_DIAGRAM_SOURCE_SHORTCUTS;
  const source = p.doc.querySelector('[data-shortcut-group="Source editor"]');
  if (Array.isArray(listed) && listed.length)
    assert.equal(source.querySelectorAll("tr").length, listed.length);
  else assert.match(source.textContent, /Validate/);
  // From the menu too, and not over another dialog.
  p.$("shortcutsModal").classList.remove("show");
  await p.click("shortcutsBtn");
  assert.ok(p.shown("shortcutsModal"));
});

test("the sheet names ⌘ on Apple devices and lists bpmn-js's keys for BPMN", async (t) => {
  const p = await shell(t, {
    diagram: {
      diagram_type: "bpmn",
      bpmn_xml: "<definitions/>",
      source_text: "<definitions/>",
    },
    setup(window) {
      Object.defineProperty(window.navigator, "platform", {
        configurable: true,
        value: "MacIntel",
      });
      window.BpmnJS = class {
        constructor() {
          this.services = {
            eventBus: { on() {} },
            canvas: {
              resized() {},
              zoom: () => 1,
              addMarker() {},
              removeMarker() {},
            },
            overlays: { add: () => "o", remove() {} },
            elementRegistry: { get: () => null, getAll: () => [] },
          };
        }
        get(name) {
          return this.services[name];
        }
        async importXML() {}
      };
    },
  });
  p.key(p.doc.body, { key: "?" });
  const bpmn = p.doc.querySelector(
    '[data-shortcut-group="BPMN editor (with the drawing focused)"]',
  );
  assert.ok(bpmn);
  const rows = [...bpmn.querySelectorAll("tr")].map((row) =>
    [...row.querySelectorAll("kbd")].map((k) => k.textContent).join(" "),
  );
  for (const keys of ["⌘ Z", "H", "L", "S", "C", "E", "R", "⌘ F"])
    assert.ok(rows.includes(keys), keys);
  assert.equal(p.$("saveBtn").title, "Save a new version (⌘+S)");
});
