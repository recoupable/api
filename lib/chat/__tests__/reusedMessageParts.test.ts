import { describe, expect, it } from "vitest";
import { simulateReadableStream, streamText, tool as defineTool, type UIMessage } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { z } from "zod";
import { omitReusedParts } from "@/lib/chat/omitReusedParts";
import { restoreReusedParts } from "@/lib/chat/restoreReusedParts";

const text = (value: string) => ({ type: "text" as const, text: value });
const tool = (toolCallId: string, state: string, extra = {}) =>
  ({ type: "tool-bash", toolCallId, state, input: {}, ...extra }) as never;
const message = (parts: UIMessage["parts"], metadata?: unknown): UIMessage => ({
  id: "asst",
  role: "assistant",
  parts,
  ...(metadata ? { metadata } : {}),
});
const roundTrip = (next: UIMessage, previous: UIMessage) =>
  restoreReusedParts(structuredClone(omitReusedParts(next, previous)), previous);

describe("omitReusedParts / restoreReusedParts", () => {
  it("returns only the parts added since the previous message, with the latest metadata", () => {
    const previous = message([text("a"), tool("1", "output-available", { output: "x" })]);
    const next = message([...structuredClone(previous.parts), text("b")], { total: 2 });

    expect(omitReusedParts(next, previous)).toEqual({
      responseMessage: message([text("b")], { total: 2 }),
      reusedPartCount: 2,
    });
    expect(roundTrip(next, previous)).toEqual(next);
  });

  it("keeps an earlier tool part that the iteration changed", () => {
    const previous = message([text("a"), tool("1", "input-available"), text("b")]);
    const next = message([text("a"), tool("1", "output-available", { output: 1 }), text("b")]);

    expect(omitReusedParts(next, previous).reusedPartCount).toBe(1);
    expect(roundTrip(next, previous)).toEqual(next);
  });

  it("reuses nothing from a different message", () => {
    const next = message([text("a")]);
    expect(omitReusedParts(next, { ...next, id: "other" })).toEqual({ responseMessage: next });
    expect(omitReusedParts(next, { ...next, role: "user" })).toEqual({ responseMessage: next });
    expect(omitReusedParts(next, undefined)).toEqual({ responseMessage: next });
  });

  it("passes a missing message through", () => {
    expect(omitReusedParts(undefined, message([text("a")]))).toEqual({
      responseMessage: undefined,
    });
    expect(restoreReusedParts({ responseMessage: undefined }, message([]))).toBeUndefined();
  });

  // Real SDK stream, scripted model. The comparison runs after the stream ends,
  // so it relies on the SDK building the reply on a copy: if it edited the
  // earlier message in place, the new tool result would look already known.
  it("keeps the result when the real SDK completes an earlier tool call", async () => {
    const approval = { id: "ok-1", approved: true };
    const previous = message([
      text("a"),
      tool("1", "approval-responded", { input: { command: "ls" }, approval }),
    ]);
    const before = structuredClone(previous);
    const usage = {
      inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 1, text: 1, reasoning: 0 },
    };
    const result = streamText({
      model: new MockLanguageModelV3({
        doStream: async () => ({
          stream: simulateReadableStream({
            chunks: [
              { type: "stream-start", warnings: [] },
              { type: "text-start", id: "t" },
              { type: "text-delta", id: "t", delta: "b" },
              { type: "text-end", id: "t" },
              { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
            ],
          }),
        }),
      }),
      tools: {
        bash: defineTool({
          inputSchema: z.object({ command: z.string() }),
          execute: async () => "files",
        }),
      },
      messages: [
        { role: "user", content: "list" },
        {
          role: "assistant",
          content: [
            { type: "tool-call", toolCallId: "1", toolName: "bash", input: { command: "ls" } },
            { type: "tool-approval-request", approvalId: "ok-1", toolCallId: "1" },
          ],
        },
        {
          role: "tool",
          content: [{ type: "tool-approval-response", approvalId: "ok-1", approved: true }],
        },
      ],
    });

    let next: UIMessage | undefined;
    for await (const part of result.toUIMessageStream<UIMessage>({
      originalMessages: [previous],
      generateMessageId: () => "asst",
      sendStart: false,
      sendFinish: false,
      onFinish: ({ responseMessage }) => {
        next = responseMessage;
      },
    }))
      void part;

    expect(previous).toEqual(before);
    expect(next?.parts[1]).toMatchObject({ state: "output-available", output: "files" });
    expect(next?.parts.at(-1)).toMatchObject({ type: "text", text: "b" });
    expect(omitReusedParts(next, previous).reusedPartCount).toBe(1);
    expect(roundTrip(next!, previous)).toEqual(next);
  });

  it("refuses to rebuild from a message that is missing reused parts", () => {
    const next = message([text("b")]);
    expect(() =>
      restoreReusedParts({ responseMessage: next, reusedPartCount: 2 }, message([text("a")])),
    ).toThrow("Assistant message history mismatch");
  });

  it("rebuilds every generated history exactly", () => {
    let seed = 7;
    const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const previous = message(
        Array.from({ length: random(8) }, (_, i) =>
          random(2) ? text(`t${random(3)}`) : tool(`c${i}`, "input-available"),
        ),
      );
      const parts = structuredClone(previous.parts);
      if (parts.length && random(3) === 0) parts[random(parts.length)] = text("changed");
      if (parts.length && random(4) === 0) parts.splice(random(parts.length), 1);
      for (let i = random(4); i > 0; i--) parts.push(text(`new${random(3)}`));
      const next = message(parts, { round });
      expect(roundTrip(next, previous)).toEqual(next);
    }
  });
});
