import type { EnvScope, VarSource } from "@/bindings";

/**
 * A place where a variable is defined and can be changed: the request's vars, a folder's or
 * the collection's vars, or an environment (PLAN.md §5.4 "Edit" jump, M27).
 */
export type VarTarget =
  | { kind: "request"; path: string }
  | { kind: "folder"; path: string; name: string }
  | { kind: "collection" }
  | { kind: "env"; scope: EnvScope; env: string };

/**
 * Where a variable from `source` is defined, for a request or folder/collection tab at
 * `path`. `null` for values that aren't stored anywhere: set by a script, read from the OS
 * environment, generated (`$uuid`), or not defined at all.
 */
export function targetOf(source: VarSource | null, dir: string, path: string): VarTarget | null {
  switch (source?.kind) {
    case "request":
      return { kind: "request", path };
    case "folder":
      return { kind: "folder", path: source.path, name: source.name };
    case "collection":
      return { kind: "collection" };
    case "collectionEnv":
      return { kind: "env", scope: { kind: "collection", dir }, env: source.name };
    case "globalEnv":
      return { kind: "env", scope: { kind: "global" }, env: source.name };
    default:
      return null;
  }
}

/** e.g. "Collection env dev", for buttons and menus. */
export function targetLabel(target: VarTarget): string {
  switch (target.kind) {
    case "request":
      return "Request";
    case "folder":
      return `Folder ${target.name}`;
    case "collection":
      return "Collection";
    case "env":
      return `${target.scope.kind === "global" ? "Global" : "Collection"} env ${target.env}`;
  }
}

export const sameTarget = (a: VarTarget, b: VarTarget) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The key under which the editor of `target` keeps its open sub-tab (see `useSubTab`), which
 * also names it for highlighting a row there.
 */
export function editorKey(target: VarTarget, dir: string): string {
  switch (target.kind) {
    case "request":
      return `request:${dir}:${target.path}`;
    case "folder":
      return `folder:${dir}:${target.path}`;
    case "collection":
      return `collection:${dir}`;
    case "env":
      return `env:${JSON.stringify(target.scope)}:${target.env}`;
  }
}

/**
 * `rows` with the row that defines `name` changed by `update`: the first enabled one, as the
 * resolver reads it. Without one, `added` is appended.
 */
export function updateRow<R extends { name: string; enabled: boolean }>(
  rows: R[],
  name: string,
  update: (row: R) => R,
  added: R,
): R[] {
  const index = rows.findIndex((r) => r.enabled && r.name.trim() === name);
  if (index < 0) return [...rows, added];
  return rows.map((r, i) => (i === index ? update(r) : r));
}
