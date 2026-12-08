// Zoom and pan for rendered diagrams (diagram-viewport.js): the wheel zooms
// around the pointer, a held drag moves the drawing without opening what is
// under it, and the drawing a page saves or exports carries none of it.
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { loadPage } from "./support/load-page.mjs";

const publicRoot = new URL("../public/", import.meta.url);
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2000 1000" width="100%" style="max-width: 2000px;"><g id="A" class="node"><rect width="10" height="10"/></g></svg>';

async function viewport(t, { width = 800, height = 400 } = {}) {
  const page = await loadPage("embed.html", [
    "rendered-diagram-interactions.js",
    "diagram-viewport.js",
  ]);
  t.after(() => page.close());
  const { window, document } = page;
  const frame = document.createElement("div");
  document.body.append(frame);
  frame.getBoundingClientRect = () => ({
    left: 100,
    top: 50,
    width,
    height,
    right: 100 + width,
    bottom: 50 + height,
  });
  return { window, document, frame, VIEWPORT: window.MIDENA_VIEWPORT };
}

const stageOf = (frame) => frame.querySelector(".midena-viewport-stage");

test("the view keeps the point under the pointer while zooming", async (t) => {
  const { VIEWPORT } = await viewport(t);
  const view = VIEWPORT.zoomAround({ scale: 1, x: 0, y: 0 }, 2, 100, 50);
  assert.deepEqual({ ...view }, { scale: 2, x: -100, y: -50 });
  // The content point (100, 50) is still at the frame point (100, 50).
  assert.equal(100 * view.scale + view.x, 100);
  const tiny = VIEWPORT.zoomAround({ scale: 0.06, x: 0, y: 0 }, 0.01, 0, 0);
  assert.equal(tiny.scale, 0.05);
  const fit = VIEWPORT.fitView(2000, 1000, 800, 400);
  assert.ok(fit.scale > 0.35 && fit.scale < 0.4);
  assert.ok(Math.abs(fit.x + 2000 * fit.scale - (800 - fit.x)) < 1e-9);
});

test("a large drawing opens whole, and the wheel zooms around the pointer", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  const controller = VIEWPORT.attach(frame);
  const svg = VIEWPORT.place(frame, SVG);
  assert.equal(svg.parentElement, stageOf(frame));
  assert.ok(frame.querySelector(".midena-viewport-tools"));
  assert.equal(stageOf(frame).style.width, "2000px");
  const fitted = controller.view;
  assert.ok(fitted.scale < 1);
  assert.match(
    frame.textContent,
    new RegExp(`${Math.round(fitted.scale * 100)}%`),
  );

  const wheel = new window.WheelEvent("wheel", {
    deltaY: -100,
    clientX: 300,
    clientY: 150,
    bubbles: true,
    cancelable: true,
  });
  frame.dispatchEvent(wheel);
  assert.equal(wheel.defaultPrevented, true);
  const zoomed = controller.view;
  assert.ok(zoomed.scale > fitted.scale);
  // The frame point (200, 100) shows the same content point as before.
  const before = (200 - fitted.x) / fitted.scale;
  const after = (200 - zoomed.x) / zoomed.scale;
  assert.ok(Math.abs(before - after) < 1e-6);
  assert.match(stageOf(frame).style.transform, /scale\(/);

  // A new rendering (the source edited) keeps the reader's view.
  VIEWPORT.place(frame, SVG);
  assert.deepEqual(controller.view, zoomed);
  assert.equal(frame.querySelectorAll(".midena-viewport-tools").length, 1);
});

test("holding the button down and dragging moves the drawing, not what it links to", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  const controller = VIEWPORT.attach(frame);
  VIEWPORT.place(frame, SVG);
  let opened = 0;
  frame.querySelector("#A").addEventListener("click", () => (opened += 1));
  const start = controller.view;
  const press = (type, x, y) =>
    frame.querySelector("#A").dispatchEvent(
      new window.MouseEvent(type, {
        button: 0,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
      }),
    );
  press("pointerdown", 200, 200);
  press("pointermove", 260, 230);
  assert.ok(frame.classList.contains("is-panning"));
  press("pointerup", 260, 230);
  press("click", 260, 230);
  assert.deepEqual(
    { ...controller.view },
    {
      ...start,
      x: start.x + 60,
      y: start.y + 30,
    },
  );
  assert.equal(opened, 0);
  // A press without moving is still a click.
  press("pointerdown", 200, 200);
  press("pointerup", 201, 200);
  press("click", 201, 200);
  assert.equal(opened, 1);
});

test("keys and buttons fit the drawing or show it at 100%", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  const controller = VIEWPORT.attach(frame);
  VIEWPORT.place(frame, SVG);
  const key = (k) =>
    frame.dispatchEvent(
      new window.KeyboardEvent("keydown", { key: k, bubbles: true }),
    );
  key("0");
  assert.equal(controller.view.scale, 1);
  key("f");
  assert.ok(controller.view.scale < 1);
  frame.querySelector('[aria-label="Zoom in"]').click();
  const zoomedIn = controller.view.scale;
  frame.querySelector('[aria-label="Show at 100%"]').click();
  assert.equal(controller.view.scale, 1);
  assert.ok(zoomedIn > 0);
});

test("the drawing a page saves or exports carries no zoom", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  VIEWPORT.attach(frame);
  const svg = VIEWPORT.place(frame, SVG);
  frame.dispatchEvent(
    new window.WheelEvent("wheel", { deltaY: -300, clientX: 120, clientY: 60 }),
  );
  const saved = new window.XMLSerializer().serializeToString(svg);
  assert.doesNotMatch(saved, /transform|translate|scale\(/);
  assert.match(saved, /width="100%"/);
});

test("hostile markup placed this way runs nothing", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  VIEWPORT.attach(frame);
  VIEWPORT.place(
    frame,
    '<svg xmlns="http://www.w3.org/2000/svg" onload="window.pwned=1"><script>window.pwned=2</script></svg>',
  );
  assert.equal(window.pwned, undefined);
  assert.equal(frame.querySelector("script"), null);
  assert.equal(frame.querySelector("svg").getAttribute("onload"), null);
});

test("a BPMN canvas zooms with the wheel and its own drag", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  let scale = 1;
  const calls = [];
  const canvas = {
    zoom(next, centre) {
      if (next === undefined) return scale;
      calls.push([next, centre]);
      if (typeof next === "number") scale = next;
      return scale;
    },
  };
  VIEWPORT.attachBpmn(frame, () => canvas);
  frame.dispatchEvent(
    new window.WheelEvent("wheel", { deltaY: -100, clientX: 150, clientY: 70 }),
  );
  assert.ok(scale > 1);
  assert.deepEqual({ ...calls[0][1] }, { x: 50, y: 20 });
  frame.querySelector('[aria-label="Fit to frame"]').click();
  assert.deepEqual([...calls.at(-1)], ["fit-viewport", "auto"]);
  // bpmn-js moves its canvas on a drag itself; the frame adds no second move.
  assert.equal(frame.classList.contains("midena-viewport-drag"), false);
});

// A touch pointer event: jsdom has no PointerEvent, so a mouse event carries
// the pointer's id and type.
function touch(window, target, type, id, x, y) {
  const event = new window.MouseEvent(type, {
    button: 0,
    clientX: x,
    clientY: y,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "pointerId", { value: id });
  Object.defineProperty(event, "pointerType", { value: "touch" });
  target.dispatchEvent(event);
  return event;
}

test("a pinch zooms around the point between the fingers, which the content follows", async (t) => {
  const { VIEWPORT } = await viewport(t);
  const step = VIEWPORT.pinchStep(
    [
      { x: 100, y: 100 },
      { x: 200, y: 100 },
    ],
    [
      { x: 90, y: 110 },
      { x: 290, y: 110 },
    ],
  );
  assert.deepEqual({ ...step }, { factor: 2, x: 190, y: 110, dx: 40, dy: 10 });
  // The content under the fingers' first midpoint ends under the second.
  const view = { scale: 0.5, x: 20, y: -30 };
  const before = [
    { x: 100, y: 100 },
    { x: 200, y: 100 },
  ];
  const after = [
    { x: 90, y: 110 },
    { x: 290, y: 110 },
  ];
  const next = VIEWPORT.pinchView(view, before, after);
  const content = {
    x: (150 - view.x) / view.scale,
    y: (100 - view.y) / view.scale,
  };
  assert.equal(next.scale, 1);
  assert.ok(Math.abs(content.x * next.scale + next.x - 190) < 1e-9);
  assert.ok(Math.abs(content.y * next.scale + next.y - 110) < 1e-9);
  // Fingers that do not move change nothing; a pinch is bounded by the zoom
  // limits.
  assert.deepEqual({ ...VIEWPORT.pinchView(view, before, before) }, view);
  const far = VIEWPORT.pinchView(view, before, [
    { x: 0, y: 100 },
    { x: 100000, y: 100 },
  ]);
  assert.equal(far.scale, 8);
});

test("one finger moves the drawing and two pinch it, and neither opens what is under them", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  const controller = VIEWPORT.attach(frame);
  VIEWPORT.place(frame, SVG);
  const node = frame.querySelector("#A");
  let opened = 0;
  node.addEventListener("click", () => (opened += 1));
  const start = controller.view;
  touch(window, node, "pointerdown", 1, 200, 200);
  touch(window, node, "pointermove", 1, 230, 220);
  assert.deepEqual(
    { ...controller.view },
    { ...start, x: start.x + 30, y: start.y + 20 },
  );
  const moved = controller.view;
  // A second finger: the pair spreads to twice its span around (300, 250)
  // in the page, (200, 200) in the frame.
  touch(window, node, "pointerdown", 2, 330, 220);
  touch(window, node, "pointermove", 2, 430, 220);
  touch(window, node, "pointermove", 1, 130, 280);
  const pinched = controller.view;
  assert.ok(pinched.scale > moved.scale * 1.9);
  touch(window, node, "pointerup", 2, 430, 220);
  // The finger left behind does not jump the drawing.
  const held = { ...controller.view };
  touch(window, node, "pointermove", 1, 140, 280);
  assert.deepEqual({ ...controller.view }, held);
  touch(window, node, "pointerup", 1, 140, 280);
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.equal(opened, 0);
  // The next tap opens it.
  touch(window, node, "pointerdown", 3, 140, 280);
  touch(window, node, "pointerup", 3, 140, 280);
  node.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.equal(opened, 1);
});

test("a BPMN canvas follows one finger and a pinch; its mouse drag stays its own", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  let scale = 1;
  const scrolled = [];
  const canvas = {
    zoom(next) {
      if (typeof next === "number") scale = next;
      return scale;
    },
    scroll(delta) {
      scrolled.push({ ...delta });
    },
  };
  VIEWPORT.attachBpmn(frame, () => canvas);
  assert.ok(frame.classList.contains("midena-viewport-touch"));
  // A mouse drag is bpmn-js's.
  frame.dispatchEvent(
    new window.MouseEvent("pointerdown", {
      button: 0,
      clientX: 200,
      clientY: 200,
      bubbles: true,
    }),
  );
  frame.dispatchEvent(
    new window.MouseEvent("pointermove", {
      button: 0,
      clientX: 260,
      clientY: 200,
      bubbles: true,
    }),
  );
  assert.deepEqual(scrolled, []);
  frame.dispatchEvent(new window.MouseEvent("pointerup", { bubbles: true }));
  touch(window, frame, "pointerdown", 1, 200, 200);
  touch(window, frame, "pointermove", 1, 240, 190);
  assert.deepEqual(scrolled, [{ dx: 40, dy: -10 }]);
  touch(window, frame, "pointerdown", 2, 300, 190);
  touch(window, frame, "pointermove", 2, 360, 190);
  assert.ok(scale > 1.5);
  assert.match(
    frame.querySelector(".midena-viewport-readout").getAttribute("aria-label"),
    /^\d+%: show at 100%$/,
  );
});

test("a canvas's own library keeps a finger's drag, and the frame pinches it", async (t) => {
  const { window, frame, VIEWPORT } = await viewport(t);
  let scale = 1;
  const view = {
    scale: () => scale,
    zoomTo: (next) => (scale = next),
    fit() {},
    actual() {},
    panBy() {
      throw new Error("the library pans itself");
    },
  };
  VIEWPORT.attachView(frame, () => view);
  touch(window, frame, "pointerdown", 1, 200, 200);
  const move = touch(window, frame, "pointermove", 1, 260, 200);
  assert.equal(move.defaultPrevented, false);
  touch(window, frame, "pointerdown", 2, 300, 200);
  touch(window, frame, "pointermove", 2, 400, 200);
  assert.ok(scale > 1.5);
});

// A page placing rendered SVG its own way would bypass the zoom and could
// drift from the filtered parse.
function ownPlacement(text) {
  return /function\s+placeSvg\b/.test(text);
}

test("every page places rendered SVG through the shared viewport", async () => {
  for (const name of await readdir(new URL("pages/", publicRoot))) {
    if (!name.endsWith(".js")) continue;
    const text = await readFile(new URL(`pages/${name}`, publicRoot), "utf8");
    assert.equal(ownPlacement(text), false, name);
  }
  assert.ok(ownPlacement("  function placeSvg(host, markup) {"));
});
