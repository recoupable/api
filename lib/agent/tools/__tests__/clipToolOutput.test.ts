import { expect, it } from "vitest";
import { clipToolOutput } from "@/lib/agent/tools/clipToolOutput";

const size = (value: unknown) => JSON.stringify(value).length;

it("returns a result that fits unchanged", () => {
  const output = { success: true, stdout: "ok" };
  expect(clipToolOutput(output, 1_000)).toBe(output);
  expect(clipToolOutput(undefined, 1_000)).toBeUndefined();
});

it("cuts the longest text and keeps the other fields", () => {
  const output = { success: true, path: "a.ts", content: "x".repeat(5_000) };
  const clipped = clipToolOutput(output, 1_000) as typeof output;
  expect(clipped).toMatchObject({ success: true, path: "a.ts", truncated: true });
  expect(clipped.content.length).toBeGreaterThan(800);
  expect(size(clipped)).toBeLessThanOrEqual(1_030);
});

it.each([
  { files: Array.from({ length: 500 }, (_, i) => ({ path: `"${i}"` })) },
  { a: "x".repeat(900), b: "y".repeat(900), c: "z".repeat(900) },
  { stdout: "\u0000".repeat(3_000) },
  { stdout: "😀".repeat(1_000) },
  "\\".repeat(5_000),
])("always fits, and stays valid text (%#)", output => {
  for (const max of [0, 1, 29, 31, 100, 999, 1_000]) {
    const clipped = clipToolOutput(output, max);
    expect(size(clipped)).toBeLessThanOrEqual(max + 30);
    expect(JSON.stringify(clipped)).not.toMatch(/\\ud[89a-f]/i);
  }
});
