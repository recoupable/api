import { describe, expect, it } from "vitest";
import { groupIndependentArtistNames } from "../groupIndependentArtistNames";

describe("groupIndependentArtistNames", () => {
  it("keeps unrelated names in one group, in order", () => {
    expect(groupIndependentArtistNames(["B", "A", "C"])).toEqual([["B", "A", "C"]]);
    expect(groupIndependentArtistNames([])).toEqual([]);
  });

  it.each([
    ["ABBA", "Abba"],
    ["ΟΔΟΣ", "οδοσ"],
    ["İzel", "izel"],
    ["GROẞ", "groß"],
    ["Beyoncé", "BEYONCE\u0301"],
  ])("resolves %s before its case variant %s", (first, second) => {
    expect(groupIndependentArtistNames([first, "X", second, "Y"])).toEqual([
      [first, "X"],
      [second, "Y"],
    ]);
  });

  it.each(["A%", "A_B", "*NSYNC", "AC\\DC"])("isolates the ilike pattern %s", pattern => {
    expect(groupIndependentArtistNames(["X", "Y", pattern, "Z"])).toEqual([
      ["X", "Y"],
      [pattern],
      ["Z"],
    ]);
    expect(groupIndependentArtistNames([pattern])).toEqual([[pattern]]);
  });
});
