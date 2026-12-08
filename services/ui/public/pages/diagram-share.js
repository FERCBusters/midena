// The diagram page's Share dialog: the people the diagram is shared with
// (added by username or email as viewers or editors), its general access
// (who else may open it, and whether other applications may fetch it
// through the API), and the links to it: the editor's address and, for a
// public diagram where the installation offers public diagrams, the public
// link and embed code.
//
// The API decides who may change each part: sharing and API access belong to
// the diagram's author and administrators (`can_manage_sharing`, and the
// shares' `can_manage`), general access to anyone who may change the diagram
// (`can_write`). The dialog disables what the account may not change and
// says why. Making a diagram public, or withdrawing it from public view
// (which retires its public links), asks first; everything else applies at
// once. Names and addresses are shown as text.
//
// pages/diagram.js makes this module with the page's context (`page`):
// window.MIDENA_DIAGRAM_SHARE.create(page) returns the functions the page and
// the other modules call.
(() => {
  const VISIBILITIES = ["private", "internal", "public"];

  // What each kind of general access means, under its name.
  const ACCESS_HELP = {
    private: "Only its author and the people above can open it.",
    internal: "Everyone who signs in to MIDENA can find and open it.",
    public: "Anyone with the link can view it, and other sites can embed it.",
  };

  function create(page) {
    const {
      $,
      api,
      buildEmbedCode,
      copyText,
      featureOn,
      id,
      makeElement: node,
      publicEmbedUrl,
      publicViewUrl,
      showDetails,
      toast,
      visibilityLabel,
    } = page;

    let shares = [];
    let canManageShares = false;
    // A change of general access waiting for the person to confirm it.
    let pendingVisibility = null;
    let busy = false;

    function shareUrl(path) {
      return `/api/v1/diagrams/${encodeURIComponent(id)}${path}`;
    }

    // --- People ------------------------------------------------------------

    function roleName(role) {
      return role === "editor" ? "Editor" : "Viewer";
    }

    function shareRow(share) {
      const row = node(
        "li",
        "d-flex justify-content-between align-items-center gap-2 border rounded p-2 mb-2",
      );
      const who = node("div", "text-break");
      const name = node(
        "div",
        "fw-semibold",
        String(share.username || share.email || "A MIDENA user"),
      );
      name.append(
        " ",
        node(
          "span",
          "badge text-bg-light border fw-normal",
          roleName(share.role),
        ),
      );
      who.append(name);
      if (share.email && share.username)
        who.append(
          node("div", "small text-body-secondary", String(share.email)),
        );
      row.append(who);
      if (canManageShares) {
        const remove = node("button", "btn btn-sm btn-outline-danger");
        remove.type = "button";
        const label = `Stop sharing with ${share.username || share.email || "this person"}`;
        remove.setAttribute("aria-label", label);
        remove.title = label;
        const glyph = node("i", "bi bi-x-lg");
        glyph.setAttribute("aria-hidden", "true");
        remove.append(glyph);
        remove.addEventListener("click", () =>
          removeShare(share).catch((err) => toast(err.message, "error")),
        );
        row.append(remove);
      }
      return row;
    }

    function renderShares() {
      const owner =
        String(page.diagram?.created_by_user_id ?? "") === String(page.me.id);
      $("#shareHelp").textContent = canManageShares
        ? `${owner ? "You own this diagram. " : ""}Share it with named MIDENA users as viewers or editors, whatever its general access.`
        : "Only the diagram's author or an administrator can change who it is shared with.";
      $("#shareForm").classList.toggle("d-none", !canManageShares);
      $("#shares").replaceChildren(
        ...(shares.length
          ? shares.map(shareRow)
          : [
              node(
                "li",
                "text-body-secondary small",
                "Not shared with anyone yet.",
              ),
            ]),
      );
    }

    async function loadShares() {
      const data = await api(shareUrl("/shares"));
      shares = data.items || [];
      canManageShares = Boolean(data.can_manage);
      renderShares();
    }

    async function addShare() {
      const identifier = $("#shareIdentifier").value.trim();
      if (!identifier) return;
      await api(shareUrl("/shares"), {
        method: "POST",
        body: {
          identifier,
          role: $("#shareRole").value,
          notify: $("#shareNotify").checked,
        },
      });
      $("#shareForm").reset();
      $("#shareNotify").checked = true;
      await loadShares();
      toast("Shared.", "success");
    }

    async function removeShare(share) {
      await api(`/api/v1/diagram-shares/${encodeURIComponent(share.id)}`, {
        method: "DELETE",
      });
      await loadShares();
      toast(
        `No longer shared with ${share.username || share.email || "them"}.`,
        "success",
      );
    }

    // Usernames that match what is typed, as the API offers them: two
    // characters at least.
    async function suggestUsers(value) {
      const query = String(value || "").trim();
      if (query.length < 2) return;
      try {
        const data = await api(
          `/api/v1/users/search?q=${encodeURIComponent(query)}`,
        );
        $("#userSuggestions").replaceChildren(
          ...(data.items || [])
            .filter((u) => typeof u?.username === "string")
            .map((u) => new Option(u.username)),
        );
      } catch (_) {
        /* suggestions are a convenience */
      }
    }

    // --- General access ------------------------------------------------------

    function publicOffered() {
      return featureOn("public_diagrams");
    }

    function accessReason() {
      const diagram = page.diagram;
      if (!diagram?.can_write)
        return "Only people who can change this diagram can change its general access.";
      if (page.lockedOut)
        return `${diagram.locked_by || "Someone else"} is editing this diagram; its access can change when they finish.`;
      return "";
    }

    function buildAccessChoices() {
      const host = $("#visibilityChoices");
      if (host.childElementCount) return;
      host.replaceChildren(
        ...VISIBILITIES.map((value) => {
          const choice = node("div", "form-check access-choice");
          const input = node("input", "form-check-input");
          input.type = "radio";
          input.name = "visibility";
          input.id = `visibility-${value}`;
          input.value = value;
          input.setAttribute("aria-describedby", `visibility-${value}-help`);
          input.addEventListener("change", () => chooseVisibility(value));
          const label = node(
            "label",
            "form-check-label",
            visibilityLabel(value),
          );
          label.htmlFor = input.id;
          const help = node("div", "form-text mt-0", ACCESS_HELP[value]);
          help.id = `visibility-${value}-help`;
          choice.append(input, label, help);
          return choice;
        }),
      );
    }

    function showChosen(value) {
      for (const input of document.querySelectorAll('input[name="visibility"]'))
        input.checked = input.value === value;
    }

    function hideConfirm() {
      pendingVisibility = null;
      $("#visibilityConfirm").classList.add("d-none");
    }

    function renderAccess() {
      buildAccessChoices();
      const diagram = page.diagram;
      const current = diagram?.visibility || "private";
      const reason = accessReason();
      for (const input of document.querySelectorAll(
        'input[name="visibility"]',
      )) {
        input.disabled =
          busy ||
          Boolean(reason) ||
          (input.value === "public" && !publicOffered());
      }
      $("#visibility-public-help").textContent = publicOffered()
        ? ACCESS_HELP.public
        : "Public links are turned off on this installation.";
      if (!pendingVisibility) showChosen(current);
      $("#visibilityNote").textContent = reason;
      $("#visibilityNote").classList.toggle("d-none", !reason);

      const apiAccess = $("#apiAccessInput");
      apiAccess.checked = Boolean(diagram?.api_access);
      const manage = Boolean(diagram?.can_manage_sharing);
      apiAccess.disabled = busy || !manage || Boolean(page.lockedOut);
      $("#apiAccessNote").classList.toggle("d-none", manage);
    }

    // A choice of general access: making the diagram public, or taking it
    // out of public view, waits for a confirmation; the rest applies at once.
    function chooseVisibility(value) {
      const current = page.diagram?.visibility || "private";
      if (value === current) {
        hideConfirm();
        return;
      }
      if (value === "public" || current === "public") {
        pendingVisibility = value;
        $("#visibilityConfirmText").textContent =
          value === "public"
            ? "Anyone with the link can view this diagram."
            : "Its public link and embed code stop working. Making it public again gives it new ones.";
        $("#visibilityConfirmBtn").textContent =
          value === "public" ? "Make public" : "Change access";
        $("#visibilityConfirm").classList.remove("d-none");
        $("#visibilityConfirmBtn").focus();
        return;
      }
      applyChange({ visibility: value }).catch(() => {});
    }

    async function applyChange(body) {
      hideConfirm();
      busy = true;
      renderAccess();
      try {
        const updated = await api(shareUrl(""), { method: "PATCH", body });
        busy = false;
        showDetails(updated);
        toast(
          "visibility" in body
            ? `General access is now: ${visibilityLabel(updated.visibility)}.`
            : updated.api_access
              ? "Other applications can now fetch this diagram through the API."
              : "Other applications can no longer fetch this diagram through the API.",
          "success",
        );
      } catch (err) {
        busy = false;
        toast(err.message, "error");
        if (err.status === 423) page.editLock?.blocked();
        renderShare();
        throw err;
      }
    }

    // --- Link and embed --------------------------------------------------------

    function renderLinks() {
      const diagram = page.diagram;
      $("#editorLinkInput").value =
        `${window.location.origin}/diagram.html?id=${encodeURIComponent(diagram?.uuid || id)}`;
      const embed = publicOffered() ? publicEmbedUrl() : "";
      const shown = Boolean(embed && diagram?.visibility === "public");
      $("#publicLinkBlock").classList.toggle("d-none", !shown);
      $("#publicLinkInput").value = shown ? publicViewUrl() : "";
      $("#embedCode").value = shown ? buildEmbedCode() : "";
      $("#publicLinkNote").textContent =
        shown || !publicOffered()
          ? ""
          : `Choose “${visibilityLabel("public")}” to get a public link and embed code.`;
    }

    async function copyFrom(input, done) {
      try {
        await copyText(input.value, input);
        toast(done, "success");
      } catch (err) {
        toast(`Could not copy: ${err.message || err}`, "error");
      }
    }

    // The dialog as the diagram's details now stand.
    function renderShare() {
      if (!page.diagram) return;
      $("#shareModalTitle").textContent =
        `Share “${page.diagram.name || "diagram"}”`;
      renderAccess();
      renderLinks();
    }

    function openShare() {
      hideConfirm();
      renderShare();
      renderShares();
      bootstrap.Modal.getOrCreateInstance($("#shareModal")).show();
      loadShares().catch((err) => toast(err.message, "warning"));
    }

    function bindShare() {
      $("#shareBtn").addEventListener("click", openShare);
      $("#shareForm").addEventListener("submit", (ev) => {
        ev.preventDefault();
        addShare().catch((err) => toast(err.message, "error"));
      });
      $("#shareIdentifier").addEventListener("input", (ev) =>
        suggestUsers(ev.target.value),
      );
      $("#visibilityConfirmBtn").addEventListener("click", () => {
        const value = pendingVisibility;
        if (value) applyChange({ visibility: value }).catch(() => {});
      });
      $("#visibilityCancelBtn").addEventListener("click", () => {
        hideConfirm();
        renderAccess();
      });
      $("#apiAccessInput").addEventListener("change", (ev) =>
        applyChange({ api_access: ev.target.checked }).catch(() => {}),
      );
      $("#copyEditorLinkBtn").addEventListener("click", () =>
        copyFrom($("#editorLinkInput"), "Link copied."),
      );
      $("#copyPublicLinkBtn").addEventListener("click", () =>
        copyFrom($("#publicLinkInput"), "Public link copied."),
      );
      $("#copyEmbedBtn").addEventListener("click", () =>
        copyFrom($("#embedCode"), "Embed code copied."),
      );
    }

    return Object.freeze({ bindShare, loadShares, openShare, renderShare });
  }

  window.MIDENA_DIAGRAM_SHARE = Object.freeze({ create });
})();
