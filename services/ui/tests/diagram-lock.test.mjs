// The editor's edit lock (pages/diagram-lock.js): taken at the first change,
// at most one request per burst of changes and per thirty seconds, renewed
// every three minutes while work waits or the person is active, given up
// when they stop, hide the page for ten minutes or leave, and stood back
// from while someone else holds it.
import test from "node:test";
import assert from "node:assert/strict";
import { loadPage } from "./support/load-page.mjs";

async function lockModule(t) {
  const page = await loadPage("diagram.html", "pages/diagram-lock.js");
  t.after(() => page.close());
  return page.window.MIDENA_EDIT_LOCK;
}

// Timers and a clock the test moves on by hand.
function clock() {
  let next = 1;
  let time = 1_000_000;
  const waiting = new Map();
  const settle = async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    await new Promise((resolve) => setImmediate(resolve));
  };
  return {
    now: () => time,
    setTimeout(fn, ms) {
      const id = next++;
      waiting.set(id, { fn, at: time + ms, ms });
      return id;
    },
    clearTimeout(id) {
      waiting.delete(id);
    },
    pending: () => [...waiting.values()].map((entry) => entry.ms).sort(),
    // Moves time on by `ms`, running what falls due on the way.
    async advance(ms) {
      const end = time + ms;
      for (;;) {
        const due = [...waiting.entries()]
          .filter(([, entry]) => entry.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        waiting.delete(due[0]);
        time = due[1].at;
        due[1].fn();
        await settle();
      }
      time = end;
      await settle();
    },
  };
}

function lockWith(L, timers, extra = {}) {
  const calls = [];
  const states = [];
  let answer = () => new Date(2026, 11, 8, 10, 15);
  const lock = L.createEditLock({
    acquire: async (ttl) => {
      calls.push(["take", ttl]);
      return answer();
    },
    release: async ({ keepalive }) => {
      calls.push(["release", keepalive]);
    },
    onState: (s) => states.push(s.name),
    timers,
    now: timers.now,
    ...extra,
  });
  return {
    lock,
    calls,
    states,
    answerWith(fn) {
      answer = fn;
    },
  };
}

test("one request for a burst of changes, then renewals every three minutes", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  let dirty = true;
  const { lock, calls, states } = lockWith(L, timers, { dirty: () => dirty });
  lock.touch();
  lock.touch();
  lock.touch();
  await timers.advance(0);
  assert.deepEqual(calls, [["take", 600]]);
  assert.deepEqual(states, ["taking", "held"]);
  assert.deepEqual(timers.pending(), [L.RENEW_MS]);
  // Changes while held send nothing; the renewal does.
  lock.touch();
  await timers.advance(L.RENEW_MS);
  assert.deepEqual(calls, [
    ["take", 600],
    ["take", 600],
  ]);
  // Three renewals fit in the lock's lifetime.
  assert.ok(L.RENEW_MS * 3 <= L.TTL_SECONDS * 1000);

  // Ten idle minutes with nothing unsaved: the lock goes at the next renewal.
  dirty = false;
  await timers.advance(L.IDLE_MS);
  assert.deepEqual(calls.at(-1), ["release", false]);
  assert.equal(lock.state().name, "free");
  assert.deepEqual(timers.pending(), []);
});

test("unsaved work keeps the lock renewed however long the pause", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  const { lock, calls } = lockWith(L, timers, { dirty: () => true });
  lock.touch();
  await timers.advance(L.IDLE_MS * 3);
  assert.equal(lock.state().name, "held");
  assert.equal(calls.filter(([kind]) => kind === "release").length, 0);
  assert.equal(calls.length, 1 + Math.floor((L.IDLE_MS * 3) / L.RENEW_MS));
});

test("after a release, a change within thirty seconds waits its turn", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  const { lock, calls } = lockWith(L, timers);
  lock.touch();
  await timers.advance(0);
  await lock.release();
  lock.touch();
  lock.touch();
  await timers.advance(L.MIN_GAP_MS - 1);
  assert.equal(calls.filter(([kind]) => kind === "take").length, 1);
  await timers.advance(1);
  assert.equal(calls.filter(([kind]) => kind === "take").length, 2);
  assert.equal(lock.state().name, "held");
});

test("someone else's lock stops the requests until they finish", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  let dirty = true;
  const { lock, calls, states, answerWith } = lockWith(L, timers, {
    dirty: () => dirty,
  });
  answerWith(() => {
    throw Object.assign(new Error("Diagram is locked by another user"), {
      status: 423,
    });
  });
  lock.touch();
  await timers.advance(0);
  assert.equal(lock.state().name, "others");
  assert.deepEqual(timers.pending(), []);
  lock.touch();
  await timers.advance(L.RENEW_MS * 5);
  assert.equal(calls.length, 1);
  // Leaving releases nothing that was never held.
  lock.leave();
  await timers.advance(0);
  assert.equal(calls.length, 1);

  answerWith(() => null);
  lock.unblocked();
  await timers.advance(0);
  assert.equal(lock.state().name, "held");
  assert.deepEqual(states.slice(-3), ["free", "taking", "held"]);
  dirty = false;
  lock.blocked();
  lock.unblocked();
  await timers.advance(0);
  // Nothing unsaved: the lock waits for the next change.
  assert.equal(lock.state().name, "free");
});

test("a request that does not arrive is tried again", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  const { lock, calls, answerWith } = lockWith(L, timers, {
    dirty: () => true,
  });
  answerWith(() => {
    throw Object.assign(new Error("offline"), { status: 0 });
  });
  lock.touch();
  await timers.advance(0);
  assert.equal(lock.state().name, "failed");
  answerWith(() => null);
  await timers.advance(L.RENEW_MS);
  assert.equal(lock.state().name, "held");
  assert.equal(calls.length, 2);
});

test("hidden for ten minutes gives the lock up; leaving releases with keepalive", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  let shown = true;
  const { lock, calls } = lockWith(L, timers, {
    dirty: () => true,
    visible: () => shown,
  });
  lock.touch();
  await timers.advance(0);
  shown = false;
  lock.hidden();
  await timers.advance(L.HIDDEN_MS - 1);
  // Renewals wait while hidden.
  assert.deepEqual(calls, [["take", 600]]);
  await timers.advance(1);
  assert.deepEqual(calls.at(-1), ["release", false]);
  shown = true;
  lock.shown();
  await timers.advance(0);
  assert.deepEqual(calls.at(-1), ["take", 600]);
  // Shown again after a short absence: the renewal it missed goes at once.
  shown = false;
  lock.hidden();
  await timers.advance(L.RENEW_MS + 1);
  shown = true;
  const before = calls.length;
  lock.shown();
  await timers.advance(0);
  assert.equal(calls.length, before + 1);

  lock.leave();
  await timers.advance(0);
  assert.deepEqual(calls.at(-1), ["release", true]);
  assert.deepEqual(timers.pending(), []);
});

test("a release waits for a request in flight, so it is the last word", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  const order = [];
  let finish;
  const lock = L.createEditLock({
    acquire: () =>
      new Promise((resolve) => {
        order.push("take sent");
        finish = () => {
          order.push("take answered");
          resolve(null);
        };
      }),
    release: async () => order.push("release sent"),
    timers,
    now: timers.now,
  });
  lock.touch();
  await timers.advance(0);
  const released = lock.release();
  await timers.advance(0);
  assert.deepEqual(order, ["take sent"]);
  finish();
  await released;
  assert.deepEqual(order, ["take sent", "take answered", "release sent"]);
  assert.equal(lock.state().name, "free");
  assert.deepEqual(timers.pending(), []);
});

test("a page that opens holding its lock renews it", async (t) => {
  const L = await lockModule(t);
  const timers = clock();
  const { lock, calls } = lockWith(L, timers);
  lock.adopt(new Date(2026, 11, 8, 10, 15));
  assert.equal(lock.state().name, "held");
  await timers.advance(L.RENEW_MS);
  assert.deepEqual(calls, [["take", 600]]);
});
