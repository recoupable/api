import { strToU8, zipSync } from "fflate";

function escapeXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function columnName(index: number) {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  }
  return name;
}

export function syntheticWorkbook(tabs: Record<string, (string | number)[][]>) {
  const files: Record<string, Uint8Array> = {};
  const sheets: string[] = [];
  const rels: string[] = [];
  for (const [name, rows] of Object.entries(tabs)) {
    const id = sheets.length + 1;
    sheets.push(`<sheet name="${escapeXml(name)}" r:id="r${id}"/>`);
    rels.push(`<Relationship Id="r${id}" Target="worksheets/sheet${id}.xml"/>`);
    const data = rows
      .map((row, index) => {
        const cells = row
          .map((cell, i) => {
            const ref = columnName(i) + (index + 1);
            return typeof cell === "number"
              ? `<c r="${ref}"><v>${cell}</v></c>`
              : `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
          })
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
