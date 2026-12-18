import { describe, expect, it } from "vitest";
import {
  inCollections,
  neighbourAfterClose,
  nextTabOrder,
  sortByRanks,
  splitTabKey,
  tabKey,
} from "./tabOrder";

const a = (path: string) => tabKey("/a", path);
const b = (path: string) => tabKey("/a/b", path);

describe("tab order across collections", () => {
  it("shows only the tabs of the open workspace's collections, by exact folder", () => {
    const other = tabKey("/other", "o");
    const order = [a("x"), other, b("z")];
    expect(inCollections(order, ["/a", "/a/b"])).toEqual([a("x"), b("z")]);
    // "/a" doesn't match "/a/b" by prefix: tabs of "/a/b" stay hidden when only "/a" is open.
    expect(inCollections(order, ["/a"])).toEqual([a("x")]);
    expect(inCollections(order, [])).toEqual([]);
  });

  it("adds new tabs at the end, whichever collection they belong to", () => {
    let order = nextTabOrder([], "/a", [], ["x", "y"]);
    order = nextTabOrder(order, "/a/b", [], ["z"]);
    order = nextTabOrder(order, "/a", ["x", "y"], ["x", "y", "w"]);
    expect(order).toEqual([a("x"), a("y"), b("z"), a("w")]);
  });

  it("removes closed tabs of that collection only", () => {
    // "/a" is a prefix of "/a/b": the keys still keep them apart.
    const order = [a("x"), b("x"), a("y")];
    expect(nextTabOrder(order, "/a", ["x", "y"], ["y"])).toEqual([b("x"), a("y")]);
  });

  it("keeps the place of a renamed tab or a replaced preview", () => {
    const order = [a("x"), b("z"), a("y")];
    expect(nextTabOrder(order, "/a", ["x", "y"], ["renamed", "y"])).toEqual([
      a("renamed"),
      b("z"),
      a("y"),
    ]);
  });

  it("adds tabs it didn't see being opened", () => {
    expect(nextTabOrder([], "/a", ["x"], ["x"])).toEqual([a("x")]);
  });

  it("splits keys back into folder and path", () => {
    expect(splitTabKey(b("orders/get.yaml"))).toEqual({ dir: "/a/b", path: "orders/get.yaml" });
  });

  it("picks the next tab after closing, else the previous one", () => {
    const before = [a("1"), b("2"), a("3"), b("4")];
    expect(neighbourAfterClose(before, [a("1"), a("3"), b("4")], [b("2")])).toBe(a("3"));
    expect(neighbourAfterClose(before, [a("1"), b("2")], [a("3"), b("4")])).toBe(b("2"));
    expect(neighbourAfterClose(before, [], before)).toBeNull();
  });

  it("restores the saved order across collections, leaving new tabs in place", () => {
    // Restored collection by collection: /a first, then /a/b.
    const ranks = { [a("x")]: 2, [b("y")]: 0, [a("z")]: 1 };
    const order = [a("x"), a("new"), a("z"), b("y")];
    expect(sortByRanks(order, ranks)).toEqual([b("y"), a("new"), a("z"), a("x")]);
    expect(sortByRanks([a("x")], {})).toEqual([a("x")]);
  });
});
