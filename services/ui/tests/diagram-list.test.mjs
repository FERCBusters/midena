// The diagram list's quick creation and finding: the New diagram gallery
// (one click on a type or a template), the import and full-form paths, the
// empty states, the list/grid layout, grid thumbnails and Recently opened.
// Names and drawings are hostile: names reach the page as text, and a
// drawing only as an image svgImageFromMarkup built from cleaned markup.
// Requests reach the API as services/api/app/api/routes/diagrams.py,
// templates.py and thumbnails.py answer them.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { account, appPage } from "./support/app-page.mjs";
import { unnamedButtons } from "./support/accessible-names.mjs";

const HOSTILE = '<img src=x onerror="window.pwned=1">Escalation';
const HOSTILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="window.pwned=2" viewBox="0 0 9 9">' +
  "<script>window.pwned=3</script>" +
  '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>' +
  "<style>body{display:none}</style>" +
  '<rect width="5" height="5" onclick="window.pwned=4"/><text>Drawn</text></svg>';
const OPS = "11111111-1111-4111-8111-111111111111";
const D1 = "aaaaaaaa-0000-4000-8000-000000000001";
const D2 = "aaaaaaaa-0000-4000-8000-000000000002";
const D3 = "aaaaaaaa-0000-4000-8000-000000000003";
const NEW = "bbbbbbbb-0000-4000-8000-000000000001";
const T1 = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01";
const T2 = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a02";
const RECENT_KEY = `midena.recent.${account().id}`;

const diagram = (uuid, name, extra = {}) => ({
  uuid,
  name,
  folder_id: null,
  folder_name: null,
  diagram_type: "flowchart",
  visibility: "internal",
  tags: [],
  can_write: true,
  locked: false,
  updated_at: "2026-12-08T09:00:00",
  ...extra,
});

function world(options = {}) {
  return {
    folders: options.folders || [
      { id: OPS, name: "Operations", parent_id: null, description: null },
    ],
    diagrams: options.diagrams || [
      diagram(D1, "Order flow", { folder_id: OPS }),
      diagram(D2, HOSTILE, { diagram_type: "bpmn" }),
    ],
    templates: options.templates || [
      {
        id: T1,
        name: `${HOSTILE} template`,
        description: "<b>Two</b> paths",
        diagram_type: "sequence",
        has_preview: true,
      },
      {
        id: T2,
        name: "Plain",
        description: null,
        diagram_type: "sequence",
        has_preview: false,
      },
    ],
    // Each diagram's thumbnail answer: [status, body], or a function
    // returning one (or a promise of one).
    thumbnails: options.thumbnails || {},
    created: [],
  };
}

function fixture(w) {
  return (method, path, body, query) => {
    if (path === "/api/v1/folders")
      return [
        200,
        {
          items: w.folders.map((f) => ({
            ...f,
            diagram_count: w.diagrams.filter((d) => d.folder_id === f.id)
              .length,
          })),
          total: w.diagrams.length,
          unfiled_count: w.diagrams.filter((d) => !d.folder_id).length,
        },
      ];
    if (path === "/api/v1/diagrams" && method === "GET") {
      const folder = query.get("folder_id");
      const q = (query.get("q") || "").toLowerCase();
      const items = w.diagrams.filter(
        (d) =>
          (!folder || d.folder_id === folder) &&
          (!q || d.name.toLowerCase().includes(q)),
      );
      // Pages as the API does, by the limit and offset asked for.
      const limit = Number(query.get("limit") || 50);
      const offset = Number(query.get("offset") || 0);
      return [
        200,
        {
          total: items.length,
          limit,
          offset,
          items: items.slice(offset, offset + limit),
        },
      ];
    }
    if (path === "/api/v1/diagrams" && method === "POST") {
      w.created.push(body);
      return [200, { ...diagram(NEW, body.name), uuid: NEW }];
    }
    const thumb = path.match(/^\/api\/v1\/diagrams\/([^/]+)\/thumbnail$/);
    if (thumb) {
      const id = decodeURIComponent(thumb[1]);
      const answer = w.thumbnails[id];
      if (typeof answer === "function") return answer(id);
      if (answer) return answer;
      const found = w.diagrams.find((d) => d.uuid === id);
      return found
        ? [
            200,
            {
              uuid: id,
              name: found.name,
              diagram_type: found.diagram_type,
              svg: HOSTILE_SVG,
            },
          ]
        : [404, { detail: "Diagram not found" }];
    }
    if (path === "/api/v1/templates" && method === "GET") {
      const items = w.templates.filter(
        (t) => t.diagram_type === query.get("diagram_type"),
      );
      return [200, { total: items.length, limit: 200, offset: 0, items }];
    }
    const template = path.match(/^\/api\/v1\/templates\/([^/]+)$/);
    if (template)
      return [200, { svg_xml: HOSTILE_SVG, source_text: "sequenceDiagram" }];
    if (path === "/api/v1/tags" || path === "/api/v1/diagram-tags")
      return [200, { items: [] }];
    if (path === "/api/v1/diagram-ai/status")
      return [200, { enabled: false, allowed: false }];
    if (path === "/api/v1/auth/logout") return [200, {}];
    return undefined;
  };
}

async function listPage(t, options = {}) {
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
        for (const [key, value] of Object.entries(options.storage || {}))
          window.localStorage.setItem(key, value);
        options.setup?.(window);
      },
      api: fixture(w),
    },
  );
  const cards = () =>
    [...page.doc.querySelectorAll("#diagramGrid > li")].map(
      (li) => li.querySelector(".card-body a").textContent,
    );
  const thumbs = () => [
    ...page.doc.querySelectorAll("#diagramGrid [data-thumbnail]"),
  ];
  const thumbnailRequests = () =>
    page.asked().filter((r) => r.endsWith("/thumbnail"));
  const recent = () => JSON.parse(page.window.localStorage.getItem(RECENT_KEY));
  return { ...page, w, cards, thumbs, thumbnailRequests, recent };
}

async function blobsText(p) {
  return Promise.all(p.record.blobs.map((blob) => p.blobText(blob)));
}

// -- The New diagram gallery --------------------------------------------------

test("one click on a type creates it, untitled and private, in the open folder", async (t) => {
  const p = await listPage(t, { query: `?folder_id=${OPS}` });
  await p.click("newDiagramBtn");
  assert.equal(p.$("diagramModal").classList.contains("show"), true);
  // The gallery comes first; the full form waits under More options.
  assert.equal(p.$("newDiagramGallery").hidden, false);
  assert.equal(p.$("newDiagramMore").hidden, true);
  assert.equal(p.$("newDiagramCreateBtn").hidden, true);
  assert.match(p.$("newDiagramWhere").textContent, /goes in Operations/);
  assert.deepEqual(p.texts("#newDiagramTypeCards .type-card-title"), [
    "Flowchart",
    "Web sequence",
    "BPMN",
    "Canvas (free layout)",
  ]);
  await p.click(
    p.doc.querySelector('#newDiagramTypeCards [data-create-type="sequence"]'),
  );
  assert.deepEqual(JSON.parse(JSON.stringify(p.w.created)), [
    {
      name: "Untitled web sequence diagram",
      diagram_type: "sequence",
      folder_id: OPS,
      visibility: "private",
      api_access: false,
    },
  ]);
  assert.equal(p.$("diagramModal").classList.contains("show"), false);
  assert.equal(p.navigations(), 1);
  // The new diagram is the first of those recently opened.
  assert.deepEqual(p.recent()[0], {
    id: NEW,
    name: "Untitled web sequence diagram",
  });
});

test("outside a folder a new diagram is unfiled, and a refusal is shown", async (t) => {
  const p = await listPage(t);
  await p.click("newDiagramBtn");
  assert.match(p.$("newDiagramWhere").textContent, /is unfiled/);
  await p.click(
    p.doc.querySelector('#newDiagramTypeCards [data-create-type="bpmn"]'),
  );
  assert.equal(p.w.created[0].folder_id, null);
  assert.equal(p.w.created[0].name, "Untitled BPMN diagram");
});

test("a refused quick creation is reported and the cards work again", async (t) => {
  const w = world();
  const page = await appPage(
    t,
    "index.html",
    [
      "rendered-diagram-interactions.js",
      "pages/canvas-model.js",
      "pages/index.js",
    ],
    {
      api: (method, path, body, query) =>
        method === "POST" && path === "/api/v1/diagrams"
          ? [403, { detail: "Diagram write permission required" }]
          : fixture(w)(method, path, body, query),
    },
  );
  await page.click("newDiagramBtn");
  const card = page.doc.querySelector('[data-create-type="flowchart"]');
  await page.click(card);
  assert.deepEqual(page.toasts().slice(-1), [
    ["danger", "Diagram write permission required"],
  ]);
  assert.equal(page.navigations(), 0);
  assert.equal(card.disabled, false);
  assert.equal(
    page.doc.querySelector('[data-create-type="bpmn"]').disabled,
    false,
  );
});

test("a template card creates from the template, named as it is", async (t) => {
  const p = await listPage(t, { query: `?folder_id=${OPS}` });
  await p.click("newDiagramBtn");
  // Flowchart is chosen first; it has no templates here.
  assert.match(
    p.$("newDiagramTemplates").textContent,
    /No Flowchart templates/,
  );
  await p.click(p.doc.querySelector('[data-template-type="sequence"]'));
  assert.equal(p.$("diagramType").value, "sequence");
  assert.equal(
    p.doc
      .querySelector('[data-template-type="sequence"]')
      .getAttribute("aria-pressed"),
    "true",
  );
  const cards = [
    ...p.$("newDiagramTemplates").querySelectorAll("[data-create-template]"),
  ];
  assert.deepEqual(
    cards.map((c) => c.querySelector(".fw-semibold").textContent),
    [`${HOSTILE} template`, "Plain"],
  );
  // Names and descriptions are text; the preview is an image of cleaned
  // markup, and only a template with a preview is fetched.
  assert.equal(p.doc.querySelector("#newDiagramTemplates b"), null);
  assert.equal(p.doc.querySelectorAll("#newDiagramTemplates img").length, 1);
  assert.match(
    p.doc.querySelector("#newDiagramTemplates img").getAttribute("src"),
    /^blob:/,
  );
  assert.deepEqual(
    p.asked().filter((r) => r.startsWith("GET /api/v1/templates/")),
    [`GET /api/v1/templates/${T1}`],
  );
  assert.equal(p.window.pwned, undefined);
  await p.click(cards[0]);
  assert.deepEqual(JSON.parse(JSON.stringify(p.w.created)), [
    {
      name: `${HOSTILE} template`,
      diagram_type: "sequence",
      template_id: T1,
      folder_id: OPS,
      visibility: "private",
      api_access: false,
    },
  ]);
  assert.equal(p.navigations(), 1);
});

test("the full form stays under More options, with every field", async (t) => {
  const p = await listPage(t, { query: `?folder_id=${OPS}` });
  await p.click("newDiagramBtn");
  await p.click("newDiagramMoreBtn");
  assert.equal(p.$("newDiagramMore").hidden, false);
  assert.equal(p.$("newDiagramMoreBtn").getAttribute("aria-expanded"), "true");
  assert.equal(p.$("newDiagramCreateBtn").hidden, false);
  assert.equal(p.$("diagramFolder").value, OPS);
  assert.equal(p.$("diagramName").placeholder, "Untitled flowchart");
  // A blank name takes the type's untitled name.
  p.$("diagramTags").value = "ops, review";
  p.$("diagramVisibility").value = "internal";
  p.$("diagramForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const sent = JSON.parse(JSON.stringify(p.w.created[0]));
  assert.equal(sent.name, "Untitled flowchart");
  assert.equal(sent.diagram_type, "flowchart");
  assert.deepEqual(sent.tags, ["ops", "review"]);
  assert.equal(sent.visibility, "internal");
  assert.equal(sent.folder_id, OPS);
});

test("imported code sets its type and creates from the code", async (t) => {
  const p = await listPage(t);
  await p.click("newDiagramBtn");
  await p.click("newDiagramImportTab");
  assert.equal(p.$("newDiagramImport").hidden, false);
  assert.equal(p.$("newDiagramGallery").hidden, true);
  assert.equal(
    p.$("newDiagramImportTab").getAttribute("aria-selected"),
    "true",
  );
  // Importing needs the details, so they open, with the Create button.
  assert.equal(p.$("newDiagramMore").hidden, false);
  assert.equal(p.$("newDiagramCreateBtn").hidden, false);
  const bpmn =
    '<?xml version="1.0"?><bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"/>';
  await p.type("diagramImportCode", bpmn, "change");
  assert.equal(p.$("diagramType").value, "bpmn");
  await p.type("diagramImportCode", "sequenceDiagram\n  A->>B: hi", "change");
  assert.equal(p.$("diagramType").value, "sequence");
  // Code in no recognised form leaves the type as it is.
  await p.type("diagramImportCode", "%% a comment\nflowchart LR", "change");
  assert.equal(p.$("diagramType").value, "sequence");
  await p.type("diagramImportCode", "  graph TD\n  A-->B", "change");
  assert.equal(p.$("diagramType").value, "flowchart");
  p.$("diagramForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  const sent = JSON.parse(JSON.stringify(p.w.created[0]));
  assert.equal(sent.flowchart_text, "graph TD\n  A-->B");
  assert.equal(sent.name, "Untitled flowchart");
  assert.equal("template_id" in sent, false);
  // Arrow keys move between the dialog's tabs.
  p.$("newDiagramImportTab").dispatchEvent(
    new p.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
  );
  await p.wait();
  assert.equal(p.$("newDiagramGallery").hidden, false);
  assert.equal(p.doc.activeElement, p.$("newDiagramGalleryTab"));
});

test("the Ask AI tab is offered to accounts that may use AI", async (t) => {
  let page;
  const w = world();
  page = await appPage(
    t,
    "index.html",
    [
      "rendered-diagram-interactions.js",
      "pages/canvas-model.js",
      "pages/index.js",
    ],
    {
      api: (method, path, body, query) =>
        path === "/api/v1/diagram-ai/status"
          ? [200, { enabled: true, allowed: true }]
          : fixture(w)(method, path, body, query),
    },
  );
  await page.click("newDiagramBtn");
  assert.equal(
    page.$("newDiagramAskAiBtn").classList.contains("d-none"),
    false,
  );
  await page.click("newDiagramAskAiBtn");
  assert.equal(page.$("newDiagramAiBody").hidden, false);
  assert.equal(page.$("newDiagramSendAiPromptBtn").disabled, false);
  assert.match(page.$("newDiagramAiChatMessages").textContent, /flowchart/);
});

// -- Paging --------------------------------------------------------------------

test("the diagrams page from above the list or below it, to either end", async (t) => {
  const many = Array.from({ length: 120 }, (_, i) =>
    diagram(
      `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      `Diagram ${String(i).padStart(3, "0")}`,
    ),
  );
  const p = await listPage(t, { diagrams: many });
  const button = (host, name) =>
    p.$(host).querySelector(`[data-pager="${name}"]`);
  const offsets = () =>
    p
      .asked()
      .filter((r) => r.startsWith("GET /api/v1/diagrams?"))
      .map((r) => new URLSearchParams(r.split("?")[1]).get("offset"));
  assert.equal(p.$("pagerInfo").textContent, "1-50 of 120");
  assert.equal(p.$("diagramPagerTop").hidden, false);
  assert.equal(button("diagramPagerTop", "prev").disabled, true);
  await p.click(button("diagramPagerBottom", "last"));
  assert.equal(p.$("pagerInfo").textContent, "101-120 of 120");
  assert.equal(p.doc.querySelectorAll("#diagramRows tr").length, 20);
  assert.equal(button("diagramPagerTop", "next").disabled, true);
  await p.click(button("diagramPagerTop", "prev"));
  assert.equal(p.$("pagerInfo").textContent, "51-100 of 120");
  await p.click(button("diagramPagerBottom", "first"));
  assert.equal(p.$("pagerInfo").textContent, "1-50 of 120");
  assert.deepEqual(offsets().slice(-3), ["100", "50", "0"]);
});

test("a short list of diagrams needs no pager", async (t) => {
  const p = await listPage(t);
  assert.equal(p.$("diagramPagerTop").hidden, true);
  assert.equal(p.$("diagramPagerBottom").hidden, true);
});

// -- Empty states -------------------------------------------------------------

test("an account with no diagrams is offered its first, by type", async (t) => {
  const p = await listPage(t, { diagrams: [] });
  assert.equal(p.$("diagramEmpty").hidden, false);
  assert.equal(p.$("diagramEmpty").dataset.empty, "first");
  assert.match(p.$("diagramEmpty").textContent, /Create your first diagram/);
  assert.equal(p.$("diagramTable").hidden, true);
  assert.equal(p.$("diagramPager").classList.contains("d-none"), true);
  await p.click(
    p.$("diagramEmpty").querySelector('[data-create-type="canvas"]'),
  );
  assert.equal(p.w.created[0].diagram_type, "canvas");
  assert.equal(p.w.created[0].name, "Untitled canvas");
  assert.equal(p.navigations(), 1);
});

test("a reader who may not create is told where diagrams appear", async (t) => {
  const p = await listPage(t, {
    diagrams: [],
    me: account("normal", { permissions: [] }),
  });
  assert.equal(p.$("diagramEmpty").dataset.empty, "first");
  assert.match(p.$("diagramEmpty").textContent, /No diagrams yet/);
  assert.equal(p.$("diagramEmpty").querySelector("[data-create-type]"), null);
});

test("a search with no result offers to clear the filters", async (t) => {
  const p = await listPage(t, { query: "?tag=ops" });
  assert.equal(p.$("filterCount").textContent, "1");
  assert.equal(p.$("filterCount").hidden, false);
  p.$("q").value = "nothing like it";
  p.$("searchForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.equal(p.$("diagramEmpty").dataset.empty, "no-match");
  assert.match(p.$("diagramEmpty").textContent, /No diagrams match/);
  assert.equal(p.$("diagramEmpty").querySelector("[data-create-type]"), null);
  await p.click(p.$("diagramEmpty").querySelector("[data-clear-filters]"));
  assert.equal(p.$("q").value, "");
  assert.equal(p.$("filterCount").hidden, true);
  assert.equal(p.window.location.search, "");
  const last = p
    .asked()
    .filter((r) => r.startsWith("GET /api/v1/diagrams?"))
    .at(-1);
  assert.doesNotMatch(last, /[?&](q|tags)=/);
  assert.equal(p.$("diagramEmpty").hidden, true);
  assert.equal(p.doc.querySelectorAll("#diagramRows tr").length, 2);
});

test("an empty folder says so and offers a diagram there", async (t) => {
  const p = await listPage(t, {
    diagrams: [diagram(D1, "Elsewhere")],
    query: `?folder_id=${OPS}`,
  });
  assert.equal(p.$("diagramEmpty").dataset.empty, "folder");
  await p.click(p.$("diagramEmpty").querySelector("[data-new-diagram]"));
  assert.equal(p.$("diagramModal").classList.contains("show"), true);
  assert.equal(p.$("diagramFolder").value, OPS);
});

test("the search box is always shown and the filters change the list", async (t) => {
  const p = await listPage(t);
  assert.equal(p.$("searchForm").closest(".collapse"), null);
  assert.ok(p.$("searchFiltersBody").contains(p.$("typeFilter")));
  await p.choose("typeFilter", "bpmn");
  assert.match(
    p
      .asked()
      .filter((r) => r.startsWith("GET /api/v1/diagrams?"))
      .at(-1),
    /diagram_type=bpmn/,
  );
  assert.equal(p.$("filterCount").textContent, "1");
});

// -- Layout and thumbnails ----------------------------------------------------

test("the grid layout is remembered and shows each diagram's drawing as an image", async (t) => {
  const p = await listPage(t);
  assert.equal(p.$("diagramTable").hidden, false);
  assert.equal(p.$("diagramGrid").hidden, true);
  // The list layout asks for no drawing.
  assert.deepEqual(p.thumbnailRequests(), []);
  await p.click("viewGridBtn");
  assert.equal(p.window.localStorage.getItem("midena.index.view"), "grid");
  assert.equal(p.$("viewGridBtn").getAttribute("aria-pressed"), "true");
  assert.equal(p.$("diagramTable").hidden, true);
  assert.equal(p.$("diagramGrid").hidden, false);
  assert.deepEqual(p.cards(), ["Order flow", HOSTILE]);
  assert.equal(p.window.pwned, undefined);
  // Each drawing is an <img> of a blob: address, never markup in the page.
  const images = [...p.$("diagramGrid").querySelectorAll("img")];
  assert.equal(images.length, 2);
  for (const image of images) assert.match(image.getAttribute("src"), /^blob:/);
  assert.equal(p.$("diagramGrid").querySelector("svg, script, style"), null);
  // What the image holds was cleaned first: nothing in it acts.
  for (const text of await blobsText(p)) {
    assert.match(text, /<text>Drawn<\/text>/);
    for (const active of [
      "script",
      "onload",
      "onclick",
      "foreignObject",
      "pwned",
    ])
      assert.equal(text.includes(active), false, active);
  }
  assert.deepEqual(
    p.record.blobs.map((blob) => blob.type),
    ["image/svg+xml", "image/svg+xml"],
  );

  const again = await listPage(t, {
    storage: { "midena.index.view": "grid" },
  });
  assert.equal(again.$("diagramGrid").hidden, false);
  assert.equal(again.$("diagramTable").hidden, true);
  await again.click("viewListBtn");
  assert.equal(again.window.localStorage.getItem("midena.index.view"), "list");
  assert.equal(again.$("diagramTable").hidden, false);
});

test("a grid card is draggable to a folder only when the account may file it", async (t) => {
  const p = await listPage(t, {
    storage: { "midena.index.view": "grid" },
    diagrams: [
      diagram(D1, "Mine"),
      diagram(D2, "Theirs", { can_write: false }),
    ],
  });
  const [mine, theirs] = p.doc.querySelectorAll("#diagramGrid > li");
  assert.equal(mine.dataset.folderItem, D1);
  assert.equal(theirs.dataset.folderItem, undefined);
  assert.ok(mine.querySelector("[data-move-diagram]"));
  assert.equal(theirs.querySelector("[data-move-diagram]"), null);
});

test("a diagram without a drawing shows its type, and a failed thumbnail does too", async (t) => {
  const p = await listPage(t, {
    storage: { "midena.index.view": "grid" },
    thumbnails: {
      [D1]: [
        200,
        { uuid: D1, name: "Order flow", diagram_type: "flowchart", svg: null },
      ],
      [D2]: [500, { detail: "boom" }],
    },
  });
  assert.deepEqual(
    p.thumbs().map((host) => host.dataset.drawn),
    ["false", "false"],
  );
  assert.equal(p.$("diagramGrid").querySelector("img"), null);
  assert.ok(
    p.$("diagramGrid").querySelector(".diagram-thumb-empty .bi-diagram-3"),
  );
  assert.deepEqual(p.toasts(), []);
});

test("thumbnails load at most four at a time", async (t) => {
  const many = Array.from({ length: 10 }, (_, at) =>
    diagram(
      `aaaaaaaa-0000-4000-8000-0000000001${String(at).padStart(2, "0")}`,
      `D${at}`,
    ),
  );
  let inFlight = 0;
  let most = 0;
  const waiting = [];
  const slow = (id) =>
    new Promise((resolve) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      waiting.push(() => {
        inFlight -= 1;
        resolve([
          200,
          { uuid: id, name: id, diagram_type: "flowchart", svg: null },
        ]);
      });
    });
  const p = await listPage(t, {
    storage: { "midena.index.view": "grid" },
    diagrams: many,
    thumbnails: Object.fromEntries(many.map((d) => [d.uuid, slow])),
  });
  assert.equal(most, 4);
  while (waiting.length) {
    waiting.shift()();
    await p.wait(5);
  }
  await p.wait();
  assert.equal(most, 4);
  assert.equal(p.thumbnailRequests().length, 10);
  assert.ok(p.thumbs().every((host) => host.dataset.drawn === "false"));
});

test("with an intersection observer, a drawing loads as its card comes into view", async (t) => {
  let observer;
  const p = await listPage(t, {
    storage: { "midena.index.view": "grid" },
    setup(window) {
      window.IntersectionObserver = class {
        constructor(callback) {
          this.callback = callback;
          this.watched = new Set();
          observer = this;
        }
        observe(el) {
          this.watched.add(el);
        }
        unobserve(el) {
          this.watched.delete(el);
        }
        disconnect() {
          this.watched.clear();
        }
      };
    },
  });
  assert.deepEqual(p.thumbnailRequests(), []);
  assert.equal(observer.watched.size, 2);
  const [first, second] = p.thumbs();
  observer.callback(
    [
      { target: first, isIntersecting: true },
      { target: second, isIntersecting: false },
    ],
    observer,
  );
  await p.wait();
  assert.deepEqual(p.thumbnailRequests(), [
    `GET /api/v1/diagrams/${D1}/thumbnail`,
  ]);
  assert.equal(first.dataset.drawn, "true");
  assert.equal(second.dataset.drawn, undefined);
  assert.deepEqual([...observer.watched], [second]);
});

// -- Recently opened ------------------------------------------------------------

test("recently opened diagrams are checked, and unreadable ones forgotten", async (t) => {
  const GONE = "cccccccc-0000-4000-8000-000000000001";
  const DOWN = "cccccccc-0000-4000-8000-000000000002";
  const p = await listPage(t, {
    storage: {
      [RECENT_KEY]: JSON.stringify([
        { id: D2, name: "Old name" },
        { id: GONE, name: "Taken away" },
        { id: "not-a-uuid", name: "Junk" },
        { id: DOWN, name: "Unchecked" },
      ]),
    },
    thumbnails: { [DOWN]: [503, { detail: "busy" }] },
  });
  assert.equal(p.$("recentSection").hidden, false);
  // Shown by the name the API gives now, as text.
  assert.deepEqual(p.texts("#recentList .recent-name"), [HOSTILE]);
  assert.equal(p.window.pwned, undefined);
  assert.equal(
    p.$("recentList").querySelector("a").getAttribute("href"),
    `/diagram.html?id=${D2}`,
  );
  assert.match(
    p.$("recentList").querySelector("img").getAttribute("src"),
    /^blob:/,
  );
  // One it may no longer read is forgotten; one not checked now is kept.
  assert.deepEqual(p.recent(), [
    { id: D2, name: HOSTILE },
    { id: DOWN, name: "Unchecked" },
  ]);
});

test("there is no Recently opened strip until a diagram is opened, and opening one records it", async (t) => {
  const p = await listPage(t);
  assert.equal(p.$("recentSection").hidden, true);
  assert.deepEqual(p.thumbnailRequests(), []);
  const link = p.$("diagramRows").querySelector(`a[data-open-diagram="${D1}"]`);
  // (The harness's anchors record downloads only, so the click is sent.)
  link.addEventListener("click", (ev) => ev.preventDefault());
  link.dispatchEvent(
    new p.window.MouseEvent("click", { bubbles: true, cancelable: true }),
  );
  assert.deepEqual(p.recent(), [{ id: D1, name: "Order flow" }]);
});

test("Recently opened keeps eight per account and is forgotten on signing out", async (t) => {
  const p = await listPage(t, {
    storage: {
      "midena.recent.someone-else": "[]",
      "midena.index.view": "grid",
    },
  });
  for (let at = 0; at < 10; at += 1)
    p.window.MIDENA.rememberDiagram(
      `dddddddd-0000-4000-8000-0000000000${String(at).padStart(2, "0")}`,
      `D${at}`,
    );
  assert.equal(p.recent().length, 8);
  assert.equal(p.recent()[0].name, "D9");
  // A visit that does not know the name keeps the one remembered.
  p.window.MIDENA.rememberDiagram("DDDDDDDD-0000-4000-8000-000000000005");
  assert.deepEqual(p.recent()[0], {
    id: "dddddddd-0000-4000-8000-000000000005",
    name: "D5",
  });
  p.window.MIDENA.rememberDiagram("javascript:alert(1)", "x");
  assert.equal(p.recent()[0].name, "D5");
  await p.window.MIDENA.logout();
  assert.equal(p.window.localStorage.getItem(RECENT_KEY), null);
  assert.equal(
    p.window.localStorage.getItem("midena.recent.someone-else"),
    null,
  );
  // Other preferences of this browser stay.
  assert.equal(p.window.localStorage.getItem("midena.index.view"), "grid");
});

test("opening the diagram page records the diagram for its account", async (t) => {
  const page = await appPage(t, "index.html", [], {
    address: `https://midena.example/diagram.html?id=${D3.toUpperCase()}`,
    setup: (window) => window.localStorage.clear(),
  });
  await page.window.MIDENA.requireAuth();
  assert.deepEqual(JSON.parse(page.window.localStorage.getItem(RECENT_KEY)), [
    { id: D3, name: "" },
  ]);
});

test("a drawing becomes an image only from cleaned SVG markup", async (t) => {
  const p = await listPage(t, { diagrams: [] });
  const R = p.window.MIDENA_RENDERED;
  for (const notSvg of ["", "<html><script>x</script></html>", "<svg><a></svg"])
    assert.equal(R.svgImageFromMarkup(notSvg), null, notSvg);
  assert.equal(p.record.blobs.length, 0);
  const image = R.svgImageFromMarkup(HOSTILE_SVG, "Preview");
  assert.equal(image.localName, "img");
  assert.equal(image.alt, "Preview");
  assert.equal(image.isConnected, false);
  const [text] = await blobsText(p);
  assert.match(text, /^<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  // The markup as stored would act; the image's copy does not.
  for (const active of ["<script", "onload=", "onclick=", "foreignObject"]) {
    assert.equal(HOSTILE_SVG.includes(active), true, active);
    assert.equal(text.includes(active), false, active);
  }
});

// A stored drawing keeps its <style> (the server's sanitiser allows plain
// CSS), and CSS in an SVG placed in the page applies to the whole page: a
// card's drawing could hide or restyle the list around it. Pages that show
// many drawings show each as an image, which keeps its styles to itself.
const INLINE_DRAWING = /svgNodeFromMarkup\s*(?:\?\.)?\s*\(/;

test("pages that show many drawings show them as images", async () => {
  for (const name of ["pages/index.js", "pages/templates.js"]) {
    const source = await readFile(
      new URL(`../public/${name}`, import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(source, INLINE_DRAWING, name);
    assert.match(source, /svgImageFromMarkup(?:\?\.)?\(/, name);
  }
  // The check catches the insertion the Templates page once made, called
  // directly or optionally.
  assert.match(
    "const node = window.MIDENA_RENDERED.svgNodeFromMarkup(detail?.svg_xml);",
    INLINE_DRAWING,
  );
  assert.match("R?.svgNodeFromMarkup?.(svg)", INLINE_DRAWING);
});

test("every button the list builds has a name, in either layout and in the gallery", async (t) => {
  const p = await listPage(t);
  assert.deepEqual(unnamedButtons(p.doc), []);
  await p.click("viewGridBtn");
  assert.ok(p.doc.querySelector("#diagramGrid > li"));
  await p.click("newDiagramBtn");
  assert.ok(p.doc.querySelector("#newDiagramTypeCards .type-card"));
  assert.deepEqual(unnamedButtons(p.doc), []);
});
