// The TypeScript parser for the sync tools (move.mjs, redirect-imports.mjs):
// typescript 7, the native compiler behind typescript/sync, fed
// from memory. Loaded from the first of `dirs` whose node_modules has it –
// the tools run copied into a scratch folder on upstream trees without
// node_modules (sync-upstream.mjs), so they name the fork with --ts-from.
import { createRequire } from "node:module";
import path from "node:path";

let ts = null;

// { api, K (SyntaxKind), scanner }; throws with every folder tried.
export function loadTypeScript(dirs) {
  if (ts) return ts;
  const tried = [];
  for (const from of dirs.filter(Boolean)) {
    try {
      const req = createRequire(path.join(from, "noop.js"));
      const { API } = req("typescript/sync");
      const { SyntaxKind, createScanner } = req("typescript/ast");
      const api = new API({ cwd: "/" });
      process.on("exit", () => api.close());
      return (ts = { api, K: SyntaxKind, scanner: createScanner(false), parses: 0 });
    } catch (e) {
      tried.push(`${from}: ${e.message.split("\n")[0]}`);
    }
  }
  throw new Error(`cannot load the TypeScript parser (typescript 7, typescript/sync); pass --ts-from <folder with node_modules/typescript>\n  ${tried.join("\n  ")}`);
}

// fn(sourceFile, ts) on the parse of `text` as `file` (its extension picks
// TS, TSX, JS); its result is returned. Nodes are valid inside fn only.
export function withSourceFile(dirs, file, text, fn) {
  const t = loadTypeScript(dirs);
  const dir = `/parse/${t.parses++}`;
  const name = `${dir}/f${path.extname(file)}`;
  const lease = t.api.createSourceFile(name, text);
  try {
    return fn(lease.sourceFile, t);
  } finally {
    lease.dispose();
  }
}

// Every node below `node`, depth first, parents before children.
export function walk(node, visit) {
  visit(node);
  node.forEachChild(
    (c) => {
      walk(c, visit);
    },
    (cs) => {
      cs.forEach((c) => walk(c, visit));
    },
  );
}
