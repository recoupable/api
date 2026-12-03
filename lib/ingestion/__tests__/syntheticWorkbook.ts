import { strToU8, zipSync } from "fflate";

export function workbook(tabs: Record<string, (string | number)[][]>) {
  const files: Record<string, Uint8Array> = {};
  const sheets: string[] = [];
  const rels: string[] = [];
  for (const [name, rows] of Object.entries(tabs)) {
    const id = sheets.length + 1;
    sheets.push(`<sheet name="${name}" r:id="r${id}"/>`);
    rels.push(`<Relationship Id="r${id}" Target="worksheets/sheet${id}.xml"/>`);
    const data = rows
      .map((row, index) => {
        const cells = row
          .map((cell, i) =>
            typeof cell === "number"
              ? `<c r="${String.fromCharCode(65 + i)}${index + 1}"><v>${cell}</v></c>`
              : `<c r="${String.fromCharCode(65 + i)}${index + 1}" t="inlineStr"><is><t>${cell}</t></is></c>`,
          )
          .join("");
        return `<row r="${index + 1}">${cells}</row>`;
      })
      .join("");
    files[`xl/worksheets/sheet${id}.xml`] = strToU8(
      `<worksheet><sheetData>${data}</sheetData></worksheet>`,
    );
  }
  files["xl/workbook.xml"] = strToU8(`<workbook><sheets>${sheets.join("")}</sheets></workbook>`);
  files["xl/_rels/workbook.xml.rels"] = strToU8(`<Relationships>${rels.join("")}</Relationships>`);
  return zipSync(files);
}
