// The editor's personal draft (pages/diagram-drafts.js): autosaved after a
// pause in editing, one write at a time, retried at the next change after a
// failure, and described beside the title and in the restore banner.
import test from "node:test";
import assert from "node:assert/strict";
import { loadPage } from "./support/load-page.mjs";

async function drafts(t) {
  const page = await loadPage("diagram.html", "pages/diagram-drafts.js");
  t.after(() => page.close());
  return page.window.MIDENA_DRAFTS;
}

// Timers the test advances by hand.
function clock() {
  let next = 1;
  const waiting = new Map();
  return {
    setTimeout(fn, ms) {
      const id = next++;
      waiting.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      waiting.delete(id);
    },
    pending: () => [...waiting.values()].map((entry) => entry.ms),
    async fire() {
      const entries = [...waiting.entries()];
      waiting.clear();
      for (const [, entry] of entries) entry.fn();
      // Let the write and its continuation run.
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
      await new Promise((resolve) => setImmediate(resolve));
    },
  };
}

// A write the test answers when it chooses.
function controllable() {
  const calls = [];
  const write = () =>
    new Promise((resolve, reject) => calls.push({ resolve, reject }));
  return { calls, write };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a change is written once editing pauses, and the state says so", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  const states = [];
  const kept = new Date(2026, 11, 8, 9, 5);
  const autosave = D.createAutosave({
    write: async () => kept,
    onState: (s) => states.push(s.name),
    timers,
    version: 3,
  });
  assert.equal(autosave.state().name, "clean");
  assert.equal(autosave.unsafe(), false);

  autosave.changed();
  autosave.changed();
  // Each change restarts the one wait of two seconds.
  assert.deepEqual(timers.pending(), [2000]);
  assert.equal(autosave.unsafe(), true);
  assert.equal(D.indicatorText(autosave.state()), "Unsaved changes");

  await timers.fire();
  assert.deepEqual(states, ["dirty", "dirty", "saving", "saved"]);
  assert.equal(
    D.indicatorText(autosave.state()),
    "Draft saved 09:05 — not yet a version",
  );
  assert.equal(autosave.unsafe(), false);
});

test("one write is in flight at a time; a change meanwhile writes again", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  const { calls, write } = controllable();
  const autosave = D.createAutosave({ write, timers });
  autosave.changed();
  await timers.fire();
  assert.equal(calls.length, 1);
  assert.equal(D.indicatorText(autosave.state()), "Saving draft…");
  assert.equal(autosave.unsafe(), true);

  // A change while the write is out waits for it.
  autosave.changed();
  await timers.fire();
  assert.equal(calls.length, 1);

  calls[0].resolve(new Date());
  await settle();
  // The earlier write's answer is not the latest content: write again.
  assert.equal(autosave.state().name, "dirty");
  await timers.fire();
  assert.equal(calls.length, 2);
  calls[1].resolve(new Date(2026, 0, 1, 23, 59));
  await settle();
  assert.equal(
    D.indicatorText(autosave.state()),
    "Draft saved 23:59 — not yet a version",
  );
});

test("a failed write says so, keeps warning, and the next change retries", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  let fail = true;
  let writes = 0;
  const autosave = D.createAutosave({
    write: async () => {
      writes += 1;
      if (fail) throw new Error("Diagram is locked by another user");
      return new Date();
    },
    timers,
  });
  autosave.changed();
  await timers.fire();
  assert.equal(autosave.state().name, "failed");
  assert.equal(D.indicatorText(autosave.state()), "Draft not saved");
  assert.equal(autosave.unsafe(), true);
  // Nothing retries on its own.
  assert.deepEqual(timers.pending(), []);

  fail = false;
  autosave.changed();
  await timers.fire();
  assert.equal(writes, 2);
  assert.equal(autosave.state().name, "saved");
});

test("a write that finds the saved version again reports the version", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  const autosave = D.createAutosave({
    write: async () => null,
    timers,
    version: 4,
  });
  autosave.changed();
  await timers.fire();
  assert.equal(D.indicatorText(autosave.state()), "Saved as version 4");
});

test("saving a version overtakes waiting and in-flight writes", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  const { calls, write } = controllable();
  const autosave = D.createAutosave({ write, timers });
  autosave.changed();
  await timers.fire();
  autosave.changed();
  autosave.cancelPending();
  assert.deepEqual(timers.pending(), []);
  // The state still warns until the version is saved.
  assert.equal(autosave.unsafe(), true);

  let idle = false;
  const waited = autosave.idle().then(() => (idle = true));
  await settle();
  assert.equal(idle, false);
  calls[0].resolve(new Date());
  await waited;
  autosave.saved(5);
  assert.equal(D.indicatorText(autosave.state()), "Saved as version 5");
  assert.equal(autosave.unsafe(), false);

  // A write that began before the save cannot report after it.
  autosave.changed();
  await timers.fire();
  autosave.saved(6);
  calls[1].reject(new Error("late"));
  await settle();
  assert.equal(D.indicatorText(autosave.state()), "Saved as version 6");
  // And a later write that finds nothing to keep reports that version.
  autosave.changed();
  await timers.fire();
  calls[2].resolve(null);
  await settle();
  assert.equal(D.indicatorText(autosave.state()), "Saved as version 6");
});

test("a restored draft is kept already; a stopped autosave writes nothing", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  let writes = 0;
  const autosave = D.createAutosave({
    write: async () => {
      writes += 1;
      return new Date();
    },
    timers,
  });
  autosave.restored(new Date(2026, 5, 1, 7, 3));
  assert.equal(
    D.indicatorText(autosave.state()),
    "Draft saved 07:03 — not yet a version",
  );
  autosave.changed();
  autosave.stop();
  assert.deepEqual(timers.pending(), []);
  autosave.changed();
  assert.deepEqual(timers.pending(), []);
  assert.equal(autosave.unsafe(), false);
  assert.equal(writes, 0);
});

test("a write stopped mid-flight reports nothing", async (t) => {
  const D = await drafts(t);
  const timers = clock();
  const { calls, write } = controllable();
  const states = [];
  const autosave = D.createAutosave({
    write,
    timers,
    onState: (s) => states.push(s.name),
  });
  autosave.changed();
  await timers.fire();
  autosave.stop();
  calls[0].resolve(new Date());
  await settle();
  assert.deepEqual(states, ["dirty", "saving"]);
});

test("the banner and the comparison read a kept draft", async (t) => {
  const D = await drafts(t);
  assert.equal(
    D.bannerText(
      { updated_at: "2026-12-08T09:00:00", base_version_number: 3 },
      5,
      (value) => `at ${value}`,
    ),
    "You have an unsaved draft from at 2026-12-08T09:00:00, started from version 3 (current version is 5).",
  );
  assert.equal(
    D.bannerText({}, null, () => ""),
    "You have an unsaved draft from an earlier visit, started from version ? (current version is ?).",
  );
  assert.equal(D.differs("A-->B\n", "  A-->B"), false);
  assert.equal(D.differs("A-->C", "A-->B"), true);
  assert.equal(D.differs(null, undefined), false);
  assert.equal(D.clock(new Date("invalid")), "");
  assert.equal(D.clock("09:00"), "");
  assert.equal(D.indicatorText({ name: "clean" }), "");
  assert.equal(D.indicatorText({ name: "version" }), "");
  assert.equal(D.indicatorText(null), "");
});
