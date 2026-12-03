import { workbookElements } from "./workbookElements";
/** Preserve the original single-sheet decoder so a pinned engine-1 job replays the same bytes. */
export function readLegacyWorkbookText(v: unknown): string {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object" || Array.isArray(v)) return "";
  const node = v as Record<string, unknown>;
  if (node.t !== undefined) return readLegacyWorkbookText(node.t);
  if (node["#text"] !== undefined) return String(node["#text"]);
  return workbookElements(node.r)
    .map(r => readLegacyWorkbookText((r as Record<string, unknown>).t))
    .join("");
}
