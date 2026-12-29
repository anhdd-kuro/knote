// The merge of a sync that has conflicts, in the checkout: sync-upstream.mjs
// calls start() for --start and finish() for --finish.
//
// start: writes the three-way merge into the checkout, resolves what needs no
// decision (conflict-merge.mjs, json-merge3.mjs) and stages it, and writes to
// a folder outside the repository
//   README.md         the modules with their open files, the largest first
//   packets/<m>.md    per module: its open files and its items of the port list
//   resolved.md       every hunk that was resolved, to be read
//   port-list.md      the whole port list
// A file that needs a look stays unmerged in the index, so finish() refuses
// until somebody has staged it. Until then these names work in git commands of
// this worktree: worktree/sync/fork, worktree/sync/moved-base,
// worktree/sync/moved-tip.
//
// finish: checks that nothing is open, commits (parents: the fork and the real
// upstream tip) and moves the branch upstream-moved on.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { transformSync } from "esbuild";
import { GENERATED } from "../../../scripts/combine-prs.mjs";
import { conflictHunks, resolveText } from "./conflict-merge.mjs";
import { jsonText, mergeJson } from "./json-merge3.mjs";
import { render } from "./port-list.mjs";

const REFS = "refs/worktree/sync";
const LOADERS = { ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".js": "jsx", ".jsx": "jsx", ".mjs": "js", ".cjs": "js" };
// Written by `pnpm run regen --all` or `pnpm run i18n`: any side does until then.
const WRITTEN = [...GENERATED, "modules/i18n/catalog-parts.json", "locales/en.json", "locales/reference/de.json"];
const isWritten = (file) => WRITTEN.some((out) => file === out || file.startsWith(`${out}/`));
const TRAILERS = "Co-Authored-By: anhdd-kuro <13819766+anhdd-kuro@users.noreply.github.com>\nCo-Authored-By: Claude <noreply@anthropic.com>";

const gitIn = (cwd) => (args, opts = {}) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 1 << 28, ...opts }).trim();
const list = (text) => text.split("\0").filter(Boolean);
const stateFile = (git, cwd) => path.resolve(cwd, git(["rev-parse", "--git-path", "sync-upstream.json"]));
// The module of a fork path; for the rest its first folder, for a top-level file "root".
export const areaOf = (file) => file.match(/^modules\/([^/]+)\//)?.[1] ?? (file.includes("/") ? `${file.split("/")[0]}-files` : "root-files");

export function mergeMessage({ ref, tip, count, notes = "" }) {
  return `Merge ${ref} (${tip.slice(0, 8)}) into the modules layout\n\n${count} upstream commits, moved with .claude/skills/sync-upstream/move.mjs\nbefore the three-way merge (.claude/skills/sync-upstream/sync-upstream.mjs).\n\n${notes ? `${notes.trim()}\n\n` : ""}Upstream-Reviewed: ${tip}\n\n${TRAILERS}`;
}

// The branch upstream-moved: one commit per sync with the moved upstream tip as its tree (the moved
// base first, on the first sync), so `git diff upstream-moved~1 upstream-moved -- modules/<m>` shows
// upstream's change in fork paths.
export function moveMirror({ cwd, base, tip, movedBase, movedTip }) {
  const git = gitIn(cwd);
  const mirror = (rev, tree, parent) => git(["commit-tree", `${tree}^{tree}`, ...(parent ? ["-p", parent] : []), "-m", `moved ${rev}`]);
  let previous = "";
  try {
    previous = git(["rev-parse", "--verify", "-q", "refs/heads/upstream-moved"]);
  } catch {} // first sync
  git(["update-ref", "refs/heads/upstream-moved", mirror(tip, movedTip, previous || mirror(base, movedBase, ""))]);
}

// Why the text is no valid code ("" when it is): also finds a name that two imports bring.
function syntaxProblem(file, text) {
  const loader = LOADERS[path.extname(file)];
  if (!loader) return "";
  try {
    transformSync(text, { loader, jsx: "preserve", logLevel: "silent" });
    return "";
  } catch (e) {
    const [first] = e.errors ?? [];
    return first ? `line ${first.location?.line ?? "?"}: ${first.text}` : e.message;
  }
}

// One unmerged path: resolves and stages it, or says what is open.
// { file, open?: string, detail?: string[], how?: string, resolved?: [...] }
function settle(file, stages, { cwd, git }) {
  const full = path.join(cwd, file);
  const stage = (n) => execFileSync("git", ["show", `:${n}:${file}`], { cwd, encoding: "utf8", maxBuffer: 1 << 28 });
  if (!stages.has(2)) {
    if (file === "package-lock.json") {
      git(["rm", "-q", "-f", "--", file]);
      return { file, how: "removed: the fork uses pnpm-lock.yaml" };
    }
    if (!stages.has(1)) return { file, open: "only upstream's side has this path (a rename met a rename): look at `git status`" };
    return { file, open: "the fork deleted it, upstream changed it: port the change, then `git rm` it", detail: [`git diff worktree/sync/moved-base worktree/sync/moved-tip -- '${file}'`] };
  }
  if (!stages.has(3)) return { file, open: "upstream deleted it, the fork changed it: `git rm` it or keep the fork's (`git add`)" };
  if (isWritten(file)) {
    git(["checkout", "--theirs", "--", file]);
    git(["add", "--", file]);
    return { file, how: "generated: upstream's until it is written again" };
  }
  if (file.endsWith(".json")) {
    let parsed = null;
    const ours = stage(2);
    try {
      parsed = [stages.has(1) ? JSON.parse(stage(1)) : undefined, JSON.parse(ours), JSON.parse(stage(3))];
    } catch {} // JSON with comments: merged as text below
    if (parsed) {
      const { value, bothChanged, removed } = mergeJson(...parsed);
      writeFileSync(full, jsonText(value, ours));
      // `pnpm run i18n` drops the translations no text asks for.
      const check = file.startsWith("locales/") ? bothChanged : [...bothChanged, ...removed];
      if (check.length) return { file, open: `${check.length} value(s) changed on both sides, the fork's kept: check them, then \`git add\``, detail: check };
      git(["add", "--", file]);
      return { file, how: "JSON, key by key" };
    }
  }
  const text = existsSync(full) ? readFileSync(full, "utf8") : "";
  if (text.includes("\0") || !/^<<<<<<< /m.test(text)) return { file, open: "not mergeable as text: take one side" };
  const result = resolveText(file, text);
  writeFileSync(full, result.text);
  const { resolved } = result;
  if (result.left) {
    const lines = result.text.split("\n");
    return { file, resolved, open: `${result.left} conflict(s)`, detail: conflictHunks(lines).map((h) => `line ${h.start + 1}: fork ${h.ours.length}, base ${h.base.length}, upstream ${h.theirs.length} lines`) };
  }
  const problem = syntaxProblem(file, result.text);
  if (problem) return { file, resolved, open: `every conflict was resolved, but the file is no valid code (${problem}): correct it, then \`git add\`` };
  git(["add", "--", file]);
  return { file, resolved, how: "hunk by hunk" };
}

const block = (sign, lines) => lines.map((l) => `${sign}${l}`).join("\n");
function logOf(settled) {
  const parts = ["# Resolved without a decision", "", "Read them: a merge of words can be right as text and wrong as code.", ""];
  for (const how of ["words", "side", "import"]) {
    for (const s of settled) {
      for (const r of (s.resolved ?? []).filter((x) => x.how === how)) {
        parts.push(`## ${s.file} [${how}]`, "", "```", "--- base", block("  ", r.base), "--- fork", block("  ", r.ours), "--- upstream", block("  ", r.theirs), "=== result", block("  ", r.result), "```", "");
      }
    }
  }
  return parts.join("\n");
}

// The items of the port list that need a hand, each under one area: that of the fork file it is ported in.
const HAND = new Set(["rewritten", "moved", "new-in-split-file", "gone", "converted-class"]);
export function areaOfItem(item) {
  // The other two are ported where upstream's lines arrive: their `to` and hints name where to look.
  const [to = ""] = ["rewritten", "moved"].includes(item.category) ? String(item.to ?? "").split(", ") : [];
  return areaOf(to || item.forkFile || item.file);
}

function writePackets(out, { report, settled }) {
  const areas = new Map();
  const area = (name) => areas.get(name) ?? areas.set(name, { files: [], items: [] }).get(name);
  for (const s of settled) if (s.open) area(areaOf(s.file)).files.push(s);
  for (const item of report.items) if (HAND.has(item.category)) area(areaOfItem(item)).items.push(item);
  mkdirSync(path.join(out, "packets"), { recursive: true });
  const rows = [];
  for (const [name, { files, items }] of areas) {
    const counts = Object.fromEntries(Object.keys(report.counts).map((c) => [c, 0]));
    for (const item of items) counts[item.category]++;
    const text = [`# ${name}`, "", "## Open files", ""];
    if (!files.length) text.push("None.", "");
    for (const f of files) text.push(`- \`${f.file}\`: ${f.open}`, ...(f.detail ?? []).slice(0, 80).map((d) => `  - ${d}`), ...((f.detail ?? []).length > 80 ? [`  - … ${f.detail.length - 80} more`] : []));
    text.push("", items.length ? render({ ...report, counts, items }, { skipAuto: true }) : "No items of the port list.\n");
    writeFileSync(path.join(out, "packets", `${name}.md`), text.join("\n"));
    rows.push({ name, files: files.length, items: items.length, size: text.join("\n").split("\n").length });
  }
  rows.sort((a, b) => b.size - a.size);
  return rows;
}

// Writes the merge into the checkout. Returns { out, settled, rows }.
export function start({ cwd, ref, base, tip, movedBase, movedTip, report, out }) {
  const git = gitIn(cwd);
  const state = stateFile(git, cwd);
  if (existsSync(state)) throw new Error(`a merge is already started here (${state}): --finish it, or \`git reset --hard\` and remove that file`);
  if (git(["status", "--porcelain", "--untracked-files=no"])) throw new Error("the working tree has uncommitted changes");
  const fork = git(["rev-parse", "HEAD"]);
  out = path.resolve(out ?? path.join(tmpdir(), `sync-${tip.slice(0, 8)}`));
  if (existsSync(path.join(out, "packets"))) throw new Error(`${out} has the packets of an earlier start: remove it or pass --out`);
  // Named, so git keeps them and commands can use them.
  for (const [name, sha] of [["fork", fork], ["moved-base", movedBase], ["moved-tip", movedTip]]) git(["update-ref", `${REFS}/${name}`, sha]);
  writeFileSync(state, JSON.stringify({ ref, base, tip, movedBase, movedTip, fork, out, count: report.commits }, null, 2));
  try {
    git(["-c", "merge.conflictStyle=diff3", "merge-recursive", movedBase, "--", "HEAD", movedTip], { stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    if (e.status !== 1) throw new Error(`git merge-recursive failed:\n${e.stdout ?? ""}${e.stderr ?? ""}`);
  }
  const unmerged = new Map(); // path → its index stages
  for (const entry of list(git(["ls-files", "-u", "-z"]))) {
    const [meta, file] = entry.split("\t");
    if (!unmerged.has(file)) unmerged.set(file, new Set());
    unmerged.get(file).add(Number(meta.split(" ")[2]));
  }
  const settled = [...unmerged].map(([file, stages]) => settle(file, stages, { cwd, git }));
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, "port-list.md"), render(report));
  writeFileSync(path.join(out, "resolved.md"), logOf(settled));
  const rows = writePackets(out, { report, settled });
  const open = settled.filter((s) => s.open);
  const generated = settled.filter((s) => s.how?.startsWith("generated")).map((s) => s.file);
  writeFileSync(
    path.join(out, "README.md"),
    [
      `# Merge of ${ref} (${tip.slice(0, 8)}), ${report.commits} commits`,
      "",
      `${settled.length} conflicted files: ${settled.length - open.length} resolved and staged, ${open.length} open.`,
      "",
      "| Packet | Open files | Port list items | Lines |",
      "|---|---|---|---|",
      ...rows.map((r) => `| packets/${r.name}.md | ${r.files} | ${r.items} | ${r.size} |`),
      "",
      ...(generated.length ? ["Generated files that hold upstream's version until `pnpm run i18n` and `pnpm run regen --all` ran:", "", ...generated.map((f) => `- ${f}`), ""] : []),
    ].join("\n"),
  );
  return { out, settled, rows };
}

// Commits the merge that start() began. Returns { commit, tip }.
export function finish({ cwd, notes }) {
  const git = gitIn(cwd);
  const file = stateFile(git, cwd);
  if (!existsSync(file)) throw new Error("no merge is started here (sync-upstream.mjs --start)");
  const state = JSON.parse(readFileSync(file, "utf8"));
  const some = (paths) => `${paths.slice(0, 20).join("\n  ")}${paths.length > 20 ? `\n  … ${paths.length - 20} more` : ""}`;
  if (!notes?.trim()) throw new Error("the notes are empty: write one line per conflict (path: cause; what you did)");
  if (git(["rev-parse", "HEAD"]) !== state.fork) throw new Error(`HEAD is not ${state.fork.slice(0, 8)} any more, where the merge was started`);
  const open = [...new Set(list(git(["ls-files", "-u", "-z"])).map((l) => l.split("\t")[1]))];
  if (open.length) throw new Error(`${open.length} file(s) are not resolved (git add or git rm each):\n  ${some(open)}`);
  const unstaged = list(git(["diff", "--name-only", "-z"]));
  if (unstaged.length) throw new Error(`${unstaged.length} file(s) have changes that are not staged:\n  ${some(unstaged)}`);
  const untracked = list(git(["ls-files", "--others", "--exclude-standard", "-z"]));
  if (untracked.length) throw new Error(`${untracked.length} new file(s) are not staged (add or remove them):\n  ${some(untracked)}`);
  const tree = git(["write-tree"]);
  let markers = "";
  try {
    markers = git(["grep", "-nE", "^(<<<<<<<|>>>>>>>)( |$)", tree]);
  } catch (e) {
    if (e.status !== 1) throw e; // git grep exits 1 for no match
  }
  if (markers) throw new Error(`conflict markers in the files to commit:\n  ${some(markers.split("\n").map((l) => l.slice(tree.length + 1)))}`);
  const commit = git(["commit-tree", tree, "-p", state.fork, "-p", state.tip, "-F", "-"], { input: mergeMessage({ ...state, notes }) });
  // The checkout and the index are this commit's already.
  git(["update-ref", "-m", `sync-upstream: merge ${state.tip.slice(0, 8)}`, "HEAD", commit, state.fork]);
  moveMirror({ cwd, ...state });
  for (const name of ["fork", "moved-base", "moved-tip"]) git(["update-ref", "-d", `${REFS}/${name}`]);
  rmSync(file);
  return { commit, tip: state.tip };
}
