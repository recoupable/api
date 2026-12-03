import { unzipSync } from "fflate";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { INGESTION_MAX_ARTIFACT_BYTES } from "./const";
/** Bound and validate workbook XML members before decoding its tables. */
export function openWorkbookXml(bytes: Uint8Array, version: "1" | "2") {
  let expanded = 0;
  let members = 0;
  const seen = new Set<string>();
  const files = unzipSync(bytes, {
    filter: file => {
      expanded += file.originalSize;
      if (
        ++members > 1000 ||
        expanded > INGESTION_MAX_ARTIFACT_BYTES ||
        seen.has(file.name) ||
        file.name.split("/").includes("..")
      )
        throw new Error("WORKBOOK_LIMIT");
      seen.add(file.name);
      return file.name.endsWith(".xml") || file.name.endsWith(".rels");
    },
  });
  const parser = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    textNodeName: "#text",
    // Preserve string markup for ordered decoding, including mixed literal and formatted runs.
    stopNodes: version === "2" ? ["*.si", "*.is"] : [],
  });
  const parse = (path: string): unknown => {
    if (!files[path]) throw new Error("WORKBOOK_INVALID");
    const text = new TextDecoder("utf-8", { fatal: true }).decode(files[path]);
    if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true)
      throw new Error("WORKBOOK_INVALID");
    return parser.parse(text);
  };
  return { parse, files };
}
