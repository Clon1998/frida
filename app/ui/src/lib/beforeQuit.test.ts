import { describe, expect, it } from "vitest";
import { beforeQuit, runBeforeQuit } from "./beforeQuit";

describe("beforeQuit", () => {
  it("runs every registered task, also when one fails, and not after removal", async () => {
    const ran: string[] = [];
    const removeA = beforeQuit(async () => {
      ran.push("a");
    });
    const removeFailing = beforeQuit(() => Promise.reject(new Error("disk full")));
    const removeB = beforeQuit(async () => {
      ran.push("b");
    });
    await runBeforeQuit();
    expect(ran).toEqual(["a", "b"]);

    removeA();
    removeFailing();
    await runBeforeQuit();
    expect(ran).toEqual(["a", "b", "b"]);
    removeB();
  });
});
