import { z } from "zod";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// @ts-ignore – plain JavaScript module
import { KNOWN_FILE, findings, fresh, readKnown, shrunk } from "../scripts/lint-hooks.mjs";

// React's rules for hooks (npm run lint, scripts/lint-hooks.mjs).

const warnings = z.array(z.object({ file: z.string(), rule: z.string(), line: z.number(), message: z.string() }));

test("no new warnings of React's rules for hooks", () => {
  const added = warnings.parse(fresh(findings(), readKnown()));
  assert.deepEqual(
    added.map((f) => `${f.file}:${f.line} ${f.rule}: ${f.message}`),
    [],
    `Name the value in the list of dependencies, or say above it why not (// eslint-disable-next-line react-hooks/exhaustive-deps -- <why>). ${KNOWN_FILE} may only shrink.`,
  );
});

test("the linter sees a forgotten dependency and a hook in a condition, and heeds a comment", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lint-hooks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "src"));
  const effect = (comment: string) => `import { useEffect } from "react";\nexport function A({ id }: { id: string }) {\n  useEffect(() => {\n    console.log(id);${comment}\n  }, []);\n  return null;\n}\n`;
  writeFileSync(join(dir, "src/deps.tsx"), effect(""));
  writeFileSync(join(dir, "src/meant.tsx"), effect("\n    // eslint-disable-next-line react-hooks/exhaustive-deps -- once"));
  writeFileSync(join(dir, "src/order.tsx"), `import { useState } from "react";\nexport function B({ on }: { on: boolean }) {\n  if (on) useState(0);\n  return null;\n}\n`);
  writeFileSync(
    join(dir, "src/counter.tsx"),
    `import { useEffect, useRef } from "react";\nexport function C() {\n  const asked = useRef(0);\n  useEffect(() => () => void asked.current++, []);\n  return null;\n}\n`,
  );
  // A function of the server that only happens to be called "use".
  writeFileSync(join(dir, "src/server.ts"), "const use = (id: string) => id;\nexport function scan(ids: string[]) {\n  for (const id of ids) if (id) use(id);\n}\n");
  assert.deepEqual(
    warnings.parse(findings(["src"], dir)).map((f) => [f.file, f.rule, f.line]),
    [
      ["src/deps.tsx", "exhaustive-deps", 5],
      ["src/order.tsx", "rules-of-hooks", 3],
    ],
  );
  assert.throws(() => findings(["gone"], dir), /no files|did not run/);
});

test("effect events stay inside subscription and layout callbacks", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "lint-effects-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "modules/ui/ui"), { recursive: true });
  writeFileSync(
    join(dir, "modules/ui/ui/check.tsx"),
    `import { useEffectEvent } from "react";
import { useLayoutSync, useSubscription } from "./effects";
export function Panel({ open }: { open: boolean }) {
  const update = useEffectEvent(() => console.log("更新"));
  useSubscription(() => {
    const listener = () => update();
    window.addEventListener("resize", listener);
    return () => window.removeEventListener("resize", listener);
  }, []);
  useLayoutSync(() => update(), []); update();
  if (open) useLayoutSync(() => update(), []);
  return <button onClick={() => update()} />;
}
export function Outer() {
  const parent = useEffectEvent(() => {});
  function Inner() {
    useLayoutSync(() => parent(), []);
    return null;
  }
  return <Inner />;
}
`,
  );
  writeFileSync(
    join(dir, "modules/ui/ui/other.tsx"),
    `import { useEffectEvent } from "react";
import { useSubscription } from "another-package";
export function Other() {
  const call = useEffectEvent(() => {});
  useSubscription(() => call(), []);
  return null;
}
`,
  );
  assert.deepEqual(
    warnings.parse(findings(["modules"], dir)).map(({ file, line, rule }) => [file, line, rule]),
    [
      ["modules/ui/ui/check.tsx", 10, "rules-of-hooks"],
      ["modules/ui/ui/check.tsx", 11, "rules-of-hooks"],
      ["modules/ui/ui/check.tsx", 12, "rules-of-hooks"],
      ["modules/ui/ui/check.tsx", 17, "rules-of-hooks"],
      ["modules/ui/ui/other.tsx", 5, "rules-of-hooks"],
    ],
  );
});

test("the list of known warnings only shrinks", () => {
  const at = (file: string, n: number, rule = "exhaustive-deps") => Array.from({ length: n }, (_, i) => ({ file, rule, line: i + 1, message: "" }));
  const known = { "a.tsx": { "exhaustive-deps": 2 }, "b.tsx": { "exhaustive-deps": 1 }, "c.tsx": { "exhaustive-deps": 1 } };
  const list = [...at("a.tsx", 1), ...at("b.tsx", 3), ...at("d.tsx", 1)];
  assert.deepEqual(shrunk(list, known), { "a.tsx": { "exhaustive-deps": 1 }, "b.tsx": { "exhaustive-deps": 1 } });
  assert.deepEqual(
    warnings.parse(fresh(list, known)).map((f) => `${f.file}:${f.line}`),
    ["b.tsx:1", "b.tsx:2", "b.tsx:3", "d.tsx:1"],
    "one more than known, and a file that had none",
  );
  assert.deepEqual(fresh(at("a.tsx", 2), known), []);
});
