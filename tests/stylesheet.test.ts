// The global stylesheets are appended to by many changes; an unclosed rule
// silently swallows every rule after it, and a leftover merge marker breaks
// the production build. Both are caught here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import postcss from "postcss";
import { variantsWithHas, wideHas } from "./helpers/has-selectors";

for (const file of ["app/globals.css", "app/mobile-ux.css", "app/contacts.css", "app/notebook-text-style.css", "app/brand-mark.css"]) {
  test(`${file} has balanced braces and no merge markers`, () => {
    const css = readFileSync(file, "utf8");
    assert.doesNotMatch(css, /^(<<<<<<<|=======|>>>>>>>)( |$)/m, "leftover merge marker");
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, "");
    let depth = 0;
    let line = 1;
    for (const c of code) {
      if (c === "\n") line++;
      if (c === "{") depth++;
      if (c === "}") depth--;
      assert.ok(depth >= 0, `closing brace without an opening one near line ${line} (comments removed)`);
    }
    assert.equal(depth, 0, "a rule is not closed");
  });
}

// :has() whose rule makes the browser restyle everything below, or ask every
// element about its following siblings: in a document of 3,000 blocks each
// key, scroll tick and hover took 200 ms (tests/helpers/has-selectors.ts says
// which selectors do). Name the subject by a class or attribute, put :has()
// on the subject itself, or set a marker or a custom property on the element
// with :has(). The rules still there are listed in the fixture, and that list
// may only shrink.
test("no :has() rule restyles more than it names", () => {
  const FIXTURE = "tests/fixtures/has-selectors-allowlist.json";
  const found = new Set<string>();
  for (const file of globSync("{app,modules,src}/**/*.css"))
    postcss.parse(readFileSync(file, "utf8")).walkRules((rule) => {
      for (const fault of wideHas(rule.selector)) found.add(`${file}: ${fault}`);
    });
  for (const file of globSync("{app,modules,src}/**/*.{ts,tsx}"))
    for (const variant of variantsWithHas(readFileSync(file, "utf8"))) for (const fault of wideHas(variant)) found.add(`${file}: ${fault}`);
  const allowed: string[] = JSON.parse(readFileSync(FIXTURE, "utf8"));
  assert.deepEqual([...found].filter((f) => !allowed.includes(f)), [], "a subject after :has() needs a class, id or attribute");
  assert.deepEqual(allowed.filter((f) => !found.has(f)), [], `fixed or moved: take it out of ${FIXTURE}`);
});

test("the :has() check tells wide selectors from narrow ones", () => {
  const WIDE = [
    ".a:has(.b) > :not(.c)", ".a:has(.b) p", ".a:not(:has(.b)) > :first-child", ".a:is(:hover, :has(:focus)) > .b > *", "li:has(> .a) > div > :first-child",
    ".main > :has(~ .row)", ":is(.x, .y:has(.b)) h2", ".a:has(.b) :is(.c, p)", ".a:has(.b) ~ div::before", ":is(.a:has(.b) p, .c)",
  ];
  const NARROW = [
    ".a:has(.b)", ".a:has(.b) > .c", ".a:has(.b) [data-x]", ".a:has(.b) p.c", ".a:has(.b) :is(.c, .d)", "li > div > :first-child:has(+ .a)", ".a:has(~ .b)",
    ".a:has(.b, > p) #c", ".a p", '.a[title=":has(x) p"] p', ".a:has(.b) .c\\:has\\(x\\)",
  ];
  for (const selector of WIDE) assert.equal(wideHas(selector).length, 1, selector);
  for (const selector of NARROW) assert.deepEqual(wideHas(selector), [], selector);
  assert.deepEqual(variantsWithHas('"flex [&:has(input[type=radio])>p]:m-0 has-[.x]:p-1 [&_p]:m-0"'), [".x:has(input[type=radio])>p"]);
  assert.deepEqual(variantsWithHas(`cn(["a","[&:has(input[type='radio'])>p]:m-0"])`), [".x:has(input[type='radio'])>p"]);
});
