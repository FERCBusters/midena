// Builds public/vendor/maxgraph/maxgraph.min.js: @maxgraph/core (pinned in
// package.json, checked against the lockfile's integrity by npm) bundled by
// esbuild into one classic script that exposes window.MaxGraph, as the
// diagram page loads its other libraries.
//
// maxGraph holds a single direct eval (internal/utils.js, doEval), reached
// only when a graph view's allowEval is switched on, which MIDENA never
// does. The bundle drops it all the same, so the vendored file holds no code
// that turns text into script; the build fails if a release moves it, or if
// any eval or Function constructor is left in the output.

import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

export const MAXGRAPH_VERSION = "0.25.2";

const EVAL_SOURCE = "return eval(expression);";
const EVAL_REPLACEMENT = "throw new Error('eval is disabled');";

// Code that would turn text into script: eval and the Function constructor.
export function codeEvaluationSites(code) {
  return [...code.matchAll(/\beval\s*\(|\bFunction\s*\(/g)].map(
    (match) => match.index,
  );
}

export const noEvalPlugin = {
  name: "maxgraph-no-eval",
  setup(builder) {
    builder.onLoad(
      {
        filter:
          /@maxgraph[\\/]core[\\/]lib[\\/]esm[\\/]internal[\\/]utils\.js$/,
      },
      async (args) => {
        const source = await fs.promises.readFile(args.path, "utf8");
        const contents = source.replace(EVAL_SOURCE, EVAL_REPLACEMENT);
        if (contents === source)
          throw new Error(
            "maxgraph-no-eval: doEval's body was not found; review the maxGraph release before vendoring it.",
          );
        return { contents, loader: "js" };
      },
    );
  },
};

export async function bundleMaxgraph(root) {
  const pkg = JSON.parse(
    fs.readFileSync(
      path.join(root, "node_modules", "@maxgraph", "core", "package.json"),
      "utf8",
    ),
  );
  if (pkg.version !== MAXGRAPH_VERSION)
    throw new Error(
      `@maxgraph/core ${pkg.version} is installed; ${MAXGRAPH_VERSION} is the version reviewed.`,
    );
  const outDir = path.join(root, "public", "vendor", "maxgraph");
  const outfile = path.join(outDir, "maxgraph.min.js");
  await build({
    entryPoints: [path.join(root, "scripts", "maxgraph-entry.mjs")],
    outfile,
    bundle: true,
    format: "iife",
    globalName: "MaxGraph",
    platform: "browser",
    target: ["es2020"],
    minify: true,
    legalComments: "eof",
    sourcemap: false,
    banner: {
      js: `/*! @maxgraph/core ${MAXGRAPH_VERSION} | Apache-2.0 | see LICENSE */`,
    },
    plugins: [noEvalPlugin],
    logLevel: "warning",
  });
  const code = fs.readFileSync(outfile, "utf8");
  const sites = codeEvaluationSites(code);
  if (sites.length)
    throw new Error(
      `The maxGraph bundle evaluates text as code at offsets ${sites.join(", ")}.`,
    );
  fs.copyFileSync(
    path.join(root, "node_modules", "@maxgraph", "core", "LICENSE"),
    path.join(outDir, "LICENSE"),
  );
  return { outfile, bytes: Buffer.byteLength(code) };
}
