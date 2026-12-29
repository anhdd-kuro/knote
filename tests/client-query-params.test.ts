// What the interface asks the server for names its parameters as the server
// reads them (modules/api/openapi.ts): a wrong name is a refusal nobody sees where
// the answer only fills a list (the workflow editor's tags stayed empty).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { z } from "zod";

process.env.APP_URL = "https://flowplan.example.test";
const { openApiDocument } = await import("../modules/api/openapi");

const operation = z.object({ parameters: z.array(z.object({ name: z.string().optional(), in: z.string().optional() })).optional() });
const paths = z.record(z.string(), z.record(z.string(), operation)).parse(openApiDocument().paths);
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = `${dir}/${name}`;
    return statSync(path).isDirectory() ? walk(path) : /\.tsx?$/.test(path) ? [path] : [];
  });

test("the interface's requests use the query parameters the API documents", () => {
  const specs = Object.entries(paths).map(([path, item]) => ({
    // A placeholder of the path only for a value of the request's: a fixed
    // word there is another route, one the API does not document.
    match: new RegExp(`^${path.replace(/\{[^}]+\}/g, "~")}$`),
    names: new Set(Object.values(item).flatMap((op) => (op.parameters || []).filter((p) => p.in === "query").map((p) => p.name))),
  }));
  // Not read by the server: they only make the address another one.
  const ignored = new Set(["v", "download"]);
  let checked = 0;
  const wrong: string[] = [];
  for (const file of walk("modules")) {
    // `/api/…?name=…&name=…`, values in ${…} left out.
    for (const [, path, query] of readFileSync(file, "utf8").replace(/\$\{[^{}]*\}/g, "~").matchAll(/["`](\/api\/[^"`?\s]*)\?([^"`\s]*)["`]/g)) {
      const spec = specs.find((s) => s.match.test(path));
      if (!spec) continue;
      for (const [, name] of query.matchAll(/(?:^|&)([A-Za-z]+)=/g)) {
        checked++;
        if (!spec.names.has(name) && !ignored.has(name)) wrong.push(`${file}: ${path}?${name}=`);
      }
    }
  }
  assert.ok(checked > 60, `${checked} parameters checked`);
  assert.deepEqual(wrong, []);
});
