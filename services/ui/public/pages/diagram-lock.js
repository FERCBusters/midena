// The diagram editor's edit lock: taken at the first change, renewed while
// someone works, and given up when they stop, hide the page for long or
// leave. The page (pages/diagram.js) supplies the requests; the API decides
// who holds the lock (lock_diagram in services/api/app/api/routes/
// diagrams.py), and refuses saves and drafts from anyone else.
//
// States:
//   free     this page holds no lock (nothing edited yet, or given up)
//   taking   a lock request is in flight
//   held     this page holds the lock, until `expiresAt`
//   others   someone else holds it; the page makes the editor read-only
//   failed   the last request did not arrive; the next change or renewal
//            tries again
(() => {
  // How long each request asks for, and how often a held lock is renewed:
  // three renewals fall within one lifetime.
  const TTL_SECONDS = 600;
  const RENEW_MS = 3 * 60 * 1000;
  // At most one request on a change in this time, however fast the typing.
  const MIN_GAP_MS = 30 * 1000;
  // Without a change for this long, and with nothing unsaved, the lock is
  // given up at the next renewal.
  const IDLE_MS = 10 * 60 * 1000;
  // Hidden for this long, the page gives the lock up.
  const HIDDEN_MS = 10 * 60 * 1000;

  // options:
  //   acquire(ttl)        takes or renews the lock; resolves to its expiry
  //                       (a Date or null), rejects with a `status` of 423
  //                       when someone else holds it
  //   release({keepalive}) gives it up
  //   onState(s)          called with each new state
  //   dirty()             whether the editor holds unsaved work
  //   visible()           whether the page is shown (document.visibilityState)
  //   timers              { setTimeout, clearTimeout } (the window's)
  //   now()               milliseconds (Date.now)
  function createEditLock({
    acquire,
    release,
    onState = () => {},
    dirty = () => false,
    visible = () => true,
    timers = window,
    now = () => Date.now(),
  }) {
    let state = { name: "free" };
    let renewTimer = null;
    let hiddenTimer = null;
    // A take waiting for the current burst of changes to finish.
    let soonTimer = null;
    // A change arrived too soon after the last request; the lock is taken
    // when the gap has passed.
    let wanted = false;
    let inFlight = null;
    let lastSent = -Infinity;
    let lastActivity = now();
    // The lock was given up because the page was hidden: showing it again
    // takes it back if work waits.
    let gaveUpHidden = false;

    function set(next) {
      state = next;
      onState({ ...state });
    }

    function clearTimer(which) {
      if (which === "renew" && renewTimer !== null) {
        timers.clearTimeout(renewTimer);
        renewTimer = null;
      }
      if (which === "hidden" && hiddenTimer !== null) {
        timers.clearTimeout(hiddenTimer);
        hiddenTimer = null;
      }
      if (which === "soon" && soonTimer !== null) {
        timers.clearTimeout(soonTimer);
        soonTimer = null;
      }
    }

    function scheduleRenewal(ms = RENEW_MS) {
      clearTimer("renew");
      renewTimer = timers.setTimeout(() => {
        renewTimer = null;
        renew();
      }, ms);
    }

    function take() {
      wanted = false;
      if (inFlight) return inFlight;
      lastSent = now();
      if (state.name !== "held") set({ name: "taking" });
      inFlight = (async () => {
        try {
          const expiresAt = await acquire(TTL_SECONDS);
          if (state.name === "others") return;
          set({ name: "held", expiresAt: expiresAt || null });
          scheduleRenewal();
        } catch (error) {
          clearTimer("renew");
          if (error?.status === 423) {
            set({ name: "others" });
          } else {
            set({ name: "failed", error });
            // A lock this page may still hold is renewed again later.
            scheduleRenewal();
          }
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    }

    async function giveUp({ keepalive = false } = {}) {
      clearTimer("hidden");
      clearTimer("soon");
      wanted = false;
      // A request in flight lands first, so the release is the last word;
      // a page on its way out cannot wait.
      if (inFlight && !keepalive) await inFlight;
      clearTimer("renew");
      const had = ["held", "taking", "failed"].includes(state.name);
      if (state.name !== "others") set({ name: "free" });
      if (!had) return;
      try {
        await release({ keepalive });
      } catch (_) {
        /* best effort: the lock ends at its expiry */
      }
    }

    function renew() {
      if (state.name === "free") {
        if (wanted) take();
        wanted = false;
        return;
      }
      if (state.name === "others") return;
      // Renewals pause while the page is hidden; showing it catches up.
      if (!visible()) {
        scheduleRenewal();
        return;
      }
      if (!dirty() && now() - lastActivity >= IDLE_MS) {
        giveUp();
        return;
      }
      take();
    }

    return {
      // The editor changed: take the lock if this page lacks it.
      touch() {
        lastActivity = now();
        gaveUpHidden = false;
        if (["held", "taking", "others"].includes(state.name)) return;
        if (soonTimer !== null) return;
        const wait = MIN_GAP_MS - (now() - lastSent);
        if (wait > 0) {
          wanted = true;
          if (renewTimer === null) scheduleRenewal(wait);
          return;
        }
        // One request for the changes made together.
        soonTimer = timers.setTimeout(() => {
          soonTimer = null;
          if (["free", "failed"].includes(state.name)) take();
        }, 0);
      },
      // The page opened holding the lock already (a reload, say).
      adopt(expiresAt) {
        lastActivity = now();
        set({ name: "held", expiresAt: expiresAt || null });
        scheduleRenewal();
      },
      // Someone else holds the lock.
      blocked() {
        clearTimer("renew");
        clearTimer("soon");
        set({ name: "others" });
      },
      // The other holder has gone: this page may take the lock again, at
      // once if work waits.
      unblocked() {
        if (state.name !== "others") return;
        lastSent = -Infinity;
        set({ name: "free" });
        if (dirty()) take();
      },
      // The person hands the lock over.
      release: () => giveUp(),
      // The page is going away (pagehide): give the lock up on the way out.
      leave() {
        if (!["held", "taking", "failed"].includes(state.name)) return;
        giveUp({ keepalive: true });
      },
      hidden() {
        if (!["held", "taking", "failed"].includes(state.name)) return;
        clearTimer("hidden");
        hiddenTimer = timers.setTimeout(() => {
          hiddenTimer = null;
          gaveUpHidden = true;
          giveUp();
        }, HIDDEN_MS);
      },
      shown() {
        clearTimer("hidden");
        if (state.name === "free" && gaveUpHidden) {
          gaveUpHidden = false;
          if (dirty()) take();
          return;
        }
        // Renewals waited while the page was hidden.
        if (state.name === "held" && now() - lastSent >= RENEW_MS) take();
      },
      // Resolves once no request is in flight.
      async idle() {
        while (inFlight) await inFlight;
      },
      state: () => ({ ...state }),
    };
  }

  window.MIDENA_EDIT_LOCK = Object.freeze({
    createEditLock,
    TTL_SECONDS,
    RENEW_MS,
    MIN_GAP_MS,
    IDLE_MS,
    HIDDEN_MS,
  });
})();
