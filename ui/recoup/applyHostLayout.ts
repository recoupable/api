import type { McpUiHostContext } from "@modelcontextprotocol/ext-apps";

/** Replace every inset so a previous fullscreen layout cannot leak into a new view. */
export function applyHostLayout(context: McpUiHostContext | undefined) {
  const root = document.documentElement;
  root.dataset.platform = context?.platform ?? "";
  root.dataset.displayMode = context?.displayMode ?? "";
  for (const side of ["top", "right", "bottom", "left"] as const) {
    root.style.setProperty(`--host-${side}`, `${context?.safeAreaInsets?.[side] ?? 0}px`);
  }
}
