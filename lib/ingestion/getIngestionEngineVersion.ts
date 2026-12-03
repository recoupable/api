import type { IngestionContract } from "./types";

/** Choose the immutable processor generation associated with this contract shape. */
export function getIngestionEngineVersion(contract: IngestionContract): "1" | "2" {
  return contract.workbook ? "2" : "1";
}
