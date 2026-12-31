import { expect, it, vi } from "vitest";
import { buildAgentTools } from "@/lib/agent/buildAgentTools";

vi.mock("@/lib/agent/tools/helperLimits", async importActual => ({
  ...(await importActual<typeof import("@/lib/agent/tools/helperLimits")>()),
  HELPERS_ENABLED: true,
}));

it("offers `task` once helpers are switched on", () => {
  expect(buildAgentTools()).toHaveProperty("task");
  expect(buildAgentTools({ interactive: false })).toHaveProperty("task");
});
