// The conflicts of an upstream sync (.claude/skills/sync-upstream): which hunks
// conflict-merge.mjs resolves by itself, how json-merge3.mjs merges by key, and
// the merge hand-merge.mjs starts and finishes, in repositories of their own.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { conflictHunks, mergeImports, resolveText } from "../.claude/skills/sync-upstream/conflict-merge.mjs";
import { areaOfItem, finish, start } from "../.claude/skills/sync-upstream/hand-merge.mjs";
import { jsonText, mergeJson } from "../.claude/skills/sync-upstream/json-merge3.mjs";

// Built here: written out they would be conflict markers of this file.
const OPEN = `${"<".repeat(7)} HEAD`;
const BASE = `${"|".repeat(7)} base`;
const MIDDLE = "=".repeat(7);
const CLOSE = `${">".repeat(7)} tip`;
const conflict = (ours: string[], base: string[], theirs: string[]) => [OPEN, ...ours, BASE, ...base, MIDDLE, ...theirs, CLOSE];
const text = (...lines: string[]) => lines.join("\n");

test("import lines take upstream's added and removed names into the fork's", () => {
  const merged = mergeImports({
    ours: ['import { errorMessage } from "@/modules/platform/error-message";', 'import { ZodError } from "zod";', 'import { old, kept } from "@/modules/shared/a";'],
    base: ['import { ZodError } from "zod";', 'import { old, kept } from "@/modules/shared/a";'],
    theirs: ['import { ZodError, z } from "zod";', 'import { kept, type Fresh } from "@/modules/shared/a";', 'import { useOnce } from "@/modules/ui/ui/use-once";'],
  });
  assert.deepEqual(merged, [
    'import { errorMessage } from "@/modules/platform/error-message";',
    'import { ZodError, z } from "zod";',
    'import { kept, type Fresh } from "@/modules/shared/a";',
    'import { useOnce } from "@/modules/ui/ui/use-once";',
  ]);
});

test("a statement over several lines, a default with names, a namespace and a bare import are read", () => {
  const merged = mergeImports({
    ours: ["import {", "  a,", "  b,", '} from "x";'],
    base: ['import { a } from "x";'],
    theirs: ['import { a } from "x";', 'import React, { useState } from "react";', 'import * as z from "zod";', 'import "./style.css";'],
  });
  assert.deepEqual(merged, ["import {", "  a,", "  b,", '} from "x";', 'import React, { useState } from "react";', 'import * as z from "zod";', 'import "./style.css";']);
});

test("a type import that became a value import is one", () => {
  const line = 'import type { Row } from "@/modules/shared/row";';
  assert.deepEqual(mergeImports({ ours: [line, 'import { x } from "x";'], base: [line], theirs: ['import { Row } from "@/modules/shared/row";'] }), ['import { Row } from "@/modules/shared/row";', 'import { x } from "x";']);
});

test("a name from two modules, or dropped upstream where the fork has it from elsewhere, is left to a person", () => {
  const from = (module: string) => `import { rows } from "${module}";`;
  assert.equal(mergeImports({ ours: [from("fork")], base: [], theirs: [from("upstream")] }), null);
  assert.equal(mergeImports({ ours: [from("fork")], base: [from("old")], theirs: [] }), null);
  // Not only imports: no answer, the words are tried.
  assert.equal(mergeImports({ ours: ["const a = 1;"], base: [], theirs: [from("x")] }), undefined);
  const file = text(...conflict([from("fork")], [], [from("upstream")]));
  assert.deepEqual(resolveText("a.ts", file), { text: file, left: 1, resolved: [] });
});

test("changes of different words in one line are both kept, of the same word they stay a conflict", () => {
  const base = ["function add(cells: Record<string, unknown>, zone?: string) {"];
  const result = resolveText("a.ts", text("top", ...conflict(['function add(cells: Row["cells"], zone?: string) {'], base, ["function add(cells: Record<string, unknown>, zone?: string, skip = false) {"]), "end"));
  assert.equal(result.text, text("top", 'function add(cells: Row["cells"], zone?: string, skip = false) {', "end"));
  assert.equal(result.left, 0);
  assert.equal(result.resolved[0].how, "words");

  const open = text(...conflict(["const max = 2;"], ["const max = 1;"], ["const max = 3;"]));
  assert.deepEqual(resolveText("a.ts", open), { text: open, left: 1, resolved: [] });
});

test("one resolved and one open conflict of a file: only the open one keeps its markers", () => {
  const open = conflict(["b = 2"], ["b = 1"], ["b = 3"]);
  const { text: merged, left } = resolveText("a.css", text(...conflict(["  a", "x"], ["a", "x"], ["a", "y"]), "between", ...open));
  assert.equal(merged, text("a", "y", "between", ...open));
  assert.equal(left, 1);
  assert.deepEqual(conflictHunks(merged.split("\n")).map((h) => [h.start, h.ours, h.base, h.theirs]), [[3, ["b = 2"], ["b = 1"], ["b = 3"]]]);
});

test("in YAML and Markdown another indentation is a change", () => {
  const hunk = conflict(["    - a"], ["  - a"], ["  - b"]);
  assert.equal(resolveText("a.yml", text(...hunk)).text, "    - b");
  assert.equal(resolveText("a.css", text(...hunk)).text, "  - b");
});

test("a conflict without its base is refused", () => {
  assert.throws(() => resolveText("a.ts", text(OPEN, "a", MIDDLE, "b", CLOSE)), /no base/);
});

test("JSON merges by key and names what both sides changed", () => {
  const { value, bothChanged, removed } = mergeJson(
    { a: "1", b: "1", gone: "1", dropped: "1", list: [1, 2] },
    { a: "2", b: "2", gone: "1", list: [1, 2, 3], own: "x" },
    { a: "1", b: "3", dropped: "2", list: [2, 4], fresh: { deep: true } },
  );
  assert.deepEqual(value, { a: "2", b: "2", list: [2, 3, 4], own: "x", dropped: "2", fresh: { deep: true } });
  assert.deepEqual(bothChanged, [".b"]);
  assert.deepEqual(removed, [".dropped (removed here, changed there)"]);
  assert.equal(jsonText({ a: 1 }, '{\n\t"b": 2\n}\n'), '{\n\t"a": 1\n}\n');
  assert.equal(jsonText({ a: 1 }, '{"b":2}'), '{"a":1}');
});

test("an item of the port list goes to the module it is ported in", () => {
  assert.equal(areaOfItem({ category: "rewritten", file: "lib/a.ts", forkFile: "modules/shared/a.ts", to: "modules/chat/a.ts, modules/calls/a.ts" }), "chat");
  assert.equal(areaOfItem({ category: "converted-class", file: "components/a.tsx", forkFile: "modules/mail/ui/a.tsx", to: "modules/ai/ui/b.tsx" }), "mail");
  assert.equal(areaOfItem({ category: "gone", file: "scripts/x.mjs", forkFile: "scripts/x.mjs" }), "scripts-files");
});

// ---------------------------------------------------------------- a merge
const folder = mkdtempSync(path.join(tmpdir(), "flowplan-hand-merge-"));
after(() => rmSync(folder, { recursive: true, force: true }));

const COUNTS = { rewritten: 1, moved: 0, "new-in-split-file": 0, unmapped: 0, gone: 0, "converted-class": 0, other: 0, auto: 0 };
type Files = Record<string, string | null>;

// A fork and an upstream that both changed `base`; upstream's commits stand for the moved ones too.
function repository(name: string, base: Files, fork: Files, upstream: Files) {
  const cwd = path.join(folder, name);
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = (files: Files, message: string) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      if (content === null) rmSync(path.join(cwd, file));
      else writeFileSync(path.join(cwd, file), content);
      git("add", "--", file);
    }
    git("commit", "-q", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "-q", "-b", "main");
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.invalid");
  const movedBase = commit(base, "base");
  git("switch", "-q", "-c", "upstream");
  const tip = commit(upstream, "upstream");
  git("switch", "-q", "main");
  const head = commit(fork, "fork");
  const item = { category: "rewritten", declaration: "rows", kind: "changed", file: "lib/rows.ts", forkFile: "modules/shared/rows.ts", to: "modules/shared/rows.ts", note: "the fork's own" };
  const report = { from: movedBase, to: tip, commits: 1, counts: COUNTS, items: [item] };
  const out = path.join(folder, `${name}-out`);
  const begin = () => start({ cwd, ref: "upstream/main", base: movedBase, tip, movedBase, movedTip: tip, report, out });
  return { cwd, git, begin, out, head, tip, movedBase, read: (file: string) => readFileSync(path.join(cwd, file), "utf8"), write: (file: string, content: string) => writeFileSync(path.join(cwd, file), content) };
}

test("a started merge stages what it resolved, lists the rest per module and commits once all is staged", () => {
  const repo = repository(
    "whole",
    { "modules/shared/rows.ts": "export const max = 1;\n", "modules/chat/a.ts": 'import { a } from "a";\nexport const x = a;\n', "locales/pt.json": '{\n  "A": "a",\n  "B": "b"\n}\n', "facts.json": '{"n":1}\n', "app/old.css": ".a { top: 0 }\n", "package-lock.json": "{}\n" },
    { "modules/shared/rows.ts": "export const max = 2;\n", "modules/chat/a.ts": 'import { a, b } from "a";\nexport const x = a + b;\n', "locales/pt.json": '{\n  "A": "fork",\n  "B": "b"\n}\n', "facts.json": '{"n":2}\n', "app/old.css": null, "package-lock.json": null },
    { "modules/shared/rows.ts": "export const max = 3;\n", "modules/chat/a.ts": 'import { a, c } from "a";\nexport const x = a;\nexport const y = c;\n', "locales/pt.json": '{\n  "A": "a",\n  "B": "upstream"\n}\n', "facts.json": '{"n":3}\n', "app/old.css": ".a { top: 1px }\n", "package-lock.json": '{"a":1}\n' },
  );
  repo.begin();
  const open = () => [...new Set(repo.git("ls-files", "-u").split("\n").filter(Boolean).map((l) => l.split("\t")[1]))];
  assert.deepEqual(open(), ["app/old.css", "modules/chat/a.ts", "modules/shared/rows.ts"]);
  assert.deepEqual(JSON.parse(repo.read("locales/pt.json")), { A: "fork", B: "upstream" });
  assert.equal(repo.read("facts.json"), '{"n":3}\n');
  assert.equal(existsSync(path.join(repo.cwd, "package-lock.json")), false);
  assert.match(readFileSync(path.join(repo.out, "README.md"), "utf8"), /6 conflicted files: 3 resolved and staged, 3 open[\s\S]*- facts\.json/);
  const packet = readFileSync(path.join(repo.out, "packets", "shared.md"), "utf8");
  assert.match(packet, /rows\.ts`: 1 conflict\(s\)\n {2}- line 1: fork 1, base 1, upstream 1 lines/);
  assert.match(packet, /note: the fork's own/);
  assert.match(readFileSync(path.join(repo.out, "packets", "app-files.md"), "utf8"), /the fork deleted it, upstream changed it/);

  assert.throws(repo.begin, /already started/);
  const land = () => finish({ cwd: repo.cwd, notes: "- modules/shared/rows.ts: both changed max; upstream's.\n" });
  assert.throws(land, /3 file\(s\) are not resolved[\s\S]*app\/old\.css/);
  repo.git("rm", "-q", "app/old.css");
  repo.git("add", "modules/shared/rows.ts", "modules/chat/a.ts");
  assert.throws(land, /conflict markers in the files to commit:\n {2}modules\/chat\/a\.ts:/);
  repo.write("modules/chat/a.ts", 'import { a, b, c } from "a";\nexport const x = a + b;\nexport const y = c;\n');
  repo.write("modules/shared/rows.ts", "export const max = 3;\n");
  assert.throws(land, /2 file\(s\) have changes that are not staged/);
  repo.git("add", "modules/shared/rows.ts", "modules/chat/a.ts");
  repo.write("modules/shared/new.ts", "export {};\n");
  assert.throws(land, /1 new file\(s\) are not staged[\s\S]*new\.ts/);
  repo.git("add", "modules/shared/new.ts");
  assert.throws(() => finish({ cwd: repo.cwd, notes: " \n" }), /notes are empty/);
  assert.equal(repo.git("rev-parse", "HEAD"), repo.head, "a refused finish commits nothing");

  const { commit } = land();
  assert.equal(repo.git("symbolic-ref", "--short", "HEAD"), "main");
  assert.equal(repo.git("rev-parse", "HEAD"), commit);
  assert.equal(repo.git("show", "-s", "--format=%P", "HEAD"), `${repo.head} ${repo.tip}`);
  assert.match(repo.git("show", "-s", "--format=%B", "HEAD"), new RegExp(`^1 upstream commits[\\s\\S]*- modules/shared/rows\\.ts: both changed max[\\s\\S]*^Upstream-Reviewed: ${repo.tip}$`, "m"));
  assert.equal(repo.git("status", "--porcelain"), "");
  assert.equal(repo.git("rev-parse", "upstream-moved^{tree}"), repo.git("rev-parse", `${repo.tip}^{tree}`));
  assert.equal(repo.git("rev-parse", "upstream-moved~1^{tree}"), repo.git("rev-parse", `${repo.movedBase}^{tree}`));
  assert.equal(repo.git("for-each-ref", "refs/worktree"), "");
  assert.throws(land, /no merge is started/);
});

test("a file whose merged text is no valid code stays open", () => {
  const lines = (first: string, last: string) => `${first}\nconst a = 1;\nconst b = 2;\nconst c = 3;\n${last}\nexport { a, b, c };\n`;
  const repo = repository(
    "twice",
    { "modules/shared/a.ts": lines("f(1, 1);", "") },
    { "modules/shared/a.ts": lines("f(2, 1);", "const live = 1;") },
    { "modules/shared/a.ts": lines("const live = 2;\nf(1, 3);", "") },
  );
  const { settled } = repo.begin();
  assert.equal(settled.length, 1);
  assert.match(settled[0].open ?? "", /"live" has already been declared/);
  assert.match(repo.git("ls-files", "-u"), /modules\/shared\/a\.ts/);
});

test("a merge is not started over uncommitted changes", () => {
  const repo = repository("dirty", { "a.ts": "1\n" }, { "a.ts": "2\n" }, { "a.ts": "3\n" });
  repo.write("a.ts", "mine\n");
  assert.throws(repo.begin, /uncommitted changes/);
  assert.equal(repo.read("a.ts"), "mine\n");
});
