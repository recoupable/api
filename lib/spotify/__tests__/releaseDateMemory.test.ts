import { beforeEach, describe, expect, it } from "vitest";

import { releaseDateMemory } from "../releaseDateMemory";

describe("releaseDateMemory", () => {
  beforeEach(() => releaseDateMemory.clear());

  it("drops the oldest album once full, so it cannot grow without limit", () => {
    for (let index = 0; index <= 50_000; index++) releaseDateMemory.set(`a${index}`, "2020");

    expect(releaseDateMemory.get("a0")).toBeUndefined();
    expect(releaseDateMemory.get("a1")).toBe("2020");
    expect(releaseDateMemory.get("a50000")).toBe("2020");
  });
});
