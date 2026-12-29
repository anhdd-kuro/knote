// Three-way merge of a conflicted JSON file (translations, rewrites.json,
// modules.json, redirects.json, upstream-tests.json) from the index stages
// :1: :2: :3:. Objects merge key by key, arrays entry by entry (an entry
// removed on one side goes, an entry added on either side stays). A value
// both sides changed, or one changed and the other removed, is listed:
// resolve those by hand. conflict-merge.mjs uses the same merge.
//
//   node .claude/skills/sync-upstream/json-merge3.mjs <file>
import { execFileSync } from "node:child_process";
import { realpathSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const key = (value) => JSON.stringify(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

function counts(list) {
  const result = new Map();
  for (const entry of list) result.set(key(entry), (result.get(key(entry)) ?? 0) + 1);
  return result;
}

function mergeLists(baseList, ourList, theirList) {
  const baseCounts = counts(baseList);
  const theirCounts = counts(theirList);
  const ourCounts = counts(ourList);
  const removedByThem = new Map();
  for (const [k, n] of baseCounts) {
    const gone = n - (theirCounts.get(k) ?? 0);
    if (gone > 0) removedByThem.set(k, gone);
  }
  const merged = [];
  for (const entry of ourList) {
    const left = removedByThem.get(key(entry)) ?? 0;
    if (left > 0) removedByThem.set(key(entry), left - 1);
    else merged.push(entry);
  }
  const addedByThem = new Map();
  for (const [k, n] of theirCounts) {
    const inBase = baseCounts.get(k) ?? 0;
    const addedByUs = Math.max(0, (ourCounts.get(k) ?? 0) - inBase);
    const extra = n - inBase - addedByUs;
    if (extra > 0) addedByThem.set(k, extra);
  }
  for (const entry of theirList) {
    const left = addedByThem.get(key(entry)) ?? 0;
    if (left > 0) {
      merged.push(entry);
      addedByThem.set(key(entry), left - 1);
    }
  }
  return merged;
}

// { value, bothChanged, removed }: bothChanged names each value the two sides
// changed differently (`value` has ours), removed each that one side changed
// and the other removed (`value` keeps it).
export function mergeJson(base, ours, theirs) {
  const bothChanged = [];
  const removed = [];
  const own = (value, k) => (isObject(value) && Object.hasOwn(value, k) ? value[k] : undefined);
  const merge = (baseValue, ourValue, theirValue, path) => {
    if (key(ourValue) === key(theirValue)) return ourValue;
    if (key(baseValue) === key(ourValue)) return theirValue;
    if (key(baseValue) === key(theirValue)) return ourValue;
    if (Array.isArray(ourValue) && Array.isArray(theirValue)) return mergeLists(Array.isArray(baseValue) ? baseValue : [], ourValue, theirValue);
    if (isObject(ourValue) && isObject(theirValue)) {
      const entries = [];
      for (const k of new Set([...Object.keys(ourValue), ...Object.keys(theirValue)])) {
        const value = merge(own(baseValue, k), own(ourValue, k), own(theirValue, k), `${path}.${k}`);
        if (value !== undefined) entries.push([k, value]);
      }
      return Object.fromEntries(entries);
    }
    if (ourValue === undefined) removed.push(`${path} (removed here, changed there)`);
    else if (theirValue === undefined) removed.push(`${path} (changed here, removed there)`);
    else bothChanged.push(path);
    return ourValue === undefined ? theirValue : ourValue;
  };
  return { value: merge(base, ours, theirs, ""), bothChanged, removed };
}

// The text of `value` indented as `like` is, with its final newline or none.
export function jsonText(value, like) {
  const indent = like.match(/^[[{]\r?\n([ \t]+)/)?.[1] ?? (/^[[{]\r?\n/.test(like) ? 2 : 0);
  return JSON.stringify(value, null, indent) + (like.endsWith("\n") ? "\n" : "");
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const file = process.argv[2];
  if (!file) {
    console.error("usage: node .claude/skills/sync-upstream/json-merge3.mjs <conflicted json file>");
    process.exit(2);
  }
  const [base, ours, theirs] = [1, 2, 3].map((n) => execFileSync("git", ["show", `:${n}:${file}`], { maxBuffer: 1 << 30, encoding: "utf8" }));
  const { value, bothChanged, removed } = mergeJson(JSON.parse(base), JSON.parse(ours), JSON.parse(theirs));
  writeFileSync(file, jsonText(value, ours));
  console.log(`${file}: ${bothChanged.length} value(s) changed on both sides, ours kept; ${removed.length} changed on one side and removed on the other, kept`);
  for (const path of [...bothChanged, ...removed]) console.log(`  ${path}`);
}
