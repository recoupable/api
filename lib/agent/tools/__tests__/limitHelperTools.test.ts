import { expect, it } from "vitest";
import type { ToolSet } from "ai";
import { HELPER_LIMITS as LIMITS } from "@/lib/agent/tools/helperLimits";
import { limitHelperTools } from "@/lib/agent/tools/limitHelperTools";

const size = (value: unknown) => JSON.stringify(value).length;
const isNote = (value: { error?: string }) => /^(Not run|Ran, but)/.test(value.error ?? "");
/** Longest fixed note, for a call that did not run or whose output was dropped. */
const NOTE_MAX = 110;
const WRAPPER_MAX = 30;

/** Start a whole step in parallel, then let the calls finish in the given order. */
async function step(
  tools: ToolSet,
  release: Array<() => void>,
  count: number,
  order: (i: number, of: number) => number,
) {
  release.length = 0;
  const messages: never[] = [];
  const results = Array.from({ length: count }, (_, i) =>
    tools.bash.execute!(i as never, { messages, toolCallId: `${i}` } as never),
  );
  const started = release.length;
  for (let i = 0; i < started; i++) {
    release[order(i, started)]();
    await new Promise(resolve => setImmediate(resolve));
  }
  return { started, results: (await Promise.all(results)) as Array<{ error?: string }> };
}

const outputs = {
  "plain text": () => ({ success: true, stdout: "x".repeat(60_000) }),
  emoji: () => ({ success: true, stdout: "😀".repeat(30_000) }),
  "many small fields": () => Array.from({ length: 8_000 }, (_, i) => `"${i}`),
  "a long error": () => {
    throw new Error("e".repeat(60_000));
  },
  "just under the size of one result": () => "y".repeat(LIMITS.toolOutputChars - 3),
};
const orders = {
  "first to last": (i: number) => i,
  "last to first": (i: number, of: number) => of - 1 - i,
  "inside out": (i: number, of: number) => (i % 2 ? of - 1 - (i >> 1) : i >> 1),
};

for (const [kind, output] of Object.entries(outputs))
  it.each(Object.entries(orders))(`bounds parallel ${kind}, finishing %s`, async (_, order) => {
    const release: Array<() => void> = [];
    const execute = () => new Promise<void>(resolve => release.push(resolve)).then<unknown>(output);
    const tools = limitHelperTools({ bash: { execute } } as never) as ToolSet;
    let total = 0;
    let shortened = 0;
    const notes: number[] = [];
    for (let n = 0; n < 3; n++) {
      const { started, results } = await step(tools, release, 20, order);
      expect(n === 0 ? [8] : [0, 8]).toContain(started);
      for (const result of results) {
        if (isNote(result)) notes.push(size(result));
        else {
          total += size(result);
          if (size(result) > WRAPPER_MAX && /"truncated":true/.test(JSON.stringify(result)))
            shortened++;
          expect(size(result)).toBeLessThanOrEqual(LIMITS.toolOutputChars + WRAPPER_MAX);
        }
      }
    }
    // The limit is really reached, and only by the fixed marker for shortened results.
    expect(total).toBeGreaterThan(LIMITS.toolOutputCharsTotal / 3);
    expect(total).toBeLessThanOrEqual(LIMITS.toolOutputCharsTotal + shortened * WRAPPER_MAX);
    expect(notes.length).toBeGreaterThan(36);
    expect(Math.max(...notes)).toBeLessThanOrEqual(NOTE_MAX);
  });
