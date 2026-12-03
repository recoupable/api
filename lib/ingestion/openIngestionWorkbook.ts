import { openWorkbookXml } from "./openWorkbookXml";
import { readWorkbookCells } from "./readWorkbookCells";
import { workbookElements } from "./workbookElements";
import { readLegacyWorkbookText } from "./readLegacyWorkbookText";
import { readWorkbookText } from "./readWorkbookText";

/** Open an XLSX once; each selected sheet is decoded on demand. */
export function openIngestionWorkbook(bytes: Uint8Array, version: "1" | "2") {
  const { parse, files } = openWorkbookXml(bytes, version);
  const readText = version === "2" ? readWorkbookText : readLegacyWorkbookText;
  interface Sheet {
    "@_name": string;
    "@_r:id": string;
  }
  interface Relationship {
    "@_Id": string;
    "@_Target": string;
    "@_TargetMode"?: string;
  }
  const workbook = parse("xl/workbook.xml") as {
    workbook?: { sheets?: { sheet?: Sheet | Sheet[] } };
  };
  const sheets = workbookElements(workbook.workbook?.sheets?.sheet);
  let relationships:
    | { Relationships?: { Relationship?: Relationship | Relationship[] } }
    | undefined;
  let strings: string[] | undefined;
  const sheetNames = sheets.map(s => s["@_name"]);
  if (new Set(sheetNames).size !== sheetNames.length) throw new Error("SHEET_NAME_AMBIGUOUS");
  function pathFor(name: string) {
    const sheet = sheets.find(s => s["@_name"] === name);
    if (!sheet) throw new Error("SHEET_NOT_FOUND");
    relationships ??= parse("xl/_rels/workbook.xml.rels") as NonNullable<typeof relationships>;
    const rel = workbookElements(relationships.Relationships?.Relationship).find(
      r => r["@_Id"] === sheet["@_r:id"],
    );
    if (!rel || rel["@_TargetMode"] === "External") throw new Error("WORKBOOK_INVALID");
    const target = rel["@_Target"];
    if (
      typeof target !== "string" ||
      target.includes("..") ||
      !/^(?:\/xl\/)?(?:worksheets\/)?[A-Za-z0-9_./-]+\.xml$/.test(target)
    )
      throw new Error("WORKBOOK_INVALID");
    const path = target.startsWith("/xl/") ? target.slice(1) : `xl/${target}`;
    if (!Object.hasOwn(files, path)) throw new Error("WORKBOOK_INVALID");
    return path;
  }
  function* rowsFor(name: string) {
    const path = pathFor(name);
    if (!strings) {
      const shared = files["xl/sharedStrings.xml"]
        ? (parse("xl/sharedStrings.xml") as { sst?: { si?: unknown[] } })
        : undefined;
      strings = workbookElements(shared?.sst?.si).map(readText);
    }
    yield* readWorkbookCells(parse(path), strings, readText);
  }
  return { sheetNames, rowsFor, pathFor };
}
