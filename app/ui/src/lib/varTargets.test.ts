import { describe, expect, it } from "vitest";
import { editorKey, targetLabel, targetOf, updateRow } from "./varTargets";

describe("variable targets", () => {
  it("maps each source to the place that defines it", () => {
    expect(targetOf({ kind: "request" }, "/col", "orders/get.yaml")).toEqual({
      kind: "request",
      path: "orders/get.yaml",
    });
    expect(targetOf({ kind: "folder", path: "orders", name: "Orders" }, "/col", "x.yaml")).toEqual({
      kind: "folder",
      path: "orders",
      name: "Orders",
    });
    expect(targetOf({ kind: "collectionEnv", name: "dev" }, "/col", "x.yaml")).toEqual({
      kind: "env",
      scope: { kind: "collection", dir: "/col" },
      env: "dev",
    });
    expect(targetOf({ kind: "globalEnv", name: "shared" }, "/col", "x.yaml")).toEqual({
      kind: "env",
      scope: { kind: "global" },
      env: "shared",
    });
    // Not stored anywhere one could go to.
    for (const kind of ["runtime", "processEnv", "dynamic"] as const) {
      expect(targetOf({ kind }, "/col", "x.yaml")).toBeNull();
    }
    expect(targetOf(null, "/col", "x.yaml")).toBeNull();
  });

  it("names targets and their editors", () => {
    const env = { kind: "env" as const, scope: { kind: "global" as const }, env: "shared" };
    expect(targetLabel(env)).toBe("Global env shared");
    expect(targetLabel({ kind: "folder", path: "a/b", name: "B" })).toBe("Folder B");
    // The same keys the editors use for their sub-tabs.
    expect(editorKey(env, "/col")).toBe('env:{"kind":"global"}:shared');
    expect(editorKey({ kind: "collection" }, "/col")).toBe("collection:/col");
    expect(editorKey({ kind: "request", path: "get.yaml" }, "/col")).toBe("request:/col:get.yaml");
  });

  it("changes the row the resolver reads, or adds one", () => {
    const rows = [
      { name: "host", value: "old", enabled: false },
      { name: " host ", value: "a", enabled: true },
      { name: "host", value: "b", enabled: true },
    ];
    const set = (value: string) => (r: (typeof rows)[number]) => ({ ...r, value });
    const added = { name: "host", value: "new", enabled: true };
    // The first enabled row wins, so that one changes.
    expect(updateRow(rows, "host", set("x"), added).map((r) => r.value)).toEqual(["old", "x", "b"]);
    expect(updateRow(rows.slice(0, 1), "host", set("x"), added)).toEqual([rows[0], added]);
  });
});
