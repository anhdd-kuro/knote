// The page tree of an export ZIP from its names (modules/import-export/zip-import.ts, and the
// import wizard's preview in modules/import-export/import-wizard.ts): a folder named like a
// page holds what is below that page.
//
// Notion writes "Title <32 hex digits>.html" for every page. Its folder was
// named the same, id included; since 2026 the folder is only "Title"
// (#1719): "DB Projets <id>.csv" with its records in "DB Projets/". Two
// pages of the same title beside each other then share one folder.
export const NOTION_ID = /\s+([0-9a-f]{32})$/i;
export const notionIdOf = (key: string) => NOTION_ID.exec(baseOf(key))?.[1].toLowerCase();

const baseOf = (key: string) => key.slice(key.lastIndexOf("/") + 1);
export const folderOf = (key: string) => (key.includes("/") ? key.slice(0, key.lastIndexOf("/")) : ".");
const fold = (name: string) => name.normalize("NFC").trim();

// Which pages a folder may belong to, from the keys of all pages (paths
// without extension): the one of exactly that name, else those named like
// it before their id.
export function folderPages(keys: Iterable<string>) {
  const known = new Set(keys);
  const byName = new Map<string, string[]>();
  for (const key of known) {
    if (!NOTION_ID.test(baseOf(key))) continue;
    const name = `${folderOf(key)}\u0000${fold(baseOf(key).replace(NOTION_ID, ""))}`;
    byName.set(name, [...(byName.get(name) || []), key]);
  }
  return (folder: string): string[] => (known.has(folder) ? [folder] : byName.get(`${folderOf(folder)}\u0000${fold(baseOf(folder))}`) || []);
}

// The records' pages of a database matched to the rows of its CSV, by row
// index. `ids`: Notion's ids of the rows in the order of the database's
// HTML table, used where it lists the same rows as the CSV. Otherwise by
// title; of several with the same title the one whose properties say what
// the row says (filled and empty ones), then the next in order. What matches
// no row is returned.
export type RecordPage = { key: string; title: string; properties: () => Map<string, string> };
const plain = (text: string) =>
  text
    .normalize("NFC")
    .replace(/\((?:https?:\/\/[^\s()]+|[^\s()]+\.(?:md|html?))\)/gi, "")
    .replace(/[\s,@]+/g, " ")
    .trim()
    .toLowerCase();
const propertyKeys = (header: string[], cell: (column: number) => string | undefined) => {
  const cells = header.slice(1).map((_, i) => cell(i + 1));
  const values = cells.map((value) => plain(value || ""));
  return [values.some(Boolean) && !cells.includes(undefined) ? values.join("\n") : "", ...values];
};
function rowsByProperties(header: string[], records: string[][], rows: Set<number>) {
  const unique = header.map(() => new Map<string, number | null>());
  for (const row of rows)
    propertyKeys(header, (c) => records[row][c]).forEach((key, i) => {
      if (key) unique[i].set(key, unique[i].has(key) ? null : row);
    });
  return (page: RecordPage) => {
    const properties = page.properties();
    const found = new Set(propertyKeys(header, (c) => properties.get(header[c])).map((key, i) => unique[i].get(key) ?? null));
    found.delete(null);
    return found.size === 1 ? [...found][0] : null;
  };
}
export function matchRecordPages(header: string[], records: string[][], pages: RecordPage[], table: { id: string; title: string }[] = []) {
  const matched = new Map<number, string>();
  const left = new Set(pages);
  const title = (i: number) => plain(records[i][0] || "");
  const agrees = (properties: Map<string, string>, row: number, complete = false) =>
    header.every((name, c) => !c || (properties.has(name) ? plain(properties.get(name) || "") === plain(records[row][c] || "") : !complete));
  const rowsByTitle = new Map<string, Set<number>>();
  records.forEach((_, i) => {
    const same = rowsByTitle.get(title(i));
    if (same) same.add(i);
    else rowsByTitle.set(title(i), new Set([i]));
  });
  const tableRow = new Map<RecordPage, number>();
  if (table.length === records.length && table.every((row, i) => plain(row.title) === title(i))) {
    const byId = new Map(pages.map((page) => [notionIdOf(page.key), page]));
    table.forEach((row, i) => {
      const page = byId.get(row.id);
      if (page && !tableRow.has(page)) tableRow.set(page, i);
    });
  }
  const pagesByTitle = new Map<string, RecordPage[]>();
  for (const page of left) {
    const index = tableRow.get(page);
    const name = index === undefined ? plain(page.title) : title(index);
    const same = pagesByTitle.get(name);
    if (same) same.push(page);
    else pagesByTitle.set(name, [page]);
  }
  for (const [name, same] of pagesByTitle) {
    const rows = rowsByTitle.get(name);
    if (!rows) continue;
    const placed = new Map<number, RecordPage>();
    const take = (page: RecordPage, row: number) => {
      matched.set(row, page.key);
      placed.set(row, page);
      left.delete(page);
      rows.delete(row);
    };
    const few = (pages: RecordPage[]) => pages.length + rows.size > 2 && pages.length * rows.size <= 10_000;
    const first = () => rows.values().next().value ?? 0;
    const byProperties = (page: RecordPage, own?: number) => {
      let best = first(),
        most = -Infinity,
        tied = false;
      const properties = page.properties();
      if (own !== undefined && rows.has(own) && agrees(properties, own)) return { best: own, unique: false };
      for (const row of rows) {
        let score = 0;
        for (let c = 1; c < header.length; c++) {
          const cell = plain(records[row][c] || ""),
            property = plain(properties.get(header[c]) || "");
          // Filled on one side only: against this row.
          if (!cell !== !property) score--;
          else if (cell && cell === property) score++;
        }
        if (score > most) [best, most, tied] = [row, score, false];
        else if (score === most) tied = true;
      }
      return { best, unique: most > 0 && !tied };
    };
    const takeUnique = (group: RecordPage[]) => {
      const rowOf = rowsByProperties(header, records, rows);
      for (const page of group) {
        const row = rowOf(page);
        if (row !== null && !matched.has(row)) take(page, row);
      }
    };
    const linked = same.filter((page) => tableRow.has(page));
    for (const page of linked) {
      const own = tableRow.get(page);
      if (own !== undefined && rows.has(own) && agrees(page.properties(), own, true)) take(page, own);
    }
    takeUnique(linked.filter((page) => left.has(page)));
    if (few(same) && rows.size > 1)
      for (const page of linked) {
        if (!rows.size) break;
        if (!left.has(page)) continue;
        const { best, unique } = byProperties(page, tableRow.get(page));
        if (unique) take(page, best);
      }
    for (const page of linked) {
      if (!left.has(page)) continue;
      let index = tableRow.get(page);
      while (index !== undefined && placed.has(index)) {
        const other = placed.get(index);
        index = other && tableRow.get(other);
      }
      if (index !== undefined) take(page, index);
    }
    const loose = same.filter((page) => !tableRow.has(page));
    const compare = few(loose);
    if (!compare) takeUnique(loose);
    for (const page of loose) {
      if (!rows.size) break;
      if (left.has(page)) take(page, compare ? byProperties(page).best : first());
    }
  }
  return { matched, unmatched: [...left].map((page) => page.key) };
}
