// The Templates page: every account sees the installation's templates with
// their previews; holders of template.manage rename, describe and delete
// them. Names, descriptions and previews are hostile: they reach the page as
// text, and a preview only as an image svgImageFromMarkup built. Requests reach
// the API as services/api/app/api/routes/templates.py answers them.
import test from "node:test";
import assert from "node:assert/strict";
import { account, appPage } from "./support/app-page.mjs";

const HOSTILE = '<img src=x onerror="window.pwned=1">Approval';
const T1 = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a01";
const T2 = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a02";
const T3 = "6d1f0a52-3c1e-4f43-9a51-0b5e2f7c0a03";
const HOSTILE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" onload="window.pwned=2">' +
  "<script>window.pwned=3</script><text>Drawn</text></svg>";

const template = (id, name, diagram_type, extra = {}) => ({
  id,
  name,
  description: null,
  diagram_type,
  has_preview: false,
  updated_at: "2026-12-08T09:00:00",
  ...extra,
});

function world(options = {}) {
  return {
    templates: structuredClone(
      options.templates || [
        template(T1, HOSTILE, "flowchart", {
          description: "<b>Two</b> paths",
          has_preview: true,
        }),
        template(T2, "Sign-in", "sequence"),
        template(T3, "Process", "bpmn", { has_preview: true }),
      ],
    ),
    svg: options.svg || { [T1]: HOSTILE_SVG, [T3]: "not svg" },
    refuse: { ...options.refuse },
  };
}

function fixture(w) {
  return (method, path, body, query) => {
    const refused = w.refuse[`${method} ${path}`];
    if (refused) return [refused[0], { detail: refused[1] }];
    if (path === "/api/v1/templates" && method === "GET") {
      const type = query.get("diagram_type");
      const items = w.templates.filter((t) => !type || t.diagram_type === type);
      return [200, { total: items.length, limit: 200, offset: 0, items }];
    }
    const one = path.match(/^\/api\/v1\/templates\/([^/]+)$/);
    if (one) {
      const id = decodeURIComponent(one[1]);
      const found = w.templates.find((t) => t.id === id);
      if (method === "GET")
        return [200, { ...found, source_text: "x", svg_xml: w.svg[id] }];
      if (method === "DELETE") {
        w.templates = w.templates.filter((t) => t.id !== id);
        return [200, { ok: true }];
      }
      Object.assign(found, body);
      return [200, found];
    }
    return undefined;
  };
}

async function templatesPage(t, options = {}) {
  const w = world(options);
  const page = await appPage(
    t,
    "templates.html",
    ["rendered-diagram-interactions.js", "pages/templates.js"],
    { me: options.me, confirm: options.confirm, api: fixture(w) },
  );
  const cards = () => [...page.doc.querySelectorAll("[data-template-id]")];
  const card = (id) => page.doc.querySelector(`[data-template-id="${id}"]`);
  const names = () => page.texts("[data-template-name]");
  return { ...page, w, cards, card, names };
}

const member = (permissions = []) =>
  account("normal", { username: "member", permissions });

test("templates are listed by name as text, with their previews as drawings", async (t) => {
  const p = await templatesPage(t, { me: member() });
  assert.deepEqual(p.names(), [HOSTILE, "Sign-in", "Process"]);
  // The hostile name is text: the only images are the previews.
  assert.equal(
    p.doc.querySelector("img:not([data-template-preview] img)"),
    null,
  );
  assert.equal(p.window.pwned, undefined);
  assert.deepEqual(p.texts("[data-template-description]"), [
    "<b>Two</b> paths",
  ]);
  assert.equal(p.doc.querySelector("b"), null);
  assert.equal(p.$("templateCount").textContent, "3 templates");
  assert.match(p.card(T2).textContent, /Web sequence diagram · Updated/);

  // A preview is an image of the markup with anything that could act
  // removed: no SVG of it enters the page, so its styles stay inside it.
  const drawn = p.card(T1).querySelector("[data-template-preview] img");
  assert.match(drawn.getAttribute("src"), /^blob:/);
  assert.equal(drawn.alt, `Preview of ${HOSTILE}`);
  assert.equal(p.doc.querySelector("[data-template-preview] svg"), null);
  const [markup] = await Promise.all(p.record.blobs.map((b) => p.blobText(b)));
  assert.match(markup, /<text>Drawn<\/text>/);
  assert.equal(markup.includes("script"), false);
  assert.equal(markup.includes("onload"), false);
  // Only templates with a preview are fetched; one that is not SVG says so.
  assert.deepEqual(
    p.asked().filter((r) => r.startsWith("GET /api/v1/templates/")),
    [`GET /api/v1/templates/${T1}`, `GET /api/v1/templates/${T3}`],
  );
  assert.match(p.card(T3).textContent, /The preview cannot be shown/);
  assert.match(p.card(T2).textContent, /No preview/);

  // Accounts without template.manage are offered nothing to change.
  assert.equal(p.doc.querySelector("[data-edit-template]"), null);
  assert.equal(p.doc.querySelector("[data-delete-template]"), null);
  assert.match(p.$("templatesIntro").textContent, /Template managers/);
});

test("the type filter asks the API for one type", async (t) => {
  const p = await templatesPage(t, { me: member() });
  await p.choose("templateTypeFilter", "sequence");
  assert.ok(p.asked().includes("GET /api/v1/templates?diagram_type=sequence"));
  assert.deepEqual(p.names(), ["Sign-in"]);
  assert.equal(p.$("templateCount").textContent, "1 template");
  await p.choose("templateTypeFilter", "");
  assert.equal(p.names().length, 3);
});

test("managers rename, describe and delete templates", async (t) => {
  const answers = [false, true];
  const p = await templatesPage(t, {
    me: member(["template.manage"]),
    confirm: () => answers.shift(),
  });
  assert.equal(p.doc.querySelectorAll("[data-edit-template]").length, 3);

  await p.click(p.card(T2).querySelector("[data-edit-template]"));
  assert.ok(p.$("templateEditModal").classList.contains("show"));
  assert.equal(p.$("templateEditName").value, "Sign-in");
  p.$("templateEditName").value = "Sign-in with MFA";
  p.$("templateEditDescription").value = "";
  p.$("templateEditForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.deepEqual(
    JSON.parse(JSON.stringify(p.sent("PATCH", `/api/v1/templates/${T2}`))),
    [{ name: "Sign-in with MFA", description: null }],
  );
  assert.equal(p.$("templateEditModal").classList.contains("show"), false);
  assert.ok(p.names().includes("Sign-in with MFA"));

  // Cancelling the question deletes nothing; confirming deletes.
  await p.click(p.card(T1).querySelector("[data-delete-template]"));
  assert.deepEqual(p.sent("DELETE", `/api/v1/templates/${T1}`), []);
  assert.match(p.record.confirms[0], /Delete the template “<img/);
  await p.click(p.card(T1).querySelector("[data-delete-template]"));
  assert.equal(p.sent("DELETE", `/api/v1/templates/${T1}`).length, 1);
  assert.deepEqual(p.names(), ["Sign-in with MFA", "Process"]);
  assert.deepEqual(p.toasts().slice(-1), [["success", "Template deleted."]]);
});

test("the edit dialog cancels, and a refusal is shown", async (t) => {
  const p = await templatesPage(t, {
    me: account("admin"),
    refuse: {
      [`PATCH /api/v1/templates/${T3}`]: [400, "Template name is required"],
    },
  });
  await p.click(p.card(T3).querySelector("[data-edit-template]"));
  await p.click("templateEditCancel");
  assert.equal(p.$("templateEditModal").classList.contains("show"), false);
  // A submit with nothing chosen sends nothing.
  p.$("templateEditForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.deepEqual(p.sent("PATCH", `/api/v1/templates/${T3}`), []);

  await p.click(p.card(T3).querySelector("[data-edit-template]"));
  p.$("templateEditName").value = " ";
  p.$("templateEditForm").dispatchEvent(
    new p.window.Event("submit", { cancelable: true }),
  );
  await p.wait();
  assert.deepEqual(p.toasts().slice(-1), [
    ["danger", "Template name is required"],
  ]);
});

test("empty lists and failures say what happened", async (t) => {
  const empty = await templatesPage(t, { me: member(), templates: [] });
  assert.equal(empty.$("templateCount").textContent, "0 templates");
  assert.match(empty.$("templateList").textContent, /^No templates yet\.$/);
  const managing = await templatesPage(t, {
    me: member(["template.manage"]),
    templates: [],
  });
  assert.match(managing.$("templateList").textContent, /Save as template/);

  const broken = await templatesPage(t, {
    me: member(),
    refuse: {
      [`GET /api/v1/templates/${T1}`]: [500, "Boom"],
      "GET /api/v1/templates": [500, "Templates could not load"],
    },
  });
  assert.deepEqual(broken.toasts(), [["danger", "Templates could not load"]]);

  const previewFails = await templatesPage(t, {
    me: member(),
    refuse: { [`GET /api/v1/templates/${T1}`]: [500, "Boom"] },
  });
  assert.match(previewFails.card(T1).textContent, /could not load/);
  await previewFails.choose("templateTypeFilter", "bpmn");
  previewFails.w.refuse["GET /api/v1/templates"] = [500, "Gone"];
  await previewFails.choose("templateTypeFilter", "");
  assert.deepEqual(previewFails.toasts().slice(-1), [["danger", "Gone"]]);
});

test("a deletion the API refuses is shown", async (t) => {
  const p = await templatesPage(t, {
    me: account("admin"),
    refuse: {
      [`DELETE /api/v1/templates/${T2}`]: [
        403,
        "Template management permission required",
      ],
    },
  });
  await p.click(p.card(T2).querySelector("[data-delete-template]"));
  assert.deepEqual(p.toasts().slice(-1), [
    ["danger", "Template management permission required"],
  ]);
  assert.equal(p.cards().length, 3);
});
