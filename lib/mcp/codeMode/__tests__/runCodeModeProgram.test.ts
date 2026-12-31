import { describe, expect, it, vi } from "vitest";
import { runCodeModeProgram } from "../runCodeModeProgram";

describe("code mode WebAssembly runner", () => {
  it("composes async broker calls and preserves separate Unicode and literal content", async () => {
    const text = "‘A’\nC:\\mixes\t`midnight`";
    const read = vi.fn(async (id: string, args: unknown) => ({ id, args }));
    const result = await runCodeModeProgram({
      source:
        "async (recoup, params) => { const a = await recoup.read('draft', params); return recoup.read('next', a.args); }",
      params: { text },
      read,
      signal: new AbortController().signal,
    });
    expect(result).toEqual({ id: "next", args: { text } });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("provides only the read bridge and stops an infinite loop after await", async () => {
    const signal = new AbortController().signal;
    const read = vi.fn(async () => null);
    await expect(
      runCodeModeProgram({
        source: "async recoup => [typeof process, typeof fetch, typeof require, typeof recoup.act]",
        params: {},
        read,
        signal,
      }),
    ).resolves.toEqual(["undefined", "undefined", "undefined", "undefined"]);
    await expect(
      runCodeModeProgram({
        source: "async recoup => { await recoup.read('one', {}); while(true) {} }",
        params: {},
        read,
        signal,
      }),
    ).rejects.toThrow();
  });

  it("limits cross-boundary requests and rejects already aborted work", async () => {
    const read = vi.fn(async () => null);
    const signal = new AbortController().signal;
    await expect(
      runCodeModeProgram({
        source:
          "async recoup => { for (let i=0; i<30; i++) await recoup.read('one', {}); return true; }",
        params: {},
        read,
        signal,
      }),
    ).rejects.toThrow();
    expect(read).toHaveBeenCalledTimes(8);
    read.mockClear();
    await expect(
      runCodeModeProgram({
        source: "recoup => recoup.read('one', {})",
        params: {},
        read,
        signal: AbortSignal.abort(),
      }),
    ).rejects.toThrow();
    expect(read).not.toHaveBeenCalled();
  });
});

describe("bounded action bridge", () => {
  const program = {
    params: { note: "Literal `text` \n£" },
    read: async () => "checked",
    signal: new AbortController().signal,
  };

  it("passes the step key and separate text only to the action bridge", async () => {
    const act = vi.fn(async () => ({ stepId: "one" }));
    const source = `async (recoup, params) => {
      const result = await recoup.read("case", {});
      return recoup.act("review", { ...params, result }, {requestKey:"step-1"});
    }`;
    await expect(runCodeModeProgram({ ...program, source, act })).resolves.toEqual({
      stepId: "one",
    });
    expect(act).toHaveBeenCalledWith(
      "review",
      { ...program.params, result: "checked" },
      "step-1",
      expect.any(AbortSignal),
    );
  });

  it("shares a single call budget and never starts detached or malformed actions", async () => {
    const act = vi.fn(async () => ({}));
    for (const source of [
      "async r => { for(let i=0;i<8;i++) await r.read('case',{}); return r.act('review',{}, {requestKey:'s'}); }",
      "async r => { void r.act('review', {}, {requestKey:'s'}); return 1; }",
      "async r => r.act('review', {}, {requestKey:'x', owner:'untrusted'})",
      "async r => r.act('review', {}, {})",
    ]) {
      await expect(runCodeModeProgram({ ...program, source, act })).rejects.toThrow();
    }
    expect(act).not.toHaveBeenCalled();
  });

  it("cancels pending authorization when the caller disconnects", async () => {
    const controller = new AbortController();
    const started = Promise.withResolvers<AbortSignal>();
    const act = vi.fn(async (_id, _args, _key, signal: AbortSignal) => {
      started.resolve(signal);
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve()));
    });
    const running = runCodeModeProgram({
      ...program,
      source: "async r => r.act('review', {}, {requestKey:'s'})",
      signal: controller.signal,
      act,
    });
    const dispatch = await started.promise;
    controller.abort();
    await expect(running).rejects.toThrow();
    expect(dispatch.aborted).toBe(true);
  });
});
