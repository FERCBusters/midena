// The diagram editor's personal draft: autosaved a moment after the last
// change, one request at a time, and what the page says about it. The page
// (pages/diagram.js) supplies the requests; the API decides whether a draft
// may be kept (services/api/app/api/routes/drafts.py).
//
// States:
//   clean    the editor holds the saved version (or nothing is known yet)
//   dirty    changed; a draft write waits for the editing to pause
//   saving   a draft write is in flight
//   saved    the draft is kept on the server
//   failed   the last draft write was refused or did not arrive; the next
//            change tries again
//   version  the work was saved as a version
(() => {
  const DEFAULT_DELAY_MS = 2000;

  function pad(value) {
    return String(value).padStart(2, "0");
  }

  // hh:mm in the reader's own time zone.
  function clock(date) {
    if (typeof date?.getTime !== "function" || Number.isNaN(date.getTime()))
      return "";
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  // What the indicator beside the title says in each state.
  function indicatorText(state) {
    switch (state?.name) {
      case "dirty":
        return "Unsaved changes";
      case "saving":
        return "Saving draft…";
      case "saved":
        return `Draft saved ${clock(state.savedAt)} — not yet a version`;
      case "failed":
        return "Draft not saved";
      case "version":
        return state.version ? `Saved as version ${state.version}` : "";
      default:
        return "";
    }
  }

  // The banner offering a draft kept from an earlier visit.
  function bannerText(draft, currentVersion, formatTime) {
    const when = formatTime(draft?.updated_at) || "an earlier visit";
    const base = Number(draft?.base_version_number) || "?";
    const current = Number(currentVersion) || "?";
    return `You have an unsaved draft from ${when}, started from version ${base} (current version is ${current}).`;
  }

  // Whether a kept draft holds anything the current version lacks.
  function differs(draftSource, currentSource) {
    return (
      String(draftSource ?? "").trim() !== String(currentSource ?? "").trim()
    );
  }

  // options:
  //   write()      sends the draft; resolves to the Date it was kept, or to
  //                null when the editor holds the saved version again (the
  //                page removed the draft instead)
  //   onState(s)   called with each new state
  //   delay        milliseconds of quiet before a write (2 s)
  //   version      the version the editor holds when it opens
  //   timers       { setTimeout, clearTimeout } (the window's)
  function createAutosave({
    write,
    onState = () => {},
    delay = DEFAULT_DELAY_MS,
    version = null,
    timers = window,
  }) {
    let state = { name: "clean" };
    let lastVersion = version;
    let timer = null;
    let inFlight = null;
    // A change arrived while a write was in flight.
    let again = false;
    let stopped = false;
    // Moves on at each saved version, so a write that began before it
    // cannot report afterwards.
    let generation = 0;

    function set(next) {
      state = next;
      onState(state);
    }

    function schedule() {
      if (timer !== null) timers.clearTimeout(timer);
      timer = timers.setTimeout(() => {
        timer = null;
        run();
      }, delay);
    }

    async function run() {
      if (stopped) return;
      if (inFlight) {
        again = true;
        return;
      }
      again = false;
      const started = generation;
      set({ name: "saving" });
      inFlight = (async () => {
        try {
          const savedAt = await write();
          if (stopped || again || started !== generation) return;
          set(
            savedAt
              ? { name: "saved", savedAt }
              : { name: "version", version: lastVersion },
          );
        } catch (error) {
          if (!stopped && !again && started === generation)
            set({ name: "failed", error });
        } finally {
          inFlight = null;
        }
      })();
      await inFlight;
      if (again && !stopped) {
        set({ name: "dirty" });
        schedule();
      }
    }

    return {
      // The editor changed.
      changed() {
        if (stopped) return;
        if (inFlight) again = true;
        set({ name: "dirty" });
        schedule();
      },
      // A draft kept earlier was restored into the editor.
      restored(savedAt) {
        set({ name: "saved", savedAt });
      },
      // The work was saved as version `version`: nothing waits any more.
      saved(version) {
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
        again = false;
        generation += 1;
        lastVersion = version;
        set({ name: "version", version });
      },
      // The editor holds version `version` afresh (another person's version
      // was loaded in place of this page's work, which its draft keeps):
      // nothing waits, and nothing is unsaved.
      reset(version) {
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
        again = false;
        generation += 1;
        lastVersion = version;
        set({ name: "clean" });
      },
      // A write about to be overtaken (a version is being saved): the
      // waiting write is dropped, and the state still says work is unsaved.
      cancelPending() {
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
      },
      // Resolves once no write is in flight.
      async idle() {
        while (inFlight) await inFlight;
      },
      // Whether leaving now could lose work: a write waits, is in flight,
      // or failed.
      unsafe() {
        return (
          !stopped &&
          (timer !== null ||
            Boolean(inFlight) ||
            state.name === "failed" ||
            state.name === "dirty")
        );
      },
      // No more writes (the account may no longer change the diagram).
      stop() {
        stopped = true;
        if (timer !== null) timers.clearTimeout(timer);
        timer = null;
      },
      state: () => ({ ...state }),
    };
  }

  window.MIDENA_DRAFTS = Object.freeze({
    createAutosave,
    indicatorText,
    bannerText,
    differs,
    clock,
  });
})();
