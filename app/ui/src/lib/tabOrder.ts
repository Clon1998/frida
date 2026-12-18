/**
 * One tab bar for every collection (PLAN.md M25): in the "all collections" view the tabs of all
 * collections are shown together, in the order they were opened. Tabs are still stored per
 * collection; this keeps the order across collections, as keys made of folder and tab path.
 */

/** The key of tab `path` of collection `dir` (a line break can't be in either). */
export const tabKey = (dir: string, path: string) => `${dir}\n${path}`;

export function splitTabKey(key: string): { dir: string; path: string } {
  const at = key.indexOf("\n");
  return { dir: key.slice(0, at), path: key.slice(at + 1) };
}

/**
 * The keys of `order` that belong to the collections `dirs` (the open workspace's). Tabs of
 * another workspace's collections stay in memory, with their unsaved edits, so they are back
 * when that workspace is opened again; they just aren't shown meanwhile.
 */
export function inCollections(order: string[], dirs: string[]): string[] {
  const open = new Set(dirs);
  return order.filter((key) => open.has(splitTabKey(key).dir));
}

/**
 * The order after collection `dir`'s tabs changed from `prev` to `next` (tab paths in that
 * collection's order). Closed tabs leave the order; a tab that takes a closed tab's place in
 * the collection (a rename, a preview replaced by the next one) takes its place here too; other
 * new tabs go to the end, like a browser.
 */
export function nextTabOrder(
  order: string[],
  dir: string,
  prev: string[],
  next: string[],
): string[] {
  const prevSet = new Set(prev);
  const nextSet = new Set(next);
  const result = [...order];
  next.forEach((path, index) => {
    if (prevSet.has(path)) return;
    const replaced = prev[index];
    const at =
      replaced !== undefined && !nextSet.has(replaced) ? result.indexOf(tabKey(dir, replaced)) : -1;
    if (at >= 0) result[at] = tabKey(dir, path);
    else result.push(tabKey(dir, path));
  });
  const prefix = `${dir}\n`;
  const kept = result.filter(
    (key) => !key.startsWith(prefix) || nextSet.has(key.slice(prefix.length)),
  );
  // Tabs the order doesn't know yet (it only sees changes) are added at the end.
  for (const path of next) if (!kept.includes(tabKey(dir, path))) kept.push(tabKey(dir, path));
  return kept;
}

/**
 * The tab to show after closing tabs, like a browser: the first remaining tab after the closed
 * position in `before`, else the last one before it. `null` when no tab is left.
 */
export function neighbourAfterClose(before: string[], after: string[], closed: string[]) {
  const remaining = new Set(after);
  const first = before.findIndex((key) => closed.includes(key));
  if (first < 0) return null;
  const later = before.slice(first).find((key) => remaining.has(key));
  if (later) return later;
  return [...before.slice(0, first)].reverse().find((key) => remaining.has(key)) ?? null;
}

/**
 * Puts the tabs with a saved position (`ranks`, by key) back in that order after a restart.
 * Collections are restored one by one, so this runs after each: ranked tabs are sorted among the
 * places ranked tabs hold, tabs without a rank (opened meanwhile) stay where they are.
 */
export function sortByRanks(order: string[], ranks: Record<string, number>): string[] {
  const ranked = order.filter((key) => ranks[key] !== undefined);
  ranked.sort((x, y) => (ranks[x] ?? 0) - (ranks[y] ?? 0));
  let next = 0;
  return order.map((key) => (ranks[key] !== undefined ? (ranked[next++] ?? key) : key));
}
