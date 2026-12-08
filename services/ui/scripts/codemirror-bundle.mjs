// Builds public/vendor/codemirror/codemirror.min.js: the CodeMirror 6
// packages pinned in package.json (checked against the lockfile's integrity
// by npm) bundled by esbuild into one classic script that exposes
// window.CodeMirror, which the diagram page loads before its own scripts.
//
// CodeMirror turns no text into code; the build fails if a release starts
// to, using the same check as the maxGraph bundle, and if any package
// installed is not the version reviewed.

import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

import { codeEvaluationSites } from "./maxgraph-bundle.mjs";

// The versions reviewed, every one MIT-licensed: the packages the editor
// names and those they bring with them.
export const CODEMIRROR_PACKAGES = Object.freeze({
  "@codemirror/commands": "6.11.2",
  "@codemirror/language": "6.13.1",
  "@codemirror/lint": "6.9.8",
  "@codemirror/search": "6.7.3",
  "@codemirror/state": "6.7.6",
  "@codemirror/view": "6.44.2",
  "@lezer/common": "1.5.7",
  "@lezer/highlight": "1.2.5",
  "@lezer/lr": "1.4.13",
  "@marijn/find-cluster-break": "1.0.4",
  crelt: "1.0.7",
  "style-mod": "4.1.5",
  "w3c-keyname": "2.2.8",
});

export const CODEMIRROR_VERSION = CODEMIRROR_PACKAGES["@codemirror/view"];

function installed(root, name) {
  return JSON.parse(
    fs.readFileSync(
      path.join(root, "node_modules", ...name.split("/"), "package.json"),
      "utf8",
    ),
  );
}

export async function bundleCodemirror(root) {
  for (const [name, version] of Object.entries(CODEMIRROR_PACKAGES)) {
    const pkg = installed(root, name);
    if (pkg.version !== version)
      throw new Error(
        `${name} ${pkg.version} is installed; ${version} is the version reviewed.`,
      );
    if (pkg.license !== "MIT")
      throw new Error(`${name} is licensed ${pkg.license}, not MIT.`);
  }
  const outDir = path.join(root, "public", "vendor", "codemirror");
  const outfile = path.join(outDir, "codemirror.min.js");
  await build({
    entryPoints: [path.join(root, "scripts", "codemirror-entry.mjs")],
    outfile,
    bundle: true,
    format: "iife",
    globalName: "CodeMirror",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    legalComments: "eof",
    sourcemap: false,
    banner: {
      js: `/*! CodeMirror ${CODEMIRROR_VERSION} (@codemirror/view) | MIT | see LICENSE */`,
    },
    logLevel: "warning",
  });
  const code = fs.readFileSync(outfile, "utf8");
  const sites = codeEvaluationSites(code);
  if (sites.length)
    throw new Error(
      `The CodeMirror bundle evaluates text as code at offsets ${sites.join(", ")}.`,
    );
  fs.copyFileSync(
    path.join(root, "node_modules", "@codemirror", "view", "LICENSE"),
    path.join(outDir, "LICENSE"),
  );
  return { outfile, bytes: Buffer.byteLength(code) };
}
