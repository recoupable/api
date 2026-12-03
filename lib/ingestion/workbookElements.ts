/** XMLParser returns one element as an object and multiple elements as an array. */
export function workbookElements<T>(value: T | T[] | undefined): T[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}
