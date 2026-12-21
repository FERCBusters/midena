// Load a real MIDENA page (its HTML and a classic page script) into jsdom.
// Ported from KEEN's support/load-ui.mjs for MIDENA's classic scripts: only
// window.MIDENA (app.js, the network boundary) is substituted, and the page
// script runs unchanged under its own file URL so coverage maps to it.
import { JSDOM, VirtualConsole } from "jsdom";
import { createRequire } from "node:module";
import vm from "node:vm";
import { readFile } from "node:fs/promises";
import { installFeedback } from "./feedback.mjs";

const publicRoot = new URL("../../public/", import.meta.url);
// The CSS parser jsdom itself uses for a page's style sheets.
const cssom = createRequire(import.meta.resolve("jsdom"))("rrweb-cssom");

// jsdom reads a page's own style sheets but offers no constructable sheet
// (CSSStyleSheet.replaceSync). Its own CSS parser stands in for the
// browser's, so drawings' style sheets are rebuilt in page tests, not
// dropped as they are where a browser has no such parser.
export function installConstructableSheets(window) {
  const proto = window.CSSStyleSheet?.prototype;
  if (!proto || proto.replaceSync) return;
  proto.replaceSync = function replaceSync(text) {
    this.cssRules = cssom.parse(String(text)).cssRules;
  };
}

// The first-party scripts a page names, in its order, from the shared
// rendering scripts to its own: what a page test runs after app.js (which
// loadPage supplies or stands in for). The shell, its configuration and
// vendored libraries are left out.
export async function pageScripts(htmlPath) {
  const html = await readFile(new URL(htmlPath, publicRoot), "utf8");
  return [...html.matchAll(/<script\b[^>]*\bsrc="\/([^"]+)"/g)]
    .map(([, path]) => path)
    .filter(
      (path) =>
        !path.startsWith("vendor/") &&
        !["app.js", "mosp-shell.js", "mosp-ui-config.js"].includes(path),
    );
}

export async function loadPage(
  htmlPath,
  scriptPath,
  { url, midena = {}, setup, withApp = false, api, libraries = [] } = {},
) {
  const html = await readFile(new URL(htmlPath, publicRoot), "utf8");
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (error) => errors.push(error));
  const dom = new JSDOM(html, {
    url: url || `https://midena.example/${htmlPath}`,
    runScripts: "outside-only",
    virtualConsole,
  });
  const { window } = dom;
  installConstructableSheets(window);
  const requests = [];
  const requestHeaders = [];
  // What else each request asked of fetch (keepalive).
  const requestOptions = [];
  const context = dom.getInternalVMContext();
  async function run(path) {
    const fileUrl = new URL(path, publicRoot);
    const source = await readFile(fileUrl, "utf8");
    new vm.Script(source, { filename: fileUrl.href }).runInContext(context);
  }
  // Third-party libraries a page loads from /vendor (d3, say), run from the
  // test dependencies before any first-party script.
  for (const library of libraries) {
    new vm.Script(await readFile(library, "utf8"), {
      filename: library.href,
    }).runInContext(context);
  }
  if (api) {
    // Only the network is replaced: `api(method, path, body)` answers each
    // request as [status, body]; a fourth argument carries the query. The headers each request carried are kept.
    window.fetch = async (input, init = {}) => {
      const target = new URL(String(input), window.location.href);
      const method = String(init.method || "GET").toUpperCase();
      const body = init.body ? JSON.parse(init.body) : undefined;
      requests.push([method, target.pathname + target.search, body]);
      requestHeaders.push(init.headers || {});
      requestOptions.push({ keepalive: Boolean(init.keepalive) });
      const [status, payload] = (await api(
        method,
        target.pathname,
        body,
        target.searchParams,
      )) || [200, {}];
      // A string answer is a download body; anything else is JSON.
      const raw = typeof payload === "string";
      const text =
        payload === undefined ? "" : raw ? payload : JSON.stringify(payload);
      const response = {
        ok: status >= 200 && status < 300,
        status,
        headers: {
          get: (name) =>
            String(name).toLowerCase() === "content-type"
              ? raw
                ? "application/octet-stream"
                : "application/json"
              : null,
        },
        text: async () => text,
        json: async () => JSON.parse(text),
        blob: async () => new window.Blob([text]),
        clone: () => response,
      };
      return response;
    };
  }
  if (withApp) {
    // The real app.js, after the design system's feedback, which the page
    // shell (mosp-shell.js) hands it.
    installFeedback(window);
    await run("app.js");
  } else {
    window.MIDENA = {
      ensureInitialized: async () => {},
      isAdmin: () => true,
      featureOn: () => true,
      ...midena,
    };
  }
  setup?.(window);
  // A page may load several first-party scripts. A browser runs deferred
  // scripts one after another with no network answer arriving in between, so
  // the sources are read first and then run back to back.
  const pageScripts = [];
  for (const path of [scriptPath].flat()) {
    const fileUrl = new URL(path, publicRoot);
    pageScripts.push([fileUrl, await readFile(fileUrl, "utf8")]);
  }
  for (const [fileUrl, source] of pageScripts)
    new vm.Script(source, { filename: fileUrl.href }).runInContext(context);
  if (withApp)
    window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  return {
    requests,
    requestHeaders,
    requestOptions,
    window,
    document: window.document,
    errors,
    settle: () => new Promise((resolve) => setTimeout(resolve, 0)),
    close: () => window.close(),
  };
}
