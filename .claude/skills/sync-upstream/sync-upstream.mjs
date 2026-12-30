#!/usr/bin/env node
// Merges an upstream ref whose sources still live in lib/ and components/
// into this tree, where they live in modules/.
//
//   node .claude/skills/sync-upstream/sync-upstream.mjs [--ref upstream/main] [--dry-run]
//   node .claude/skills/sync-upstream/sync-upstream.mjs --start [--ref upstream/main] [--out <folder>]
//   node .claude/skills/sync-upstream/sync-upstream.mjs --finish --notes <file>
//
// A plain `git merge` conflicts on every changed import line and on every
// new upstream file. Instead the same deterministic move (move.mjs with
// modules.json) is applied to both the merge base and the upstream tip in
// scratch worktrees; the three-way merge of HEAD against those two moved
// trees then only conflicts where both sides changed the same content.
//
// Exports the fork moved from one file into another (redirects.json) are
// then re-pointed in both moved trees by redirect-imports.mjs, so callers'
// import lines match HEAD as well.
//
// Before merging (also with --dry-run) it prints the port list
// (port-list.mjs): what upstream changed in code the fork moved, split or
// rewrote. After a real merge the local branch upstream-moved gets a commit
// whose tree is the moved upstream tip.
//
// Before running: add every new upstream file under lib/ or components/
// (top level), and every app/*.css that lib/ or components/ import, to
// modules.json, and every new upstream file the lint rule
// anti-slop/test-file-names rejects by name (tests/x-mock.ts) to
// renames.json – the script lists the missing ones and stops.
// Result: one merge commit with parents HEAD and the upstream ref,
// fast-forwarded onto the current branch. With conflicts nothing is changed
// and the conflicted paths are printed; --start writes that merge into the
// checkout instead, resolves what needs no decision and writes one packet per
// module for the rest; --finish commits it with the notes on the conflicts
// (hand-merge.mjs).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { forkPathOf, portList, render, upstreamCss } from "./port-list.mjs";
import { compareWarnings, renameProblems, renamesOf } from "./move.mjs";
import { finish, mergeMessage, moveMirror, start } from "./hand-merge.mjs";
import { closeScratch, movedCommit, openScratch, upstreamSources as sources } from "./moved-tree.mjs";

const argv = process.argv.slice(2);
const usage = () => {
  console.error("usage: sync-upstream.mjs [--ref <revision>] [--dry-run | --start [--out <folder>]]\n       sync-upstream.mjs --finish --notes <file>");
  process.exit(2);
};
const flags = new Set();
const values = {};
for (let i = 0; i < argv.length; i++) {
  const name = argv[i].replace(/^--/, "");
  if (["--dry-run", "--start", "--finish"].includes(argv[i])) flags.add(name);
  else if (["--ref", "--out", "--notes"].includes(argv[i]) && !values[name] && argv[i + 1] && !argv[i + 1].startsWith("-")) values[name] = argv[++i];
  else usage();
}
if (flags.size > 1 || (values.out && !flags.has("start")) || !!values.notes !== flags.has("finish") || (values.ref && flags.has("finish"))) usage();
const dry = flags.has("dry-run");
const ref = values.ref ?? "upstream/main";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const git = (args, opts = {}) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28, ...opts }).trim();
const die = (msg) => {
  console.error(`sync-upstream: ${msg}`);
  process.exit(1);
};

if (flags.has("finish")) {
  try {
    const { commit, tip } = finish({ cwd: git(["rev-parse", "--show-toplevel"]), notes: readFileSync(values.notes, "utf8") });
    console.log(`sync-upstream: ${commit.slice(0, 8)} merges ${tip.slice(0, 8)}; upstream-moved → moved ${tip.slice(0, 8)}`);
  } catch (e) {
    die(e.message);
  }
  process.exit(0);
}

if (git(["status", "--porcelain", "--untracked-files=no"])) die("the working tree has uncommitted changes");
const head = git(["rev-parse", "HEAD"]);
const branch = git(["rev-parse", "--abbrev-ref", "HEAD"]);
const tip = git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]);
const base = git(["merge-base", head, tip]);
if (base === tip) {
  console.log(`sync-upstream: ${ref} is already merged`);
  process.exit(0);
}

const assigned = JSON.parse(readFileSync(path.join(HERE, "modules.json"), "utf8"));
const renameRecord = JSON.parse(readFileSync(path.join(HERE, "renames.json"), "utf8"));
const badRenames = renameProblems(renameRecord);
if (badRenames.length) die(badRenames.join("\n"));
const renamed = renamesOf(renameRecord);
// Use the same folder rules and imported CSS detection as the port list.
// A failed classification must never be treated as a clean merge.
const importedCss = upstreamCss(tip);
const missing = new Map(); // upstream path → why it has no fork path
for (const file of [...sources(tip), ...importedCss]) {
  const why = forkPathOf(file, assigned, importedCss, renamed).unmapped;
  if (why) missing.set(file, why);
}
let report;
try {
  report = portList({ from: base, to: tip, importedCss });
} catch (e) {
  die(`the port list failed: ${e.message}`);
}
for (const item of report.items) {
  if (item.category === "unmapped" && !missing.has(item.file)) missing.set(item.file, item.note);
}
if (missing.size) die(`map these upstream paths in modules.json, move.mjs or renames.json first:\n  ${[...missing].map(([file, why]) => `${file}: ${why}`).join("\n  ")}`);
if (!flags.has("start")) console.log(render(report, { skipAuto: true })); // --start writes it to its folder

const scratch = openScratch();
const moverOut = {}; // name → stdout of move.mjs (its warnings)
// The move of one revision, as a commit in a scratch worktree (moved-tree.mjs).
const moved = (rev, name) => {
  // A failure throws: the finally below removes the scratch worktrees (die() would exit past it).
  const out = movedCommit(rev, name, scratch);
  moverOut[name] = out.moverOut;
  console.log(`sync-upstream: ${name}: ${out.redirected.trim().split("\n").pop()}`);
  for (const line of out.redirected.split("\n")) if (/(CHECK|PORT) BY HAND/.test(line)) console.log(`sync-upstream: ${name}:${line}`);
  return out.sha;
};

let code = 0;
try {
  const movedBase = moved(base, "base");
  const movedTip = moved(tip, "tip");
  // Paths the mover left as is (globs, split folders): those new at the tip are this sync's to check.
  for (const line of compareWarnings(moverOut.base, moverOut.tip)) console.log(`sync-upstream: ${line}`);
  let out;
  try {
    out = git(["merge-tree", "--write-tree", "--name-only", `--merge-base=${movedBase}`, head, movedTip]);
  } catch (e) {
    if (e.status !== 1 || !e.stdout) throw e;
    if (flags.has("start")) {
      const { out: folder, settled, rows } = start({ cwd: git(["rev-parse", "--show-toplevel"]), ref, base, tip, movedBase, movedTip, report, out: values.out });
      const open = settled.filter((x) => x.open).length;
      console.log(`sync-upstream: merge started: ${settled.length} conflicted files, ${settled.length - open} resolved and staged, ${open} open in ${rows.filter((r) => r.files).length} areas`);
      console.log(`sync-upstream: read ${folder}/README.md; when every file is staged: --finish --notes <file>`);
    } else {
      console.error(`sync-upstream: conflicts – nothing was changed.\n${e.stdout}`);
      console.error(`Run again with --start: it writes the merge into this checkout, resolves what needs no decision and lists the rest per module.\n  moved base ${movedBase}\n  moved tip  ${movedTip}`);
      code = 1;
    }
    out = null;
  }
  if (out) {
    const tree = out.split("\n")[0];
    const count = report.commits;
    console.log(`sync-upstream: ${count} upstream commits (${base.slice(0, 8)}..${tip.slice(0, 8)}) merge without conflicts`);
    if (!dry) {
      if (git(["rev-parse", "HEAD"]) !== head || git(["rev-parse", "--abbrev-ref", "HEAD"]) !== branch || git(["status", "--porcelain", "--untracked-files=no"])) {
        throw new Error("checkout changed while preparing the merge; run sync again");
      }
      const message = mergeMessage({ ref, tip, count });
      const commit = git(["commit-tree", tree, "-p", head, "-p", tip, "-m", message]);
      git(["merge", "--ff-only", commit]);
      console.log(`sync-upstream: ${commit.slice(0, 8)} – run pnpm install and the checks now`);
      moveMirror({ cwd: git(["rev-parse", "--show-toplevel"]), base, tip, movedBase, movedTip });
      console.log(`sync-upstream: upstream-moved → moved ${tip.slice(0, 8)}`);
    }
  }
} catch (e) {
  console.error(`sync-upstream: ${e.message}`);
  code = 1;
} finally {
  closeScratch(scratch);
}
process.exit(code);
