// A second reporter for node --test in CI: how long each test file took, its
// start included, as lines "test-time <kind> <seconds> <file>" at the end
// (TEST_KIND: unit or db). scripts/test-split.mjs learns from them.
import { relative, sep } from "node:path";

// The bundled and tsx runs must contribute to the same source-file weights.
function sourceFile(file) {
  return relative(process.cwd(), file).split(sep).join("/").replace(/^\.test-bundle\/(tests\/.*)\.mjs$/, "$1.ts");
}

export default async function* times(source) {
  const lines = [];
  for await (const { type, data } of source)
    if (type === "test:summary" && data.file) lines.push(`test-time ${process.env.TEST_KIND} ${(data.duration_ms / 1000).toFixed(1)} ${sourceFile(data.file)}\n`);
  yield* lines.sort();
}
