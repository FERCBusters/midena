(() => {
  const state = {
    me: null,
    csrfToken: null,
    userPreferences: {
      node_colors: {},
      default_start_page: "/index.html",
    },
    userPreferencesLoaded: false,
    userPreferencesPromise: null,
    authInitPromise: null,
    features: {},
    featuresPromise: null,
  };

  // Feature switches. No MIDENA page belongs to a feature; controls that do
  // carry data-feature="<key>" and are hidden while it is off.
  const FEATURE_PAGES = {};

  function featureOn(name) {
    // Unimplemented key / unknown state counts as enabled so core paths
    // never break on a missing switch; known keys honour the server value.
    return state.features?.[name] !== false;
  }

  function applyFeatureVisibility() {
    for (const [feature, pages] of Object.entries(FEATURE_PAGES)) {
      const on = featureOn(feature);
      for (const href of pages) {
        // The navbar adds the selected framework to its links' addresses.
        document
          .querySelectorAll(
            `a[href="${href}"], a[href^="${href}?"], a[href^="${href}#"]`,
          )
          .forEach((el) => {
            el.style.display = on
              ? el.dataset.featureBaseDisplay || ""
              : "none";
          });
      }
    }
    // Any element marked data-feature="<key>" belongs to the named feature.
    document.querySelectorAll("[data-feature]").forEach((el) => {
      if (!featureOn(el.dataset.feature)) el.hidden = true;
    });
  }

  // The shared navbar renders on its own schedule, and again when it is
  // redrawn, so its links are hidden whenever it changes, not only once.
  function watchNavbarForFeatures() {
    const navbar = document.getElementById("navbar");
    if (!navbar || typeof MutationObserver === "undefined") return;
    new MutationObserver(() => applyFeatureVisibility()).observe(navbar, {
      childList: true,
      subtree: true,
    });
  }

  // Run a write from a button: the button is disabled and says what is
  // happening until the write ends, so a slow save shows progress and cannot
  // be sent twice.
  async function runBusy(button, busyLabel, task) {
    if (!button) return task();
    if (button.disabled) return undefined;
    const label = [...button.childNodes];
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    const spinner = document.createElement("span");
    spinner.className = "spinner-border spinner-border-sm me-1";
    spinner.setAttribute("aria-hidden", "true");
    button.replaceChildren(spinner, document.createTextNode(busyLabel));
    try {
      return await task();
    } finally {
      button.replaceChildren(...label);
      button.removeAttribute("aria-busy");
      button.disabled = false;
    }
  }

  // The Features administration tab applies a saved change to this page.
  function setFeatures(enabled) {
    state.features =
      enabled && typeof enabled === "object" ? { ...enabled } : {};
    applyFeatureVisibility();
  }

  function gateFeature(feature) {
    if (!featureOn(feature)) {
      window.location.replace("/index.html");
      return false;
    }
    return true;
  }

  function getCookie(name) {
    const encoded = `${name}=`;
    const parts = document.cookie ? document.cookie.split(";") : [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(encoded)) {
        return decodeURIComponent(trimmed.slice(encoded.length));
      }
    }
    return null;
  }

  // The CSRF token the API issued this browser. Where cookies are Secure and
  // host-only the API sets it as __Host-midena_csrf, a name a browser accepts
  // only from this host, so a site on a sibling subdomain cannot set it; that
  // cookie is read first. The bare name serves an installation reached over
  // plain HTTP or one with a cookie domain.
  function csrfCookie() {
    return getCookie("__Host-midena_csrf") || getCookie("midena_csrf");
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  // One CSV cell: quoted with inner quotes doubled, and a leading = + - @
  // or tab neutralised with an apostrophe so a spreadsheet reads text rather
  // than a formula (the rule of the API's _excel_safe_cell).
  function csvCell(value) {
    let s = String(value ?? "");
    if (/^[=+\-@\t]/.test(s)) s = `'${s}`;
    return `"${s.replace(/"/g, '""')}"`;
  }

  async function parseError(response) {
    let message = `HTTP ${response.status}`;
    try {
      const data = await response.clone().json();
      if (typeof data?.detail === "string") {
        message = data.detail;
      } else if (Array.isArray(data?.detail)) {
        message = data.detail
          .map((d) => d?.msg || JSON.stringify(d))
          .join("; ");
      } else if (data?.message) {
        message = String(data.message);
      }
    } catch (_) {
      try {
        const text = await response.clone().text();
        if (text) message = text;
      } catch (__) {
        // ignore
      }
    }

    const err = new Error(message);
    err.status = response.status;
    throw err;
  }

  async function apiRequest(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const headers = {
      ...(options.headers || {}),
    };

    if (!headers.Accept) {
      headers.Accept = "application/json";
    }

    const hasBody = options.body !== undefined && options.body !== null;
    if (
      hasBody &&
      !(options.body instanceof FormData) &&
      !headers["Content-Type"]
    ) {
      headers["Content-Type"] = "application/json";
    }

    // Prefer the current cookie token over any cached value. This prevents
    // intermittent CSRF failures when the cookie value changes (e.g. multiple
    // tabs, re-login flows, etc.).
    const cookieCsrf = csrfCookie();
    const csrfToken = cookieCsrf || state.csrfToken;
    if (csrfToken) state.csrfToken = csrfToken;
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && csrfToken) {
      headers["X-CSRF-Token"] = csrfToken;
    }

    const response = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      // A request that must outlive the page (releasing a lock on pagehide).
      ...(options.keepalive ? { keepalive: true } : {}),
      body:
        hasBody && headers["Content-Type"] === "application/json"
          ? JSON.stringify(options.body)
          : options.body,
    });

    if (
      !response.ok &&
      !options.allowErrorStatuses?.includes(response.status)
    ) {
      await parseError(response);
    }

    const responseType = options.responseType || "json";
    if (responseType === "raw") return response;
    if (responseType === "blob") return response.blob();
    if (responseType === "text") return response.text();

    const text = await response.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch (_) {
      return text;
    }
  }

  function ensureToastContainer() {
    let container = document.getElementById("toastContainer");
    if (container) return container;

    container = document.createElement("div");
    container.id = "toastContainer";
    container.className = "toast-container position-fixed bottom-0 end-0 p-3";
    container.style.zIndex = "1080";
    document.body.appendChild(container);
    return container;
  }

  function toast(message, level = "info", opts = {}) {
    const txt = String(message ?? "").trim();
    if (!txt) return;

    const kind = (() => {
      const raw = String(level || "info").toLowerCase();
      if (raw === "success") return "success";
      if (raw === "warn" || raw === "warning") return "warning";
      if (raw === "error" || raw === "danger") return "danger";
      if (raw === "info") return "info";
      return "secondary";
    })();

    const container = ensureToastContainer();

    const toastEl = document.createElement("div");
    toastEl.className = `toast align-items-center text-bg-${kind} border-0`;
    toastEl.setAttribute("role", "alert");
    toastEl.setAttribute("aria-live", "assertive");
    toastEl.setAttribute("aria-atomic", "true");

    const delay = Number.isFinite(opts?.delay)
      ? opts.delay
      : kind === "danger"
        ? 5200
        : kind === "warning"
          ? 4200
          : 2800;

    toastEl.innerHTML = `
      <div class="d-flex">
        <div class="toast-body">${escapeHtml(txt)}</div>
        <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Close"></button>
      </div>
    `;

    // An action the toast offers (Undo, say): one button, which runs it and
    // closes the toast.
    if (opts?.action?.label && typeof opts.action.onClick === "function") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "btn btn-sm btn-light me-2 my-auto";
      button.dataset.toastAction = "";
      button.textContent = String(opts.action.label);
      button.addEventListener("click", () => {
        toastEl.remove();
        opts.action.onClick();
      });
      toastEl.querySelector(".btn-close").before(button);
    }

    container.appendChild(toastEl);

    try {
      const inst = bootstrap.Toast.getOrCreateInstance(toastEl, {
        delay,
        autohide: true,
      });
      toastEl.addEventListener("hidden.bs.toast", () => toastEl.remove(), {
        once: true,
      });
      inst.show();
    } catch (err) {
      // Fallback if bootstrap isn't available for some reason.
      toastEl.classList.add("show");
      toastEl.style.display = "block";
      window.setTimeout(() => toastEl.remove(), delay);
      console.warn("Bootstrap toast unavailable:", err);
    }
  }

  function updateWhoAmI() {
    const el = document.getElementById("whoami");
    if (!el) return;
    if (!state.me) {
      el.textContent = "";
      return;
    }
    const role = state.me.effective_role || state.me.role || "normal";
    el.textContent = `${state.me.username} (${role})`;
  }

  function applyNavPermissions() {
    const adminOnly = role() === "admin";

    document.querySelectorAll('a[href="/admin.html"]').forEach((el) => {
      el.style.display = adminOnly ? "" : "none";
    });
  }

  function wsBaseUrl() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${window.location.host}`;
  }

  function stopNotifications() {
    if (state.ws) {
      try {
        state.ws.close();
      } catch (_) {}
    }
    state.ws = null;
  }

  function startNotifications() {
    if (!state.me) return;
    if (
      state.ws &&
      (state.ws.readyState === WebSocket.OPEN ||
        state.ws.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }

    const url = `${wsBaseUrl()}/api/ws/notifications`;
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (_) {
      return;
    }
    state.ws = ws;

    ws.addEventListener("message", (ev) => {
      let msg = null;
      try {
        msg = JSON.parse(ev.data);
      } catch (_) {
        return;
      }
      if (!msg) return;

      window.dispatchEvent(
        new CustomEvent("midena-notification", { detail: msg }),
      );
    });

    ws.addEventListener("close", () => {
      state.ws = null;
      // Best-effort reconnect while logged in.
      if (state.me) {
        setTimeout(() => startNotifications(), 2000);
      }
    });

    ws.addEventListener("error", () => {
      // socket errors are surfaced via close; no-op here
    });
  }

  function role() {
    return (
      state.me?.effective_role ||
      state.me?.role ||
      "normal"
    ).toLowerCase();
  }

  // Default palette keyed by '<framework_machine_name>:<node_key>'
  // (Only UWRA is pre-seeded here; other frameworks fall back to a deterministic hash colour.)
  const DEFAULT_NODE_COLORS = {
    // Channel Tier umbrella + major capability groups
    "uwra:channel_tier": "#5b8def",
    "uwra:admin_ui": "#4f83ff",
    "uwra:transactional_ui": "#6366f1",
    "uwra:sdk_and_api": "#22c55e",
    "uwra:agents": "#06b6d4",
    "uwra:wallet_services": "#f59e0b",
    "uwra:secure_storage": "#8b5cf6",
    "uwra:network_services": "#14b8a6",
    "uwra:p2p_services": "#ef4444",

    // Platform/Infrastructure tier groups
    "uwra:security_services": "#7c3aed",
    "uwra:devops_services": "#0ea5a4",
    "uwra:external_integration_services": "#f59e0b",
    "uwra:platform_infrastructure_services": "#64748b",

    // Root fallback
    "uwra:technology_capabilities": "#475569",
  };

  // Start page choices shown in Preferences.
  // `permission` is used client-side only to filter options by role.
  const ALLOWED_START_PAGES = [
    { value: "/index.html", label: "Diagrams", permission: "public" },
    { value: "/folders.html", label: "Folders", permission: "public" },
    { value: "/templates.html", label: "Templates", permission: "public" },
    { value: "/tags.html", label: "Tags", permission: "public" },
    { value: "/account.html", label: "Account", permission: "public" },
    { value: "/admin.html", label: "Admin", permission: "admin" },
  ];

  const DEFAULT_START_PAGE = "/index.html";

  function normalizeHexColor(value) {
    const raw = String(value || "").trim();
    if (!raw) return null;
    const v = raw.startsWith("#") ? raw : `#${raw}`;
    return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : null;
  }

  function normalizeStartPage(value) {
    const raw = String(value || "").trim();
    if (!raw) return DEFAULT_START_PAGE;
    const v = raw.startsWith("/") ? raw : `/${raw}`;
    const allowed = (ALLOWED_START_PAGES || []).some((p) => p?.value === v);
    return allowed ? v : DEFAULT_START_PAGE;
  }

  function normalizeNodeColorMap(raw) {
    if (!raw || typeof raw !== "object") return {};
    const out = {};
    Object.entries(raw).forEach(([key, color]) => {
      const k = String(key || "").trim();
      const c = normalizeHexColor(color);
      if (!k || !c) return;
      out[k] = c;
    });
    return out;
  }

  function normalizeUserPreferences(raw) {
    // Backwards-compatible: capability_colors from older UI is mapped to uwra:<key>
    const legacy =
      raw?.capability_colors && typeof raw.capability_colors === "object"
        ? Object.fromEntries(
            Object.entries(raw.capability_colors).map(([k, v]) => [
              `uwra:${k}`,
              v,
            ]),
          )
        : {};

    const theme = String(raw?.theme || "").trim() || "ink";

    return {
      theme,
      node_colors: {
        ...normalizeNodeColorMap(legacy),
        ...normalizeNodeColorMap(raw?.node_colors),
      },
      default_start_page: normalizeStartPage(raw?.default_start_page),
      sticky_enabled:
        typeof raw?.sticky_enabled === "boolean" ? raw.sticky_enabled : false,
      auto_apply_enabled:
        typeof raw?.auto_apply_enabled === "boolean"
          ? raw.auto_apply_enabled
          : true,
      // The source shows beside the preview unless the account chose
      // otherwise.
      diagram_source_collapsed_by_default:
        raw?.diagram_source_collapsed_by_default === true,
      diagram_sidebar_collapsed_by_default:
        raw?.diagram_sidebar_collapsed_by_default !== false,
    };
  }

  function applyStickyPreference(stickyEnabled) {
    const enabled = stickyEnabled !== false;
    document.body.classList.toggle("keen-sticky-disabled", !enabled);
  }

  function applyUiBehaviourPreferences(prefs) {
    applyStickyPreference(prefs?.sticky_enabled);

    // Broadcast (page-local) events so long-lived pages can react.
    document.dispatchEvent(
      new CustomEvent("mosp:auto-apply-changed", {
        detail: { enabled: prefs?.auto_apply_enabled !== false },
      }),
    );
    document.dispatchEvent(
      new CustomEvent("mosp:sticky-changed", {
        detail: { enabled: prefs?.sticky_enabled !== false },
      }),
    );
  }

  async function loadUserPreferences(options = {}) {
    const force = options.force === true;

    if (!state.me) {
      state.userPreferences = normalizeUserPreferences(null);
      applyUiBehaviourPreferences(state.userPreferences);
      state.userPreferencesLoaded = false;
      state.userPreferencesPromise = null;
      return state.userPreferences;
    }

    if (!force && state.userPreferencesLoaded) {
      return state.userPreferences;
    }

    if (!force && state.userPreferencesPromise) {
      return state.userPreferencesPromise;
    }

    state.userPreferencesPromise = (async () => {
      try {
        const pref = await apiRequest("/api/v1/me/preferences", {
          allowErrorStatuses: [404],
        });
        state.userPreferences = normalizeUserPreferences(pref || null);
        applyUiThemePreference(state.userPreferences.theme);
      } catch (_) {
        state.userPreferences = normalizeUserPreferences(null);
      } finally {
        applyUiBehaviourPreferences(state.userPreferences);
        state.userPreferencesLoaded = true;
      }
      return state.userPreferences;
    })();

    try {
      return await state.userPreferencesPromise;
    } finally {
      state.userPreferencesPromise = null;
    }
  }

  async function saveUserPreferences(update) {
    if (!state.me) throw new Error("Not authenticated");

    const payload = {};
    if (update && Object.prototype.hasOwnProperty.call(update, "node_colors")) {
      payload.node_colors = normalizeNodeColorMap(update.node_colors);
    }
    if (
      update &&
      Object.prototype.hasOwnProperty.call(update, "default_start_page")
    ) {
      payload.default_start_page = normalizeStartPage(
        update.default_start_page,
      );
    }
    if (
      update &&
      Object.prototype.hasOwnProperty.call(update, "sticky_enabled")
    ) {
      payload.sticky_enabled = Boolean(update.sticky_enabled);
    }
    if (
      update &&
      Object.prototype.hasOwnProperty.call(update, "auto_apply_enabled")
    ) {
      payload.auto_apply_enabled = Boolean(update.auto_apply_enabled);
    }
    for (const field of [
      "diagram_source_collapsed_by_default",
      "diagram_sidebar_collapsed_by_default",
    ]) {
      if (update && Object.prototype.hasOwnProperty.call(update, field)) {
        payload[field] = Boolean(update[field]);
      }
    }
    if (update && Object.prototype.hasOwnProperty.call(update, "theme")) {
      payload.theme = String(update.theme || "").trim() || null;
    }

    const saved = await apiRequest("/api/v1/me/preferences", {
      method: "PUT",
      body: payload,
    });

    state.userPreferences = normalizeUserPreferences(saved || payload || null);
    state.userPreferencesLoaded = true;
    applyUiBehaviourPreferences(state.userPreferences);
    return state.userPreferences;
  }

  function getUserPreferences() {
    return {
      theme: String(state.userPreferences?.theme || "").trim() || "ink",
      node_colors: { ...(state.userPreferences?.node_colors || {}) },
      default_start_page: normalizeStartPage(
        state.userPreferences?.default_start_page,
      ),
      sticky_enabled: state.userPreferences?.sticky_enabled !== false,
      auto_apply_enabled: state.userPreferences?.auto_apply_enabled !== false,
      diagram_source_collapsed_by_default:
        state.userPreferences?.diagram_source_collapsed_by_default === true,
      diagram_sidebar_collapsed_by_default:
        state.userPreferences?.diagram_sidebar_collapsed_by_default !== false,
    };
  }

  function applyUiThemePreference(theme) {
    // The shared design system owns palette semantics; when the module shell
    // has loaded it applies and persists, otherwise a direct attribute keeps
    // the visible theme in step.
    const id = String(theme || "").trim() || "ink";
    if (window.mospUi && typeof window.mospUi.applyTheme === "function") {
      window.mospUi.applyTheme(id);
      return;
    }
    document.documentElement.dataset.theme = id;
    try {
      localStorage.setItem("keen_theme", id);
    } catch {
      // best effort only
    }
  }

  function _hashString(value) {
    const str = String(value || "");
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function _hslToHex(h, s, l) {
    const sat = s / 100;
    const lit = l / 100;
    const c = (1 - Math.abs(2 * lit - 1)) * sat;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = lit - c / 2;

    let r = 0;
    let g = 0;
    let b = 0;
    if (h >= 0 && h < 60) {
      r = c;
      g = x;
    } else if (h >= 60 && h < 120) {
      r = x;
      g = c;
    } else if (h >= 120 && h < 180) {
      g = c;
      b = x;
    } else if (h >= 180 && h < 240) {
      g = x;
      b = c;
    } else if (h >= 240 && h < 300) {
      r = x;
      b = c;
    } else {
      r = c;
      b = x;
    }

    const toHex = (v) => {
      const n = Math.round((v + m) * 255);
      return n.toString(16).padStart(2, "0");
    };

    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function _defaultColorForKey(fullKey) {
    if (DEFAULT_NODE_COLORS[fullKey]) return DEFAULT_NODE_COLORS[fullKey];
    const h = _hashString(fullKey) % 360;
    return _hslToHex(h, 62, 52);
  }

  function getNodeColorOverrides() {
    return { ...(state.userPreferences?.node_colors || {}) };
  }

  function nodeColor(fullKey) {
    const overrides = getNodeColorOverrides();
    if (overrides[fullKey]) return overrides[fullKey];
    return _defaultColorForKey(fullKey);
  }

  function getDefaultStartPage() {
    return normalizeStartPage(state.userPreferences?.default_start_page);
  }

  function maybeRedirectToPreferredStart() {
    if (!state.me) return false;
    if (location.pathname !== "/") return false;
    const preferred = getDefaultStartPage();
    if (preferred && preferred !== "/index.html") {
      window.location.replace(preferred);
      return true;
    }
    return false;
  }

  async function initAuth(opts = {}) {
    const redirectOnFail = opts.redirectOnFail !== false;
    const force = opts.force === true;

    if (!force && state.authInitPromise) {
      return state.authInitPromise;
    }

    state.authInitPromise = (async () => {
      try {
        const me = await apiRequest("/api/v1/me", {
          allowErrorStatuses: [401],
        });
        if (!me || me.detail) {
          state.me = null;
          state.csrfToken = null;
          state.userPreferences = normalizeUserPreferences(null);
          state.userPreferencesLoaded = false;
          state.userPreferencesPromise = null;
          if (redirectOnFail) {
            window.location.href = "/login.html";
          }
          return null;
        }

        state.me = me;
        state.csrfToken = me.csrf_token || csrfCookie();

        // Load installation feature switches once; optional pages gate
        // themselves on them.
        if (!state.featuresPromise) {
          state.featuresPromise = apiRequest("/api/v1/system/features", {
            allowErrorStatuses: [404, 401, 403],
          })
            .then((f) => {
              state.features = f && typeof f === "object" ? f : {};
            })
            .catch(() => {
              // Fail open for authentication/feature unavailability only if
              // the endpoint is entirely absent; treat anything else as on.
              state.features = {};
            });
        }
        await state.featuresPromise;

        await loadUserPreferences();
        updateWhoAmI();
        applyNavPermissions();
        applyFeatureVisibility();
        watchNavbarForFeatures();
        startNotifications();
        // Opening a diagram puts it first among those recently opened.
        if (/\/diagram\.html$/.test(window.location.pathname || ""))
          rememberDiagram(
            new URLSearchParams(window.location.search || "").get("id"),
          );

        const redirected = maybeRedirectToPreferredStart();
        if (redirected) {
          return null;
        }

        return me;
      } catch (err) {
        state.me = null;
        state.csrfToken = null;
        state.userPreferences = normalizeUserPreferences(null);
        state.userPreferencesLoaded = false;
        state.userPreferencesPromise = null;
        if (redirectOnFail) {
          window.location.href = "/login.html";
        }
        return null;
      } finally {
        state.authInitPromise = null;
      }
    })();

    return state.authInitPromise;
  }

  async function logout() {
    // Signing out is a POST carrying the session's CSRF token, so a
    // cross-site link cannot sign anyone out. A provider's session answers
    // with the provider's end-session page, which the browser then visits.
    const me =
      state.me ||
      (await apiRequest("/api/v1/me", { allowErrorStatuses: [401] }).catch(
        () => null,
      ));
    const logoutUrl = String(me?.logout_url || "/api/v1/auth/logout");
    const redirect = String(me?.logout_redirect || "/login.html");
    let result = null;
    try {
      result = await apiRequest(logoutUrl, { method: "POST", body: {} });
    } catch (err) {
      // The session is still valid on the server: keep it, and say so.
      console.warn("Sign-out failed", err);
      toast("Sign-out could not be completed; try again.", "error");
      return;
    }
    stopNotifications();
    forgetRecentDiagrams();
    state.me = null;
    state.csrfToken = null;
    state.userPreferences = normalizeUserPreferences(null);
    state.userPreferencesLoaded = false;
    state.userPreferencesPromise = null;
    window.location.href = String(result?.logout_url || redirect);
  }

  async function ensureInitialized() {
    if (!state.me) {
      await initAuth({ redirectOnFail: true });
    }
    return state.me;
  }

  function isAdmin() {
    return role() === "admin";
  }

  function _changelogValueHtml(value) {
    if (value === null || value === undefined || value === "")
      return '<span class="text-muted">—</span>';
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (typeof value === "number") return escapeHtml(value);
    if (Array.isArray(value) || typeof value === "object") {
      const text = JSON.stringify(value, null, 2);
      return `<pre class="small bg-body-tertiary border rounded p-2 mb-0 changelog-json">${escapeHtml(text)}</pre>`;
    }
    return escapeHtml(value);
  }

  function entityChangelogHtml(
    items = [],
    { empty = "No changelog entries yet." } = {},
  ) {
    if (!Array.isArray(items) || !items.length) {
      return `<div class="small text-muted">${escapeHtml(empty)}</div>`;
    }
    return items
      .map((item) => {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        const changeTable = changes.length
          ? `<div class="table-responsive mt-2"><table class="table table-sm align-middle mb-0 changelog-diff-table"><thead><tr><th style="width:180px;">Field</th><th>Before</th><th>After</th></tr></thead><tbody>${changes.map((c) => `<tr><td class="fw-semibold">${escapeHtml(c?.label || c?.field || "")}</td><td>${_changelogValueHtml(c?.before)}</td><td>${_changelogValueHtml(c?.after)}</td></tr>`).join("")}</tbody></table></div>`
          : "";
        const actor = item.changed_by_username || "system";
        const when = formatTimestamp(item.changed_at);
        const title =
          item.entity_title ||
          item.entity_ref ||
          `${item.entity_type || "entity"} #${item.entity_id || ""}`;
        return `
        <div class="card mb-2">
          <div class="card-body p-3">
            <div class="d-flex justify-content-between gap-3 flex-wrap">
              <div>
                <div class="fw-semibold">${escapeHtml(item.summary || item.action || "Change")}</div>
                <div class="small text-muted">${escapeHtml(title)} · ${escapeHtml(item.entity_type || "")} · ${escapeHtml(actor)}</div>
              </div>
              <div class="small text-muted text-end">${escapeHtml(when)}</div>
            </div>
            ${changeTable}
          </div>
        </div>
      `;
      })
      .join("");
  }

  async function loadEntityChangelog(
    container,
    url,
    {
      empty = "No changelog entries yet.",
      loading = "Loading changelog…",
    } = {},
  ) {
    if (!container) return null;
    container.innerHTML = `<div class="small text-muted">${escapeHtml(loading)}</div>`;
    const data = await apiRequest(url);
    const items = Array.isArray(data?.items) ? data.items : [];
    container.innerHTML = entityChangelogHtml(items, { empty });
    return data;
  }

  // The address to link to, or "" when it is not safe to link: http(s)
  // addresses and same-site paths pass, script and data addresses do not.
  // The design system's check is used when the shell has loaded it.
  // A checked address is also safe to place in an attribute as it is: the
  // characters that could end one are percent-encoded, which changes no
  // address a server would have understood.
  function attributeSafe(href) {
    return String(href).replace(
      /["'<>`]/g,
      (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  }

  function safeHref(url) {
    const fn =
      window.mospUi && typeof window.mospUi.safeExternalHref === "function"
        ? window.mospUi.safeExternalHref
        : null;
    // This page's own rule always applies. The design system's check, once
    // loaded, can only refuse more: a change in it never widens what a
    // page links to.
    const local = locallySafeHref(url);
    if (!local) return "";
    return attributeSafe(fn ? fn(url) || "" : local);
  }

  function locallySafeHref(url) {
    const raw = String(url ?? "").trim();
    if (!raw) return "";
    if (/^(?:javascript|data|vbscript):/i.test(raw)) return "";
    if (raw.startsWith("//")) return "";
    if (/[\\\u0000-\u001f\u007f]/.test(raw)) return "";
    if (raw.startsWith("/")) return raw;
    try {
      const u = new URL(raw);
      const p = String(u.protocol || "").toLowerCase();
      if (p === "http:" || p === "https:") return u.href;
    } catch (_) {
      // ignore
    }
    return "";
  }

  // Save text the page already holds (diagram source) as a file.
  function downloadText(filename, content, type = "text/plain") {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  window.escapeHtml = escapeHtml;
  window.parseError = parseError;
  window.apiRequest = apiRequest;

  // The API sends timestamps in UTC without an offset ("2026-03-04T10:00:00").
  // A browser reads such text as local time, which shows every time wrong by
  // the reader's UTC offset; these read it as the UTC instant it is.
  function parseTimestamp(value) {
    if (!value) return null;
    let text = String(value).trim();
    if (
      /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(text) &&
      !/(Z|[+-]\d{2}:?\d{2})$/i.test(text)
    ) {
      text = `${text.replace(" ", "T")}Z`;
    }
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  // A timestamp in the reader's own time zone and format.
  function formatTimestamp(value, empty = "—") {
    if (!value) return empty;
    const parsed = parseTimestamp(value);
    return parsed ? parsed.toLocaleString() : String(value);
  }

  // A long value, such as an advisory title that is one unbroken commit
  // address, shows its first part beside a control that reveals the rest.
  // The value wraps at any character (.long-text in styles.css), so the
  // whole of it stays inside its column once expanded. Built from text
  // nodes: nothing in the value is read as markup.
  const LONG_TEXT_LIMIT = 140;

  function expandableText(value, limit = LONG_TEXT_LIMIT) {
    const chars = Array.from(String(value ?? ""));
    const wrap = document.createElement("span");
    wrap.className = "long-text";
    if (chars.length <= limit) {
      wrap.textContent = chars.join("");
      return wrap;
    }
    wrap.setAttribute("data-long-text", "");
    const short = document.createElement("span");
    short.setAttribute("data-long-text-short", "");
    short.textContent = `${chars.slice(0, limit).join("").trimEnd()}…`;
    const full = document.createElement("span");
    full.setAttribute("data-long-text-full", "");
    full.setAttribute("hidden", "");
    full.textContent = chars.join("");
    const toggle = document.createElement("button");
    toggle.setAttribute("type", "button");
    toggle.className =
      "btn btn-link btn-sm p-0 align-baseline long-text-toggle";
    toggle.setAttribute("data-long-text-toggle", "");
    toggle.setAttribute("aria-expanded", "false");
    toggle.textContent = "Expand";
    wrap.append(short, full, " ", toggle);
    return wrap;
  }

  // One listener serves every expandable value, including those in markup a
  // page inserts later.
  document.addEventListener("click", (event) => {
    const toggle = event.target.closest?.("[data-long-text-toggle]");
    if (!toggle) return;
    const wrap = toggle.closest("[data-long-text]");
    const expanded = toggle.getAttribute("aria-expanded") !== "true";
    wrap.querySelector("[data-long-text-short]").hidden = expanded;
    wrap.querySelector("[data-long-text-full]").hidden = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
    toggle.textContent = expanded ? "Collapse" : "Expand";
  });

  // Signing out changes the session, so the navbar's button signs out with
  // a POST carrying the CSRF token (logout above). Heard while capturing at
  // the document, ahead of the design system's own handler on the button,
  // which would leave by visiting a provider's sign-out address.
  document.addEventListener(
    "click",
    (event) => {
      if (!event.target.closest?.("#navLogout")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      window.mospUi?.clearCachedMe?.();
      logout();
    },
    { capture: true },
  );

  // Folders as choices, each after the folders above it: [{id, name, path,
  // depth}] in tree order, siblings by their order and then name. Folders are
  // named by UUID. A folder whose parent is unknown is listed at the top
  // level, and parents that loop list each folder once.
  function folderChoices(folders) {
    const list = Array.isArray(folders) ? folders : [];
    const ids = new Set(list.map((folder) => String(folder.id)));
    const children = new Map();
    for (const folder of list) {
      const parent =
        folder.parent_id && ids.has(String(folder.parent_id))
          ? String(folder.parent_id)
          : null;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(folder);
    }
    for (const siblings of children.values())
      siblings.sort(
        (a, b) =>
          Number(a.sort_order || 0) - Number(b.sort_order || 0) ||
          String(a.name).localeCompare(String(b.name), undefined, {
            numeric: true,
          }),
      );
    const out = [];
    const seen = new Set();
    const visit = (folder, depth, above) => {
      const id = String(folder.id);
      if (seen.has(id)) return;
      seen.add(id);
      const path = [...above, String(folder.name)];
      out.push({
        id,
        name: String(folder.name),
        path: path.join(" / "),
        depth,
      });
      for (const child of children.get(id) || []) visit(child, depth + 1, path);
    };
    for (const folder of children.get(null) || []) visit(folder, 0, []);
    // Folders only reachable through a loop are still offered once.
    for (const folder of list) visit(folder, 0, []);
    return out;
  }

  // Fill a <select> with `empty` (the no-folder choice) and every folder,
  // indented under the folders above it, as text. Folders in `exclude` are
  // left out; `value` is chosen when given, else the current choice is kept.
  function fillFolderSelect(
    select,
    folders,
    { empty = "No folder", exclude = new Set(), value } = {},
  ) {
    const chosen = value === undefined ? select.value : value || "";
    const options = folderChoices(folders)
      .filter((folder) => !exclude.has(folder.id))
      .map((folder) => {
        const indent =
          folder.depth > 0 ? `${"\u00a0\u00a0".repeat(folder.depth)}↳ ` : "";
        const option = new Option(`${indent}${folder.name}`, folder.id);
        option.title = folder.path;
        return option;
      });
    select.replaceChildren(new Option(empty, ""), ...options);
    select.value = chosen;
    if (select.value !== chosen) select.value = "";
  }

  // What each stored visibility is called wherever MIDENA shows it.
  const VISIBILITY_LABELS = Object.freeze({
    private: "Only me and people I share with",
    internal: "Shared internally",
    public: "Public link and embed",
  });

  function visibilityLabel(visibility) {
    return VISIBILITY_LABELS[visibility] || VISIBILITY_LABELS.private;
  }

  // The diagrams this account opened lately in this browser, newest first:
  // each one's UUID and name, nothing else. The diagram list checks every
  // entry against the API before it shows it, and signing out forgets them.
  const RECENT_PREFIX = "midena.recent.";
  const RECENT_LIMIT = 8;
  const RECENT_ID =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  function recentKey() {
    return state.me?.id ? `${RECENT_PREFIX}${state.me.id}` : null;
  }

  function recentDiagrams() {
    const key = recentKey();
    if (!key) return [];
    let stored = [];
    try {
      stored = JSON.parse(window.localStorage.getItem(key) || "[]");
    } catch (_) {
      return [];
    }
    const seen = new Set();
    return (Array.isArray(stored) ? stored : [])
      .filter((entry) => RECENT_ID.test(String(entry?.id || "")))
      .map((entry) => ({
        id: String(entry.id).toLowerCase(),
        name: typeof entry.name === "string" ? entry.name.slice(0, 240) : "",
      }))
      .filter((entry) => !seen.has(entry.id) && seen.add(entry.id))
      .slice(0, RECENT_LIMIT);
  }

  function replaceRecentDiagrams(entries) {
    const key = recentKey();
    if (!key) return;
    try {
      window.localStorage.setItem(
        key,
        JSON.stringify(
          entries
            .slice(0, RECENT_LIMIT)
            .map(({ id, name }) => ({ id, name: String(name || "") })),
        ),
      );
    } catch (_) {}
  }

  // Puts a diagram first; a visit that does not know the name keeps the
  // one already remembered.
  function rememberDiagram(id, name = "") {
    if (!RECENT_ID.test(String(id || ""))) return;
    const uuid = String(id).toLowerCase();
    const earlier = recentDiagrams();
    const known = earlier.find((entry) => entry.id === uuid);
    replaceRecentDiagrams([
      { id: uuid, name: String(name || known?.name || "").slice(0, 240) },
      ...earlier.filter((entry) => entry.id !== uuid),
    ]);
  }

  function forgetRecentDiagrams() {
    try {
      const keys = [];
      for (let at = 0; at < window.localStorage.length; at += 1) {
        const key = window.localStorage.key(at);
        if (key?.startsWith(RECENT_PREFIX)) keys.push(key);
      }
      keys.forEach((key) => window.localStorage.removeItem(key));
    } catch (_) {}
  }

  // Why the AI panel is unavailable to this account, from
  // /api/v1/diagram-ai/status (or the error loading it).
  // -- Focus and motion ----------------------------------------------------

  // Whether the person asked for less motion.
  function reducedMotion() {
    return Boolean(
      window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches,
    );
  }

  // How a script scrolls something into view: smoothly, unless the person
  // asked for less motion.
  function scrollBehaviour() {
    return reducedMotion() ? "auto" : "smooth";
  }

  // Gives focus back to `opener`, what opened a dialog or panel. An item of
  // a menu that has since closed hands it to the menu's button. Whether the
  // focus moved is the answer: a browser does not focus what is not shown.
  function focusOpener(opener) {
    if (!opener?.isConnected) return false;
    const menu = opener.closest?.(".dropdown-menu:not(.show)");
    const target = menu
      ? menu.parentElement?.querySelector(
          ':scope > [data-bs-toggle="dropdown"]',
        )
      : opener;
    if (!target || target.disabled || target.closest("[hidden]")) return false;
    target.focus();
    return document.activeElement === target;
  }

  // Every dialog gives focus back to what opened it as it closes; Bootstrap
  // does so itself only for dialogs opened through data-bs-toggle.
  const dialogOpeners = new WeakMap();
  document.addEventListener("show.bs.modal", (event) => {
    const opener = event.relatedTarget || document.activeElement;
    if (!opener || opener === document.body || event.target.contains(opener))
      return;
    dialogOpeners.set(event.target, opener);
  });
  document.addEventListener("hidden.bs.modal", (event) => {
    const opener = dialogOpeners.get(event.target);
    dialogOpeners.delete(event.target);
    if (!opener || document.querySelector(".modal.show")) return;
    const now = document.activeElement;
    // Focus that has already moved on (Bootstrap's own return, or a field
    // the page chose) stays where it is.
    if (now && now !== document.body && !event.target.contains(now)) return;
    focusOpener(opener);
  });

  function aiUnavailableMessage(status) {
    if (status?.error) return status.error;
    if (status?.enabled)
      return "Your account may not use AI generation. An administrator can grant the diagram.ai permission.";
    return "AI diagram generation is not configured. Set MIDENA_AI_API_KEY and MIDENA_AI_MODEL in the API environment.";
  }

  window.MIDENA = {
    state,
    aiUnavailableMessage,
    visibilityLabel,
    recentDiagrams,
    rememberDiagram,
    replaceRecentDiagrams,
    api: apiRequest,
    initAuth,
    ensureInitialized,
    logout,
    featureOn,
    setFeatures,
    runBusy,
    gateFeature,
    applyFeatureVisibility,
    startNotifications,
    stopNotifications,
    toast,
    parseTimestamp,
    formatTimestamp,
    escapeHtml,
    expandableText,
    safeHref,
    csvCell,
    isAdmin,
    entityChangelogHtml,
    loadEntityChangelog,
    role,
    DEFAULT_NODE_COLORS,
    normalizeUserPreferences,
    ALLOWED_START_PAGES,
    DEFAULT_START_PAGE,
    getNodeColorOverrides,
    nodeColor,
    defaultNodeColor: _defaultColorForKey,
    normalizeHexColor,
    normalizeStartPage,
    loadUserPreferences,
    saveUserPreferences,
    getUserPreferences,
    getStickyEnabled: () => state.userPreferences?.sticky_enabled !== false,
    getAutoApplyEnabled: () =>
      state.userPreferences?.auto_apply_enabled !== false,
    getDefaultStartPage,
    // Diagram pages.
    requireAuth: () => initAuth({ redirectOnFail: true }),
    formatDate: (value) => formatTimestamp(value),
    downloadText,
    folderChoices,
    fillFolderSelect,
    reducedMotion,
    scrollBehaviour,
    focusOpener,
  };
})();
