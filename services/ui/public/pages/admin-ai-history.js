// The AI history on the Administration page: every account's requests to the
// AI provider, read only, filtered by account name a page at a time, and how
// long they are kept. Opening a record is recorded in the audit trail; the
// API alone decides who may read or change anything here.
(() => {
  "use strict";

  const ROOT = "/api/v1/admin/ai-history";
  const RETENTION = "/api/v1/admin/ai-history-retention";

  function mountAiHistory() {
    const $ = (id) => document.getElementById(id);
    const tab = $("tab-ai-history");
    const filter = $("aiHistoryFilter");
    const username = $("ai-history-user");
    const list = $("ai-history-list");
    const more = $("ai-history-more");
    const detail = $("ai-history-detail");
    const status = $("ai-history-status");
    const retentionForm = $("aiRetentionForm");
    const mode = $("ai-retention-mode");
    const days = $("ai-retention-days");
    const daysWrap = $("ai-retention-days-wrap");
    const save = $("ai-retention-save");
    const retentionStatus = $("ai-retention-status");
    if (
      !tab ||
      !filter ||
      !username ||
      !list ||
      !more ||
      !detail ||
      !status ||
      !retentionForm ||
      !mode ||
      !days ||
      !daysWrap ||
      !save ||
      !retentionStatus
    ) {
      return;
    }
    const view = window.MidenaAiHistory;

    let started = false;
    let offset = 0;
    let items = [];
    let asked = "";

    function show(message, kind) {
      status.hidden = false;
      status.className = `small alert alert-${kind} py-2 mb-2`;
      status.textContent = message;
    }

    function render() {
      list.replaceChildren();
      if (!items.length) {
        list.append(
          Object.assign(document.createElement("p"), {
            className: "text-muted small mb-0",
            textContent: asked
              ? `No AI requests by accounts whose name contains "${asked}".`
              : "No AI requests have been recorded.",
          }),
        );
        return;
      }
      list.append(view.table(items, { owner: true, onOpen: open }));
    }

    async function load(next = false) {
      if (!next) asked = username.value.trim();
      const params = new URLSearchParams({
        username: asked,
        offset: String(next ? offset : 0),
      });
      try {
        const page = await MIDENA.api(`${ROOT}?${params}`);
        items = next ? [...items, ...page.items] : page.items;
        offset = page.offset + page.items.length;
        more.hidden = offset >= page.total;
        status.hidden = true;
        render();
      } catch (error) {
        show(
          `Could not load the AI history: ${error?.message || error}`,
          "danger",
        );
      }
    }

    async function open(item) {
      try {
        const record = await MIDENA.api(
          `${ROOT}/${encodeURIComponent(item.id)}`,
        );
        detail.replaceChildren(
          view.detail(record, {
            note: "Read only. Opening a record is recorded in the audit trail.",
            onClose: () => {
              detail.hidden = true;
              detail.replaceChildren();
            },
          }),
        );
        detail.hidden = false;
        detail.scrollIntoView?.({ block: "nearest" });
      } catch (error) {
        show(
          `Could not open the request: ${error?.message || error}`,
          "danger",
        );
      }
    }

    function shape() {
      const counted = mode.value === "days";
      daysWrap.hidden = !counted;
      days.required = counted;
    }

    function showRetention(policy) {
      mode.value = policy.retention_days === null ? "keep" : "days";
      days.value = policy.retention_days ?? "";
      shape();
      save.disabled = false;
    }

    async function loadRetention() {
      try {
        showRetention(await MIDENA.api(RETENTION));
        retentionStatus.textContent = "";
      } catch (error) {
        retentionStatus.textContent = `Could not load the retention: ${error?.message || error}`;
      }
    }

    async function saveRetention(event) {
      event.preventDefault();
      const kept = mode.value === "days" ? Number(days.value) : null;
      if (
        kept !== null &&
        !(Number.isInteger(kept) && kept >= 1 && kept <= 3650)
      ) {
        retentionStatus.textContent =
          "Enter a whole number of days from 1 to 3650.";
        return;
      }
      save.disabled = true;
      try {
        showRetention(
          await MIDENA.api(RETENTION, {
            method: "PUT",
            body: { retention_days: kept },
          }),
        );
        retentionStatus.textContent =
          kept === null
            ? "AI requests are kept until their owner deletes them."
            : `AI requests are deleted ${kept} days after they were made.`;
      } catch (error) {
        retentionStatus.textContent = `The retention was not saved: ${error?.message || error}`;
        save.disabled = false;
      }
    }

    filter.addEventListener("submit", (event) => {
      event.preventDefault();
      detail.hidden = true;
      load();
    });
    more.addEventListener("click", () => load(true));
    mode.addEventListener("change", shape);
    retentionForm.addEventListener("submit", saveRetention);

    function first() {
      if (started) return;
      started = true;
      load();
      loadRetention();
    }
    tab.addEventListener("shown.bs.tab", first);
    if (window.location.hash.toLowerCase() === "#ai-history") first();
  }

  async function start() {
    await MIDENA.ensureInitialized();
    if (!MIDENA.isAdmin()) return;
    mountAiHistory();
  }

  if (typeof window !== "undefined" && window.MIDENA) {
    start().catch((error) => console.error(error));
  }
})();
