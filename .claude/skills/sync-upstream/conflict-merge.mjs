// Resolves the conflict hunks of a sync that need no decision, on text with
// diff3 markers (merge.conflictStyle=diff3, so each hunk has its base):
//
// - one side is the base but for spaces → the other side;
// - import lines → both sides' names, by module;
// - both sides changed different words of the same lines → both changes.
//
// Everything else stays a conflict with its markers. hand-merge.mjs runs it on
// the files of a merge and writes every result to a log to be read.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CODE = /\.[cm]?[jt]sx?$/;
// Indentation has a meaning here: a line that differs in it is another line.
const INDENTED = /\.(md|mdx|ya?ml|py|toml)$/;

// [{ start, end, ours, base, theirs }] with the marker lines at start and end.
export function conflictHunks(lines) {
  const hunks = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("<<<<<<< ")) continue;
    const hunk = { start: i, end: -1, ours: [], base: [], theirs: [] };
    let side = "ours";
    for (i++; i < lines.length; i++) {
      if (side === "ours" && lines[i].startsWith("||||||| ")) side = "base";
      else if (side === "base" && lines[i] === "=======") side = "theirs";
      else if (side === "theirs" && lines[i].startsWith(">>>>>>> ")) break;
      else hunk[side].push(lines[i]);
    }
    if (side !== "theirs" || i === lines.length) throw new Error(`the conflict at line ${hunk.start + 1} has no base or no end (merge.conflictStyle=diff3 is needed)`);
    hunk.end = i;
    hunks.push(hunk);
  }
  return hunks;
}

// ---------------------------------------------------------------- imports
const IMPORT = /^import\s+(type\s+)?(?:([A-Za-z_$][\w$]*)\s*,?\s*)?(?:\{([^}]*)\}|(\*\s+as\s+[\w$]+))?\s*(?:from\s*)?(["'])([^"']+)\5;?$/;

// The import statements of `lines`; null when anything else is among them.
// name: what the file calls it ("" for an import without names).
function importsOf(lines) {
  const statements = [];
  let open = [];
  for (const line of lines) {
    if (!open.length && !line.trim()) continue;
    open.push(line);
    if (!/["'];?\s*$/.test(line)) continue;
    const m = open.join(" ").trim().match(IMPORT);
    if (!m) return null;
    const [, typeOnly, byDefault, list, star, quote, module] = m;
    const names = [];
    if (byDefault) names.push({ kind: "default", text: byDefault, name: byDefault, type: !!typeOnly });
    if (star) names.push({ kind: "star", text: star, name: star.split(/\s+/).pop(), type: !!typeOnly });
    for (const entry of (list ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const text = entry.replace(/^type\s+/, "");
      names.push({ kind: "named", text, name: text.split(/\s+as\s+/).pop(), type: !!typeOnly || text !== entry });
    }
    if (!names.length) names.push({ kind: "bare", text: "", name: "", type: false });
    statements.push({ module, names, quote, semicolon: /;\s*$/.test(line), raw: open });
    open = [];
  }
  return open.length ? null : statements;
}

const flat = (statements) => new Map(statements.flatMap((s) => s.names.map((n) => [`${s.module}\0${n.kind}\0${n.text}`, { module: s.module, ...n }])));

function importText({ module, names, quote, semicolon }) {
  const end = `${quote}${module}${quote}${semicolon ? ";" : ""}`;
  if (names[0].kind === "bare") return `import ${end}`;
  // `import type X, { Y }` is no TypeScript: the types are marked one by one there.
  const allTypes = names.every((n) => n.type) && !(names.some((n) => n.kind === "default") && names.length > 1);
  const parts = names.filter((n) => n.kind !== "named").map((n) => n.text);
  const list = names.filter((n) => n.kind === "named").map((n) => (n.type && !allTypes ? `type ${n.text}` : n.text));
  if (list.length) parts.push(`{ ${list.join(", ")} }`);
  return `import ${allTypes ? "type " : ""}${parts.join(", ")} from ${end}`;
}

// The fork's import lines with upstream's added and removed names. undefined:
// not only imports; null: a name would come from two modules, or upstream drops
// one the fork imports from elsewhere – to be decided by hand.
export function mergeImports({ ours, base, theirs }) {
  const [our, was, their] = [ours, base, theirs].map(importsOf);
  if (!our || !was || !their || !(our.length + was.length + their.length)) return undefined;
  const [O, B, T] = [our, was, their].map(flat);
  const added = [...T].filter(([k]) => !B.has(k)).map(([, n]) => n);
  const removed = [...B].filter(([k]) => !T.has(k)).map(([, n]) => n);
  const result = our.map((s) => ({ ...s, names: [...s.names] }));
  const holding = (n) => result.find((s) => s.module === n.module && s.names.some((x) => x.kind === n.kind && x.text === n.text));
  const touched = new Set();
  for (const n of removed) {
    const statement = holding(n);
    if (statement) {
      statement.names = statement.names.filter((x) => !(x.kind === n.kind && x.text === n.text));
      touched.add(statement);
    } else if (n.name && [...O.values()].some((x) => x.name === n.name)) return null;
  }
  for (const n of added) {
    if (holding(n)) continue;
    if (n.name && result.some((s) => s.names.some((x) => x.name === n.name))) return null;
    // A named import joins the names the file has from that module.
    let statement = n.kind === "named" && result.find((s) => s.module === n.module && s.names.length && s.names.every((x) => x.kind === "named" || (x.kind === "default" && !x.type)));
    if (!statement) {
      const like = their.find((s) => s.module === n.module);
      statement = { module: n.module, names: [], quote: like.quote, semicolon: like.semicolon, raw: [] };
      result.push(statement);
    }
    statement.names.push({ kind: n.kind, text: n.text, name: n.name, type: n.type });
    touched.add(statement);
  }
  // Upstream made a type import a value import, or the other way round.
  for (const [k, n] of T) {
    const before = B.get(k);
    const statement = before && before.type !== n.type && holding(n);
    if (!statement) continue;
    statement.names = statement.names.map((x) => (x.kind === n.kind && x.text === n.text ? { ...x, type: n.type } : x));
    touched.add(statement);
  }
  return result.filter((s) => s.names.length).flatMap((s) => (touched.has(s) ? [importText(s)] : s.raw));
}

// ---------------------------------------------------------------- words
const words = (text) => text.match(/[\p{L}\p{N}_$]+|\n|[ \t]+|./gu) ?? [];

// Both sides' changes where they touch different words; null where they meet.
export function mergeWords({ ours, base, theirs }, dir) {
  const files = [ours, base, theirs].map((side, i) => {
    const file = path.join(dir, String(i));
    writeFileSync(file, words(side.join("\n")).map((word) => `${JSON.stringify(word)}\n`).join(""));
    return file;
  });
  let out;
  try {
    out = execFileSync("git", ["merge-file", "-p", ...files], { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] });
  } catch (e) {
    if (e.status > 0 && e.status < 128) return null; // the number of conflicts
    throw e;
  }
  const text = out.split("\n").filter(Boolean).map((word) => JSON.parse(word)).join("");
  return text ? text.split("\n") : [];
}

// ---------------------------------------------------------------- a file
// { text, left, resolved: [{ how, ours, base, theirs, result }] }; left: the
// hunks that stay in `text` with their markers.
export function resolveText(file, text) {
  const lines = text.split("\n");
  const hunks = conflictHunks(lines);
  if (!hunks.length) return { text, left: 0, resolved: [] };
  const line = INDENTED.test(file) ? (x) => x.trimEnd() : (x) => x.trim();
  const same = (a, b) => a.map(line).join("\n") === b.map(line).join("\n");
  const dir = mkdtempSync(path.join(tmpdir(), "flowplan-words-"));
  const out = [];
  const resolved = [];
  let at = 0;
  let left = 0;
  try {
    for (const hunk of hunks) {
      out.push(...lines.slice(at, hunk.start));
      at = hunk.end + 1;
      let how = "side";
      let result = same(hunk.ours, hunk.base) ? hunk.theirs : same(hunk.theirs, hunk.base) || same(hunk.ours, hunk.theirs) ? hunk.ours : undefined;
      if (result === undefined && CODE.test(file)) {
        how = "import";
        result = mergeImports(hunk);
      }
      if (result === undefined) {
        how = "words";
        result = mergeWords(hunk, dir);
      }
      if (result === null) {
        left++;
        out.push(...lines.slice(hunk.start, hunk.end + 1));
      } else {
        out.push(...result);
        resolved.push({ how, ours: hunk.ours, base: hunk.base, theirs: hunk.theirs, result });
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  out.push(...lines.slice(at));
  return { text: out.join("\n"), left, resolved };
}
