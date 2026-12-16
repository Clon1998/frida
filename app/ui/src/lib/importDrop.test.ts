import { describe, expect, it } from "vitest";
import { dropKindOf } from "./importDrop";

describe("dropKindOf", () => {
  it("tells imports apart by their name", () => {
    expect(dropKindOf("/Users/me/petstore.yaml")).toBe("openapi");
    expect(dropKindOf("C:\\specs\\API.JSON")).toBe("openapi");
    expect(dropKindOf("/Users/me/orders.frida.zip")).toBe("archive");
    expect(dropKindOf("/Users/me/bruno/orders-api")).toBe("bruno");
    expect(dropKindOf("/Users/me/bruno/orders-api/")).toBe("bruno");
    expect(dropKindOf("/Users/me/.hidden")).toBe("bruno");
    expect(dropKindOf("/Users/me/notes.txt")).toBeNull();
  });
});
