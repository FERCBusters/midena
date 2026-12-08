// The account page: profile, preferences and category colours,
// subscriptions, the asker's questions, shortcuts, and the password tab.
import test from "node:test";
import assert from "node:assert/strict";
import { account, appPage } from "./support/app-page.mjs";

const local = (text) => new Date(`${text}Z`).toLocaleString();

const FRAMEWORKS = [
  { id: 3, machine_name: "tax", display_name: "Taxonomy" },
  { id: 4, machine_name: "alt", display_name: "" },
];
const NODES = {
  3: [
    { id: 30, key: "root", display_name: "Root", parent_id: null, level: 0 },
    { id: 32, key: "wallet", display_name: "Wallet", parent_id: 30, level: 1 },
    {
      id: 31,
      key: "identity",
      display_name: "Identity",
      parent_id: 30,
      level: 1,
    },
    { id: 33, key: "keys", display_name: "Keys", parent_id: 32, level: 2 },
  ],
  4: [],
};
const SUBSCRIPTIONS = [
  {
    project_id: 5,
    project_name: "Wallet <Kit>",
    organisation: "Acme",
    project_type: "library",
    notify_new_versions: true,
    notify_questions: false,
  },
  { project_id: 6, project_machine_name: "other", notify_questions: true },
  { project_id: 8, notify_new_versions: false },
];

function local_account(role = "engineer", extra = {}) {
  return account(role, {
    email: "ada@example.org",
    auth_method: "local",
    password_features_enabled: true,
    ...extra,
  });
}

function accountPage(t, options = {}) {
  const world = {
    preferences: { ...options.preferences },
    shortcuts: structuredClone(options.shortcuts || []),
    subscriptions: structuredClone(options.subscriptions || []),
    fail: { ...options.fail },
    aiRequests: structuredClone(options.aiRequests || []),
  };
  const themes = [];
  const api = (method, path, body, query) => {
    const failure = world.fail[`${method} ${path}`];
    if (failure) return [failure[0], { detail: failure[1] }];
    if (path === "/api/v1/frameworks")
      return [200, { items: options.frameworks || FRAMEWORKS }];
    const nodes = path.match(/^\/api\/v1\/frameworks\/(\d+)\/nodes$/);
    if (nodes) return [200, { tree: [], items: NODES[nodes[1]] }];
    if (path === "/api/v1/me/preferences") {
      if (method === "PUT") Object.assign(world.preferences, body);
      return [200, world.preferences];
    }
    if (path === "/api/v1/me/sso-emails")
      return [200, { smtp_configured: false, addresses: [] }];
    if (path === "/api/v1/me/mfa")
      return [
        200,
        options.mfa || {
          local_enabled: true,
          enabled: false,
          totp: false,
          credentials: [],
        },
      ];
    if (path === "/api/v1/me/notifications") return [200, options.mail || []];
    if (path === "/api/v1/me/subscriptions")
      return [200, { items: world.subscriptions }];
    const subscription = path.match(
      /^\/api\/v1\/projects\/(\d+)\/subscription$/,
    );
    if (subscription)
      return [
        200,
        {
          subscribed: body.notify_new_versions || body.notify_questions,
          ...body,
        },
      ];
    if (path === "/api/v1/me/shortcuts" && method === "GET")
      return [
        200,
        options.shortcutsAsList ? world.shortcuts : { items: world.shortcuts },
      ];
    if (path === "/api/v1/me/shortcuts" && method === "POST") {
      world.shortcuts.push({ id: 70 + world.shortcuts.length, ...body });
      return [201, {}];
    }
    const shortcut = path.match(/^\/api\/v1\/me\/shortcuts\/(.+)$/);
    if (shortcut) {
      world.shortcuts = world.shortcuts.filter(
        (s) => String(s.id) !== decodeURIComponent(shortcut[1]),
      );
      return [200, {}];
    }
    if (path === "/api/v1/me/ai-history") {
      const offset = Number(query.get("offset"));
      const size = options.aiPage || 50;
      return [
        200,
        {
          items: world.aiRequests
            .slice(offset, offset + size)
            .map(({ id, created_at, diagram, outcome, prompt }) => ({
              id,
              created_at,
              diagram,
              outcome,
              prompt: prompt.slice(0, 20),
            })),
          total: world.aiRequests.length,
          offset,
          limit: size,
        },
      ];
    }
    const aiRequest = path.match(/^\/api\/v1\/me\/ai-history\/(.+)$/);
    if (aiRequest) {
      const id = decodeURIComponent(aiRequest[1]);
      const found = world.aiRequests.find((item) => item.id === id);
      if (!found) return [404, { detail: "AI request not found" }];
      if (method === "DELETE") {
        world.aiRequests = world.aiRequests.filter((item) => item.id !== id);
        return [200, { ok: true }];
      }
      return [200, found];
    }
    if (path === "/api/v1/me/questions")
      return [200, { items: options.questions || [] }];
    return null;
  };
  return appPage(
    t,
    "account.html",
    ["pages/ai-history-view.js", "pages/account.js"],
    {
      me: local_account(),
      ...options,
      api,
      setup(window) {
        if (options.designSystem) {
          window.mospUi.THEMES = [
            { id: "ink", name: "Ink" },
            { id: "paper", name: "Paper" },
          ];
          window.mospUi.applyTheme = (id) => themes.push(id);
        }
      },
    },
  ).then((page) => ({
    ...page,
    world,
    themes,
    async submit(form) {
      page
        .$(form)
        .dispatchEvent(
          new page.window.Event("submit", { bubbles: true, cancelable: true }),
        );
      await page.wait();
    },
    colours: () =>
      [...page.doc.querySelectorAll("#colorRows [data-full-key]")].map(
        (row) => [
          row.dataset.fullKey,
          row.querySelector(".fw-semibold").textContent,
          row.querySelector("input").value,
          row.querySelector(".badge").textContent,
        ],
      ),
    subscriptionRows: () =>
      [
        ...page.doc.querySelectorAll("#subscriptionsList [data-project-id]"),
      ].map((row) => [
        row.querySelector("a").textContent,
        row.querySelector("a").getAttribute("href"),
        row.querySelector(".text-muted")?.textContent || "",
        row.querySelector('[data-sub-field="notify_new_versions"]').checked,
        row.querySelector('[data-sub-field="notify_questions"]').checked,
        row.querySelector("[data-sub-status]").textContent,
      ]),
  }));
}

test("the profile shows who is signed in and their role", async (t) => {
  const page = await accountPage(t);
  assert.deepEqual(page.errors, []);
  assert.deepEqual(
    ["profileUser", "profileUsername", "profileRole", "profileEmail"].map(
      (id) => page.$(id).textContent,
    ),
    ["ada", "ada", "engineer", "ada@example.org"],
  );
  const bare = await accountPage(t, {
    me: local_account("viewer", { email: null, effective_role: undefined }),
  });
  assert.equal(bare.$("profileEmail").textContent, "Not set");
  assert.equal(bare.$("profileRole").textContent, "viewer");
});

test("a signed-out visitor is sent to sign in", async (t) => {
  const page = await accountPage(t, { me: null });
  assert.equal(page.navigations(), 1);
  assert.equal(page.$("profileUser").textContent, "");
});

test("the address opens the matching tab, and showing a tab records it", async (t) => {
  const page = await accountPage(t, { hash: "#Shortcuts" });
  assert.deepEqual(page.record.tabs, ["shortcuts"]);
  page
    .$("tabBtnPreferences")
    .dispatchEvent(new page.window.Event("shown.bs.tab", { bubbles: true }));
  assert.equal(page.window.location.hash, "#preferences");

  const unknown = await accountPage(t, { hash: "#nowhere" });
  assert.deepEqual(unknown.record.tabs, []);
});

test("start pages are offered by role and the saved one is selected", async (t) => {
  const options = (page) =>
    [...page.$("defaultStartPage").options].map((option) => option.value);
  const engineer = await accountPage(t, {
    preferences: { default_start_page: "/admin.html" },
  });
  assert.deepEqual(options(engineer), [
    "/index.html",
    "/folders.html",
    "/templates.html",
    "/tags.html",
    "/account.html",
  ]);
  // A saved page this role may not open falls back to the first offered.
  assert.equal(engineer.$("defaultStartPage").value, "/index.html");

  const admin = await accountPage(t, {
    me: local_account("admin"),
    preferences: { default_start_page: "/admin.html" },
  });
  assert.deepEqual(options(admin), [
    "/index.html",
    "/folders.html",
    "/templates.html",
    "/tags.html",
    "/account.html",
    "/admin.html",
  ]);
  assert.equal(admin.$("defaultStartPage").value, "/admin.html");
});

test("changing the start page saves it with the current preferences", async (t) => {
  const page = await accountPage(t, {
    preferences: { sticky_enabled: true },
  });
  await page.choose("defaultStartPage", "/folders.html");
  const sent = page.sent("PUT", "/api/v1/me/preferences");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].default_start_page, "/folders.html");
  assert.equal(sent[0].sticky_enabled, true);
  assert.deepEqual(page.toasts(), [["info", "Preferences saved."]]);

  page.world.fail["PUT /api/v1/me/preferences"] = [
    500,
    "Preferences unavailable",
  ];
  await page.choose("defaultStartPage", "/account.html");
  assert.deepEqual(page.toasts().at(-1), ["danger", "Preferences unavailable"]);
});

test("the diagram layout switches show and save their preference", async (t) => {
  const page = await accountPage(t, {
    preferences: {
      diagram_source_collapsed_by_default: false,
      diagram_sidebar_collapsed_by_default: true,
    },
  });
  assert.equal(page.$("prefDiagramSourceCollapsed").checked, false);
  assert.equal(page.$("prefDiagramSidebarCollapsed").checked, true);
  page.$("prefDiagramSourceCollapsed").checked = true;
  page
    .$("prefDiagramSourceCollapsed")
    .dispatchEvent(new page.window.Event("change", { bubbles: true }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const sent = page.sent("PUT", "/api/v1/me/preferences");
  assert.equal(sent.at(-1).diagram_source_collapsed_by_default, true);
});

test("the sticky and auto-apply switches show and save their preference", async (t) => {
  const page = await accountPage(t, {
    preferences: { sticky_enabled: false, auto_apply_enabled: false },
  });
  assert.equal(page.$("prefSticky").checked, false);
  assert.equal(page.$("prefAutoApply").checked, false);
  page.$("prefSticky").checked = true;
  await page.choose("prefSticky", "on");
  page.$("prefAutoApply").checked = true;
  await page.choose("prefAutoApply", "on");
  assert.deepEqual(page.sent("PUT", "/api/v1/me/preferences"), [
    { sticky_enabled: true },
    { auto_apply_enabled: true },
  ]);
  assert.deepEqual(page.toasts(), [
    ["success", "Sticky preference saved."],
    ["success", "Auto-apply preference saved."],
  ]);

  page.world.fail["PUT /api/v1/me/preferences"] = [
    500,
    "Preferences unavailable",
  ];
  await page.choose("prefSticky", "on");
  await page.choose("prefAutoApply", "on");
  assert.deepEqual(page.toasts().slice(2), [
    ["danger", "Preferences unavailable"],
    ["danger", "Preferences unavailable"],
  ]);
});

test("themes come from the design system and apply as they are chosen", async (t) => {
  const page = await accountPage(t, {
    designSystem: true,
    preferences: { theme: "paper" },
  });
  assert.deepEqual(
    [...page.$("prefTheme").options].map((o) => [o.value, o.textContent]),
    [
      ["ink", "Ink"],
      ["paper", "Paper"],
    ],
  );
  assert.equal(page.$("prefTheme").value, "paper");
  await page.choose("prefTheme", "ink");
  assert.equal(page.themes.at(-1), "ink");
  assert.deepEqual(page.sent("PUT", "/api/v1/me/preferences"), [
    { theme: "ink" },
  ]);
  assert.deepEqual(page.toasts(), [["success", "Theme updated."]]);

  page.world.fail["PUT /api/v1/me/preferences"] = [
    500,
    "Preferences unavailable",
  ];
  await page.choose("prefTheme", "paper");
  assert.deepEqual(page.toasts().at(-1), ["danger", "Preferences unavailable"]);
});

test("a deployment's own theme list wins, and the page themes itself without the design system", async (t) => {
  const page = await accountPage(t, {
    me: local_account("engineer", {
      available_themes: [
        { id: "ink", name: "Ink" },
        { id: "dusk", name: "Dusk <dark>" },
      ],
    }),
  });
  assert.deepEqual(
    [...page.$("prefTheme").options].map((o) => o.textContent),
    ["Ink", "Dusk <dark>"],
  );
  assert.equal(page.doc.documentElement.dataset.theme, "ink");
  await page.choose("prefTheme", "dusk");
  assert.equal(page.doc.documentElement.dataset.theme, "dusk");
  assert.equal(page.window.localStorage.getItem("keen_theme"), "dusk");

  // With neither list, the one built-in theme is offered.
  const plain = await accountPage(t);
  assert.deepEqual(
    [...plain.$("prefTheme").options].map((o) => o.value),
    ["ink"],
  );
});

const QUESTIONS = [
  {
    project_id: 5,
    project_display_name: "Wallet <Kit>",
    status: "answered",
    updated_at: "2026-03-04T10:00:00",
    posts: [
      { body: "First" },
      { body: `  Is it\n maintained? ${"x".repeat(200)}` },
    ],
  },
  {
    project_id: 6,
    status: "open",
    updated_at: "2026-03-05T10:00:00",
    posts: [],
  },
];

const SHORTCUTS = [
  { id: 71, name: "Zebra", url: "https://example.org/z" },
  { id: 72, name: "", url: "/manifests.html?q=wallet" },
  { id: 73, name: "Broken", href: "javascript:alert(1)" },
];

test("shortcuts are listed by name, and only safe addresses become links", async (t) => {
  const page = await accountPage(t, {
    shortcuts: SHORTCUTS,
    shortcutsAsList: true,
  });
  assert.deepEqual(page.texts("#shortcutsList .fw-semibold"), [
    "Shortcut",
    "Broken",
    "Zebra",
  ]);
  assert.deepEqual(
    [...page.$("shortcutsList").querySelectorAll("a")].map((a) => [
      a.getAttribute("href"),
      a.getAttribute("target"),
    ]),
    [["https://example.org/z", "_blank"]],
  );
  assert.match(page.$("shortcutsList").textContent, /javascript:alert\(1\)/);
  const none = await accountPage(t);
  assert.equal(none.$("shortcutsList").textContent, "No shortcuts saved yet.");
});

test("a shortcut needs a name and a safe address before it is saved", async (t) => {
  const page = await accountPage(t);
  await page.click("addShortcutBtn");
  page.$("shortcutName").value = "Mine";
  page.$("shortcutUrl").value = "javascript:alert(1)";
  await page.click("addShortcutBtn");
  assert.deepEqual(page.sent("POST", "/api/v1/me/shortcuts"), []);
  assert.deepEqual(page.toasts(), [
    ["danger", "Please provide both a name and a URL."],
    [
      "danger",
      "Invalid or unsafe URL. Use an http(s) URL or a same-site path (starting with /).",
    ],
  ]);

  page.$("shortcutUrl").value = " https://example.org/mine ";
  page
    .$("shortcutUrl")
    .dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "a" }));
  page.$("shortcutUrl").dispatchEvent(
    new page.window.KeyboardEvent("keydown", {
      key: "Enter",
      cancelable: true,
    }),
  );
  await page.wait();
  assert.deepEqual(page.sent("POST", "/api/v1/me/shortcuts"), [
    { name: "Mine", url: "https://example.org/mine" },
  ]);
  assert.equal(page.$("shortcutName").value, "");
  assert.equal(page.$("shortcutUrl").value, "");
  assert.deepEqual(page.texts("#shortcutsList .fw-semibold"), ["Mine"]);
  assert.deepEqual(page.toasts().at(-1), ["success", "Shortcut saved."]);
});

test("a refused shortcut is reported from the button and from Enter", async (t) => {
  const page = await accountPage(t, {
    fail: { "POST /api/v1/me/shortcuts": [400, "Too many shortcuts"] },
  });
  page.$("shortcutName").value = "Mine";
  page.$("shortcutUrl").value = "https://example.org/mine";
  await page.click("addShortcutBtn");
  page
    .$("shortcutUrl")
    .dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter" }));
  await page.wait();
  assert.deepEqual(page.toasts(), [
    ["danger", "Too many shortcuts"],
    ["danger", "Too many shortcuts"],
  ]);
  assert.equal(page.$("shortcutName").value, "Mine");
});

test("removing a shortcut asks first", async (t) => {
  const declined = await accountPage(t, {
    shortcuts: SHORTCUTS,
    confirm: false,
  });
  await declined.click(declined.doc.querySelector('[data-del="71"]'));
  assert.deepEqual(declined.record.confirms, ["Remove this shortcut?"]);
  assert.deepEqual(declined.sent("DELETE", "/api/v1/me/shortcuts/71"), []);

  const page = await accountPage(t, { shortcuts: SHORTCUTS });
  await page.click(page.doc.querySelector('[data-del="71"]'));
  assert.deepEqual(page.sent("DELETE", "/api/v1/me/shortcuts/71"), [undefined]);
  assert.deepEqual(page.texts("#shortcutsList .fw-semibold"), [
    "Shortcut",
    "Broken",
  ]);
  assert.deepEqual(page.toasts(), [["success", "Shortcut removed."]]);

  page.world.fail["DELETE /api/v1/me/shortcuts/72"] = [500, "Could not remove"];
  await page.click(page.doc.querySelector('[data-del="72"]'));
  assert.deepEqual(page.toasts().at(-1), ["danger", "Could not remove"]);
});

test("the password form checks its fields before sending", async (t) => {
  const page = await accountPage(t);
  assert.equal(page.$("passwordCard").classList.contains("d-none"), false);
  assert.equal(page.$("passwordUnavailableMsg").textContent, "");
  const attempt = async (current, next, again) => {
    page.$("currentPassword").value = current;
    page.$("newPassword").value = next;
    page.$("confirmPassword").value = again;
    await page.submit("changePasswordForm");
    return [page.$("passwordMsg").textContent, page.$("passwordMsg").className];
  };
  assert.deepEqual(
    await attempt("", "longer than eight", "longer than eight"),
    ["Please fill in all fields.", "small mt-2 text-danger"],
  );
  assert.equal(
    (await attempt("old", "short", "short"))[0],
    "New password must be at least 8 characters.",
  );
  assert.equal(
    (await attempt("old", "longer than eight", "different"))[0],
    "Passwords do not match.",
  );
  assert.deepEqual(page.sent("POST", "/api/v1/me/password"), []);

  page.world.fail["POST /api/v1/me/password"] = [
    400,
    "Current password is wrong",
  ];
  assert.deepEqual(
    await attempt("old", "longer than eight", "longer than eight"),
    ["Current password is wrong", "small mt-2 text-danger"],
  );
  assert.deepEqual(page.toasts(), [["danger", "Current password is wrong"]]);
  assert.equal(page.$("newPassword").value, "longer than eight");
});

test("accounts signed in elsewhere have no password, second factor or mail cards", async (t) => {
  const page = await accountPage(t, {
    me: local_account("engineer", { auth_method: "oidc" }),
  });
  for (const id of ["passwordCard", "mfaCard", "mailCard"])
    assert.equal(page.$(id).classList.contains("d-none"), true, id);
  assert.match(
    page.$("passwordUnavailableMsg").textContent,
    /^Password changes are only available for local accounts/,
  );
  assert.deepEqual(page.sent("GET", "/api/v1/me/mfa"), []);
  assert.deepEqual(page.sent("GET", "/api/v1/me/notifications"), []);
});

test("the second-factor summary describes the account's state", async (t) => {
  const summary = async (mfa, fail) =>
    (await accountPage(t, { mfa, fail })).$("securitySummary").textContent;
  assert.equal(
    await summary(),
    "Two-factor authentication is not configured for password sign-in.",
  );
  assert.match(
    await summary({
      local_enabled: true,
      enabled: true,
      totp: true,
      credentials: [{}, {}],
      required: true,
    }),
    /^Two-factor authentication is enabled\. Authenticator app; 2 security keys\/passkeys.* Your administrator requires a second factor\.$/,
  );
  assert.match(
    await summary({
      local_enabled: true,
      enabled: true,
      totp: false,
      credentials: [],
    }),
    /^Two-factor authentication is enabled\. 0 security keys/,
  );
  assert.equal(
    await summary(undefined, {
      "GET /api/v1/me/mfa": [500, "Security unavailable"],
    }),
    "Security unavailable",
  );
  const provider = await accountPage(t, { mfa: { local_enabled: false } });
  assert.match(
    provider.$("securitySummary").textContent,
    /^Password sign-in is disabled\./,
  );
  assert.equal(provider.$("securityForm").classList.contains("d-none"), true);
});

test("managing the second factor confirms the password first", async (t) => {
  const page = await accountPage(t);
  await page.submit("securityForm");
  assert.deepEqual(
    [page.$("mfaMsg").textContent, page.$("mfaMsg").className],
    ["Enter your current password.", "small mt-2 text-danger"],
  );
  assert.deepEqual(page.sent("POST", "/api/v1/auth/mfa/manage/start"), []);

  page.world.fail["POST /api/v1/auth/mfa/manage/start"] = [
    403,
    "Wrong password",
  ];
  page.$("securityPassword").value = "guess";
  await page.submit("securityForm");
  assert.equal(page.$("mfaMsg").textContent, "Wrong password");
  assert.equal(page.$("securityPassword").value, "");
  assert.equal(page.$("manageMfaBtn").disabled, false);
  assert.equal(page.navigations(), 0);

  page.world.fail = {};
  page.$("securityPassword").value = "correct horse";
  await page.submit("securityForm");
  assert.deepEqual(page.sent("POST", "/api/v1/auth/mfa/manage/start").at(-1), {
    password: "correct horse",
  });
  assert.equal(page.$("securityPassword").value, "");
  assert.equal(page.navigations(), 1);
});

test("mail sent to the account is listed with its delivery state", async (t) => {
  const page = await accountPage(t, {
    mail: [
      {
        subject: "Wallet Kit <2.0.0>",
        recipient: "ada@example.org",
        status: "sent",
      },
      { subject: "Welcome", recipient: "ada@example.org", status: "failed" },
      { subject: "Reminder", recipient: "ada@example.org", status: "pending" },
    ],
  });
  assert.equal(page.$("mailCard").classList.contains("d-none"), false);
  assert.equal(
    page.$("mailSummary").textContent,
    "3 e-mail(s) to this account",
  );
  assert.deepEqual(
    [...page.$("mailList").querySelectorAll(".badge")].map((badge) => [
      badge.textContent.trim(),
      badge.className.replace("badge text-bg-", ""),
    ]),
    [
      ["sent", "success"],
      ["failed", "danger"],
      ["pending", "secondary"],
    ],
  );
  assert.match(
    page.$("mailList").textContent,
    /Wallet Kit <2\.0\.0> → ada@example\.org/,
  );

  const none = await accountPage(t);
  assert.match(
    none.$("mailSummary").textContent,
    /^Nothing has been emailed to this account/,
  );
  const failed = await accountPage(t, {
    fail: { "GET /api/v1/me/notifications": [500, "Mail history unavailable"] },
  });
  assert.equal(failed.$("mailSummary").textContent, "Mail history unavailable");
});

test("a page that cannot load its shortcuts says why", async (t) => {
  const page = await accountPage(t, {
    fail: { "GET /api/v1/me/shortcuts": [500, "Shortcuts unavailable"] },
  });
  assert.deepEqual(page.toasts(), [["danger", "Shortcuts unavailable"]]);
});

const HOSTILE = '<img src=x onerror="window.pwned=1">';
const AI_REQUESTS = [
  {
    id: "r-2",
    created_at: "2026-12-02T09:00:00Z",
    diagram: { uuid: "d-1", name: `Flow ${HOSTILE}` },
    diagram_type: "flowchart",
    prompt: `Draw ${HOSTILE} please`,
    earlier_messages: [{ role: "assistant", content: `was ${HOSTILE}` }],
    current_source: `flowchart LR\nA["${HOSTILE}"]`,
    answer: `flowchart LR\nB["${HOSTILE}"]`,
    outcome: "ok",
    model: "model-x",
    detail: null,
    tokens: null,
    duration_ms: 800,
  },
  {
    id: "r-1",
    created_at: "2026-12-01T09:00:00Z",
    diagram: null,
    diagram_type: "sequence",
    prompt: "Older",
    earlier_messages: [],
    current_source: null,
    answer: null,
    outcome: "failed",
    model: "model-x",
    detail: "The AI provider timed out while generating the diagram.",
    tokens: null,
    duration_ms: 300000,
  },
];

const aiRows = (page) =>
  [...page.doc.querySelectorAll("#aiHistoryList tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((td) => td.textContent),
  );

test("the AI history tab lists the account's own requests and opens one as text", async (t) => {
  const page = await accountPage(t, {
    hash: "#ai-history",
    aiRequests: AI_REQUESTS,
  });
  assert.deepEqual(page.record.tabs, ["ai-history"]);
  assert.deepEqual(
    page.asked().filter((call) => call.includes("ai-history")),
    ["GET /api/v1/me/ai-history?offset=0"],
  );
  assert.match(
    page.$("tabAiHistory").textContent,
    /Administrators can read these to review what was sent to the AI provider\. They are deleted after a period an administrator sets/,
  );
  assert.equal(page.$("aiHistoryStatus").textContent, "2 AI request(s).");
  assert.deepEqual(
    aiRows(page).map((row) => row.slice(2)),
    [
      ["Returned", "Draw <img src=x oner", "Open Delete"],
      ["Failed", "Older", "Open Delete"],
    ],
  );
  assert.equal(aiRows(page)[0][1], `Flow ${HOSTILE}`);
  assert.equal(page.$("aiHistoryMore").hidden, true);

  await page.click(page.doc.querySelector('[data-request-id="r-2"] button'));
  const detail = page.$("aiHistoryDetail");
  assert.equal(detail.hidden, false);
  assert.match(
    detail.textContent,
    /Administrators can read this request too\./,
  );
  assert.deepEqual(
    [...detail.querySelectorAll("pre")].map((pre) => pre.textContent),
    [
      `Draw ${HOSTILE} please`,
      `was ${HOSTILE}`,
      `flowchart LR\nA["${HOSTILE}"]`,
      `flowchart LR\nB["${HOSTILE}"]`,
    ],
  );
  assert.equal(page.doc.querySelector("#tabAiHistory img"), null);
  assert.equal(page.window.pwned, undefined);
  assert.equal(
    detail.querySelector("dd a").getAttribute("href"),
    "/diagram.html?id=d-1",
  );
  // The account's own page shows no account column.
  assert.equal(
    [...detail.querySelectorAll("dt")].some(
      (dt) => dt.textContent === "Account",
    ),
    false,
  );

  await page.click(page.doc.querySelector('[data-request-id="r-1"] button'));
  assert.match(detail.textContent, /Reason.*timed out/);
  assert.match(detail.textContent, /Duration300\.0 s/);
  await page.click(detail.querySelector(".card-header button"));
  assert.equal(detail.hidden, true);
});

test("the AI history loads when its tab is first shown, a page at a time", async (t) => {
  const page = await accountPage(t, { aiRequests: AI_REQUESTS, aiPage: 1 });
  const listed = () =>
    page.asked().filter((call) => call.includes("ai-history"));
  assert.deepEqual(listed(), []);
  const tab = page.$("tabBtnAiHistory");
  tab.dispatchEvent(new page.window.Event("shown.bs.tab", { bubbles: true }));
  tab.dispatchEvent(new page.window.Event("shown.bs.tab", { bubbles: true }));
  await page.wait();
  assert.deepEqual(listed(), ["GET /api/v1/me/ai-history?offset=0"]);
  assert.equal(page.window.location.hash, "#ai-history");
  assert.equal(page.$("aiHistoryMore").hidden, false);
  await page.click("aiHistoryMore");
  assert.deepEqual(listed().at(-1), "GET /api/v1/me/ai-history?offset=1");
  assert.deepEqual(
    aiRows(page).map((row) => row[3]),
    ["Draw <img src=x oner", "Older"],
  );
  assert.equal(page.$("aiHistoryMore").hidden, true);
});

test("deleting an AI request asks first, then lists what is left", async (t) => {
  const declined = await accountPage(t, {
    hash: "#ai-history",
    aiRequests: AI_REQUESTS,
    confirm: false,
  });
  await declined.click(
    declined.doc.querySelector('[data-request-id="r-2"] .btn-outline-danger'),
  );
  assert.deepEqual(declined.record.confirms, [
    "Delete this AI request? It cannot be restored.",
  ]);
  assert.deepEqual(declined.sent("DELETE", "/api/v1/me/ai-history/r-2"), []);

  const page = await accountPage(t, {
    hash: "#ai-history",
    aiRequests: AI_REQUESTS,
  });
  // The open record closes when it is deleted.
  await page.click(page.doc.querySelector('[data-request-id="r-2"] button'));
  await page.click(
    page.doc.querySelector('[data-request-id="r-2"] .btn-outline-danger'),
  );
  assert.deepEqual(page.sent("DELETE", "/api/v1/me/ai-history/r-2"), [
    undefined,
  ]);
  assert.deepEqual(page.toasts(), [["success", "AI request deleted."]]);
  assert.equal(page.$("aiHistoryDetail").hidden, true);
  assert.deepEqual(
    aiRows(page).map((row) => row[3]),
    ["Older"],
  );
  // Another record stays open while one is deleted.
  await page.click(page.doc.querySelector('[data-request-id="r-1"] button'));
  page.world.fail["DELETE /api/v1/me/ai-history/r-1"] = [
    404,
    "AI request not found",
  ];
  await page.click(
    page.doc.querySelector('[data-request-id="r-1"] .btn-outline-danger'),
  );
  assert.deepEqual(page.toasts().at(-1), ["danger", "AI request not found"]);
  assert.equal(page.$("aiHistoryDetail").hidden, false);

  page.world.fail = {};
  await page.click(
    page.doc.querySelector('[data-request-id="r-1"] .btn-outline-danger'),
  );
  assert.equal(
    page.$("aiHistoryStatus").textContent,
    "You have no AI requests on record.",
  );
  assert.equal(page.$("aiHistoryList").children.length, 0);
});

test("an AI history that cannot load or open says why", async (t) => {
  const page = await accountPage(t, {
    hash: "#ai-history",
    fail: { "GET /api/v1/me/ai-history": [500, "History unavailable"] },
  });
  assert.equal(page.$("aiHistoryStatus").textContent, "History unavailable");
  const opened = await accountPage(t, {
    hash: "#ai-history",
    aiRequests: AI_REQUESTS,
    fail: { "GET /api/v1/me/ai-history/r-1": [404, "AI request not found"] },
  });
  await opened.click(
    opened.doc.querySelector('[data-request-id="r-1"] button'),
  );
  assert.deepEqual(opened.toasts(), [["danger", "AI request not found"]]);
  assert.equal(opened.$("aiHistoryDetail").hidden, true);
});
