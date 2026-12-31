import { afterEach, expect, it, vi } from "vitest";
import { applyHostLayout } from "../applyHostLayout";
import { landscapeInsets } from "../dev/mobileLayout.mjs";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("clears the previous host layout when the next context omits it", () => {
  const values = new Map<string, string>();
  const root = { dataset: {}, style: { setProperty: values.set.bind(values) } };
  vi.stubGlobal("document", { documentElement: root });

  const fullscreen = { platform: "mobile", displayMode: "fullscreen" } as const;
  applyHostLayout({ ...fullscreen, safeAreaInsets: landscapeInsets });
  expect(root.dataset).toMatchObject(fullscreen);
  for (const [side, px] of Object.entries(landscapeInsets)) {
    expect(values.get(`--host-${side}`)).toBe(`${px}px`);
  }

  applyHostLayout(undefined);
  expect(root.dataset).toMatchObject({ platform: "", displayMode: "" });
  for (const side of Object.keys(landscapeInsets)) {
    expect(values.get(`--host-${side}`)).toBe("0px");
  }
});
