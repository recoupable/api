import { XMLParser } from "fast-xml-parser";

const parser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: true,
  trimValues: false,
  parseTagValue: false,
});
type Node = {
  "#text"?: string;
  t?: Node[];
  r?: Node[];
  rPr?: Node[];
  rPh?: Node[];
  phoneticPr?: Node[];
};

function invalid(): never {
  throw new Error("WORKBOOK_TEXT_INVALID");
}

function literal(children: Node[]): string {
  return children
    .map(child => (typeof child["#text"] === "string" ? child["#text"] : invalid()))
    .join("");
}

function formattingSpace(node: Node): boolean {
  return typeof node["#text"] === "string" && !node["#text"].trim();
}

/** Decode visible string segments in XML order. Phonetic guides and run styles are metadata. */
export function readWorkbookText(input: unknown): string {
  // XMLParser's stopNodes return raw child XML, with a #text wrapper if the parent has attributes.
  const xml = input && typeof input === "object" && "#text" in input ? input["#text"] : input;
  if (typeof xml !== "string") return invalid();
  const [{ item }] = parser.parse("<item>" + xml + "</item>") as [{ item: Node[] }];
  const parts: string[] = [];
  for (const node of item) {
    if (node.t) {
      parts.push(literal(node.t));
    } else if (node.r) {
      const content = node.r.filter(child => !child.rPr && !formattingSpace(child));
      if (content.length !== 1 || !content[0].t) return invalid();
      parts.push(literal(content[0].t));
    } else if (!node.rPh && !node.phoneticPr && !formattingSpace(node)) {
      return invalid();
    }
  }
  if (!parts.length) return invalid();
  return parts.join("");
}
