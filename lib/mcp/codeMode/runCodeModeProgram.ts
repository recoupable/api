import { z } from "zod";
import { requestKeySchema } from "./codeModeReceipts";
import { getQuickJS, type QuickJSDeferredPromise } from "quickjs-emscripten";

interface Program {
  source: string;
  params: Record<string, unknown>;
  read: (id: string, args: unknown, signal: AbortSignal) => Promise<unknown>;
  act?: (id: string, args: unknown, requestKey: string, signal: AbortSignal) => Promise<unknown>;
  signal: AbortSignal;
}
const stepOptions = z.strictObject({ requestKey: requestKeySchema });
const maxBytes = 64 * 1024;
const maxCalls = 8;
const wallMs = 8_000;

/** Run a bounded program in a fresh WebAssembly runtime. Its only host binding accepts JSON. */
export async function runCodeModeProgram({
  source,
  params,
  read,
  act,
  signal,
}: Program): Promise<unknown> {
  if (signal.aborted) throw new Error("Program cancelled");
  const quickjs = await getQuickJS();
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  const runtime = quickjs.newRuntime();
  runtime.setMemoryLimit(8 * 1024 * 1024);
  runtime.setMaxStackSize(256 * 1024);
  const deadline = Date.now() + wallMs;
  let cpuDeadline = Date.now() + 350;
  runtime.setInterruptHandler(
    () => signal.aborted || Date.now() >= Math.min(deadline, cpuDeadline),
  );
  const vm = runtime.newContext();
  const pending = new Map<
    QuickJSDeferredPromise,
    Promise<{ job: QuickJSDeferredPromise; text: string; failed: boolean }>
  >();
  let calls = 0;
  let timedOut: (() => void) | undefined;
  const stopped = new Promise<null>(resolve => {
    timedOut = () => resolve(null);
  });
  const timer = setTimeout(() => {
    lifetime.abort();
    timedOut?.();
  }, wallMs);
  signal.addEventListener("abort", timedOut!, { once: true });

  try {
    const bridge = vm.newFunction("recoupJson", (name, payload, options) => {
      if (active.aborted || Date.now() >= deadline || ++calls > maxCalls) {
        throw new Error("Call budget exceeded or program cancelled");
      }
      if (!name || !payload || vm.typeof(name) !== "string" || vm.typeof(payload) !== "string") {
        throw new Error("Expected operation ID and JSON arguments");
      }
      const id = vm.getString(name);
      const json = vm.getString(payload);
      if (id.length > 100 || Buffer.byteLength(json) > maxBytes) {
        throw new Error("Call arguments exceed the limit");
      }
      const args: unknown = JSON.parse(json);
      let stepKey: string | undefined;
      if (options) {
        if (!act || vm.typeof(options) !== "string") throw new Error("Action unavailable");
        const encoded = vm.getString(options);
        if (Buffer.byteLength(encoded) > 256) throw new Error("Invalid step key");
        stepKey = stepOptions.parse(JSON.parse(encoded)).requestKey;
      }
      const job = vm.newPromise();
      pending.set(
        job,
        Promise.resolve()
          .then(() => {
            if (active.aborted || Date.now() >= deadline) throw new Error("Program cancelled");
            return stepKey !== undefined ? act!(id, args, stepKey, active) : read(id, args, active);
          })
          .then(value => {
            const text = JSON.stringify(value ?? null);
            if (Buffer.byteLength(text) > maxBytes)
              throw new Error("Call result exceeds the limit");
            return { job, text, failed: false };
          })
          .catch(() => ({
            job,
            text: "Operation unavailable, denied or over its limit",
            failed: true,
          })),
      );
      return job.handle.dup();
    });
    vm.setProp(vm.global, "__recoupJson", bridge);
    bridge.dispose();

    const output = vm.unwrapResult(
      vm.evalCode(
        `
      ((bridge, paramsJson) => {
        const parse = JSON.parse;
        const stringify = JSON.stringify;
        delete globalThis.__recoupJson;
        const recoup = Object.freeze({
          read: async (id, args) => parse(await bridge(id, stringify(args))),
          ${act ? "act: async (id, args, options) => parse(await bridge(id, stringify(args), stringify(options)))," : ""}
        });
        return async program => stringify((await program(recoup, parse(paramsJson))) ?? null);
      })(globalThis.__recoupJson, ${JSON.stringify(JSON.stringify(params))})((${source}
      ))
    `,
        "recoup-program.js",
        { type: "global" },
      ),
    );
    try {
      while (!signal.aborted && Date.now() < deadline) {
        cpuDeadline = Date.now() + 350;
        const jobs = runtime.executePendingJobs();
        if (jobs.error) {
          jobs.error.dispose();
          throw new Error("Program was interrupted");
        }
        const state = vm.getPromiseState(output);
        if (state.type === "fulfilled") {
          try {
            if (pending.size) throw new Error("Await every Recoup call before returning");
            const text = vm.getString(state.value);
            if (Buffer.byteLength(text) > maxBytes)
              throw new Error("Program result exceeds the limit");
            return JSON.parse(text);
          } finally {
            state.value.dispose();
          }
        }
        if (state.type === "rejected") {
          state.error.dispose();
          throw new Error("Program rejected");
        }
        if (!pending.size) throw new Error("Program did not settle");
        const next = await Promise.race([stopped, ...pending.values()]);
        if (!next || signal.aborted || Date.now() >= deadline) break;
        pending.delete(next.job);
        const value = vm.newString(next.text);
        try {
          if (next.failed) next.job.reject(value);
          else next.job.resolve(value);
        } finally {
          value.dispose();
          next.job.dispose();
        }
      }
      throw new Error("Program timed out or was cancelled");
    } finally {
      output.dispose();
    }
  } finally {
    lifetime.abort();
    clearTimeout(timer);
    signal.removeEventListener("abort", timedOut!);
    for (const job of pending.keys()) job.dispose();
    vm.dispose();
    runtime.dispose();
  }
}
