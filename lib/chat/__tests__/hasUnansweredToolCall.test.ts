import { describe, expect, it } from "vitest";
import { hasUnansweredToolCall } from "@/lib/chat/hasUnansweredToolCall";

const message = (...parts: unknown[]) => ({ id: "a", role: "assistant", parts }) as never;

describe("hasUnansweredToolCall", () => {
  it.each(["tool-ask_user_question", "dynamic-tool"])("is true for a waiting %s", type => {
    expect(hasUnansweredToolCall(message({ type, state: "input-available" }))).toBe(true);
  });

  it("is false once every tool call has a result or an error", () => {
    expect(
      hasUnansweredToolCall(
        message(
          { type: "text", text: "hi", state: "done" },
          { type: "tool-bash", state: "output-available" },
          { type: "tool-bash", state: "output-error" },
        ),
      ),
    ).toBe(false);
  });
});
