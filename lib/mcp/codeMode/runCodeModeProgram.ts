import { getQuickJS, type QuickJSDeferredPromise } from "quickjs-emscripten";

interface Program {
  source: string;
  params: Record<string, unknown>;
  read: (id: string, args: unknown) => Promise<unknown>;
  signal: AbortSignal;
}
const maxBytes = 64 * 1024;
const maxCalls = 8;
const wallMs = 8_000;

/** Run a bounded program in a fresh WebAssembly runtime. Its only host binding accepts JSON. */
export async function runCodeModeProgram({
  source,
  params,
  read,
  signal,
}: Program): Promise<unknown> {
  if (signal.aborted) throw new Error("Program cancelled");
  const quickjs = await getQuickJS();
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
  const timer = setTimeout(() => timedOut?.(), wallMs);
  signal.addEventListener("abort", timedOut!, { once: true });

  try {
    const bridge = vm.newFunction("readJson", (name, payload) => {
      if (signal.aborted || Date.now() >= deadline || ++calls > maxCalls) {
        throw new Error("Read budget exceeded or program cancelled");
      }
      if (vm.typeof(name) !== "string" || vm.typeof(payload) !== "string") {
        throw new Error("Expected operation ID and JSON arguments");
      }
      const id = vm.getString(name);
      const json = vm.getString(payload);
      if (id.length > 100 || Buffer.byteLength(json) > maxBytes) {
        throw new Error("Read arguments exceed the limit");
      }
      const args: unknown = JSON.parse(json);
      const job = vm.newPromise();
      pending.set(
        job,
        Promise.resolve()
          .then(() => {
            if (signal.aborted || Date.now() >= deadline) throw new Error("Program cancelled");
            return read(id, args);
          })
          .then(value => {
            const text = JSON.stringify(value ?? null);
            if (Buffer.byteLength(text) > maxBytes)
              throw new Error("Read result exceeds the limit");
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
    vm.setProp(vm.global, "__recoupReadJson", bridge);
    bridge.dispose();

    const output = vm.unwrapResult(
      vm.evalCode(
        `
      (async (readJson, paramsJson) => {
        const parse = JSON.parse;
        const stringify = JSON.stringify;
        delete globalThis.__recoupReadJson;
        const recoup = Object.freeze({
          read: async (id, args) => parse(await readJson(id, stringify(args))),
        });
        return stringify((await (${source})(recoup, parse(paramsJson))) ?? null);
      })(globalThis.__recoupReadJson, ${JSON.stringify(JSON.stringify(params))})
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
            if (pending.size) throw new Error("Await every Recoup read before returning");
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
    clearTimeout(timer);
    signal.removeEventListener("abort", timedOut!);
    for (const job of pending.keys()) job.dispose();
    vm.dispose();
    runtime.dispose();
  }
}
