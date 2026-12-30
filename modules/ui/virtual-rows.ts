// The arithmetic of a table that draws only the rows near the visible part
// (#1417, modules/ui/ui/virtual-rows.tsx): where each row starts, which rows
// lie in a stretch of the list, and the runs of rows to draw (the window
// plus rows kept for another reason: focused, edited, open).

/** Tops of the rows: `offsets[i]` is where row i starts, `offsets[count]` the height of the whole list. */
export function rowOffsets(count: number, heightAt: (index: number) => number) {
  const offsets = new Float64Array(count + 1);
  for (let i = 0; i < count; i++) offsets[i + 1] = offsets[i] + heightAt(i);
  return offsets;
}

/** The last row starting at or above `y` (0 above the list). */
export function rowAt(offsets: Float64Array, y: number) {
  let low = 0,
    high = offsets.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (offsets[mid] <= y) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * The rows that reach into [from, to) (list coordinates), as [start, end).
 * The start is even, so stripes (`nth-child(even of …)`) keep their colour
 * while the window moves. Empty (start = end) when the stretch misses the
 * list.
 */
export function rowRange(offsets: Float64Array, from: number, to: number) {
  const count = offsets.length - 1;
  if (count <= 0 || to <= 0 || from >= offsets[count] || to <= from) return { start: 0, end: 0 };
  let start = Math.min(count - 1, rowAt(offsets, Math.max(0, from)));
  start -= start % 2;
  // Rows starting before `to`.
  const last = rowAt(offsets, to);
  const end = Math.min(count, offsets[last] < to ? last + 1 : last);
  return { start, end: Math.max(start, end) };
}

export function nextWindow(offsets: Float64Array, now: { start: number; end: number }, from: number, to: number, margin: number) {
  const around = (space: number) => rowRange(offsets, from - space, to + space);
  const near = around(margin / 2);
  const wanted = around(margin);
  const far = around(margin * 1.5);
  const covered = near.start === near.end || (now.start <= near.start && now.end >= near.end);
  const stays = covered && now.start >= far.start && now.end <= far.end;
  return { next: stays ? { start: now.start, end: now.end } : wanted, end: wanted.end };
}

/**
 * The runs of rows to draw: the window [start, end) and the kept rows,
 * sorted and merged, each as [from, to). Each run is of whole pairs, so a
 * kept row above the window does not turn its stripes around.
 */
export function rowRuns(start: number, end: number, kept: number[], count: number): [number, number][] {
  const runs: [number, number][] = [];
  const add = (from: number, to: number) => {
    from = Math.max(0, from - (from % 2));
    to = Math.min(count, to + (to % 2));
    if (to > from) runs.push([from, to]);
  };
  add(start, end);
  for (const i of kept) add(i, i + 1);
  runs.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && run[0] <= last[1]) last[1] = Math.max(last[1], run[1]);
    else merged.push([run[0], run[1]]);
  }
  return merged;
}

export function rowInPlace(before: string[], after: string[], key: string | null) {
  const was = new Map(before.map((k, i) => [k, i]));
  const stays = new Set<string>();
  let last = -1;
  for (const k of after) {
    const i = was.get(k) ?? -1;
    if (i <= last) continue;
    stays.add(k);
    last = i;
  }
  for (let i = key === null ? -1 : (was.get(key) ?? -1); i >= 0; i--) if (stays.has(before[i])) return before[i];
  return null;
}

export const cutAtEnd = (now: number, end: number, meant: number) => (now >= end - 1 ? Math.max(0, meant - now) : 0);
