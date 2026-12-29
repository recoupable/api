/** Different worksheets may use the same physical row number. */
export function mappingRowKey(sheet: string | undefined, row: number) {
  return JSON.stringify([sheet, row]);
}
