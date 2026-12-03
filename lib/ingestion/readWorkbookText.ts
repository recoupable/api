import { workbookElements } from "./workbookElements";
/** Decode rich and inline workbook strings without numeric inference. */
export function readWorkbookText(v: unknown): string {
  if (typeof v === "string") return v;
  if (!v || typeof v !== "object" || Array.isArray(v)) return "";
  const node = v as Record<string, unknown>;
  if (node.t !== undefined) return readWorkbookText(node.t);
  if (node["#text"] !== undefined) return String(node["#text"]);
  return workbookElements(node.r)
    .map(r => readWorkbookText((r as Record<string, unknown>).t))
    .join("");
}
