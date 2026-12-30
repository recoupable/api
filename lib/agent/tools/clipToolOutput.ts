/**
 * Shorten a tool result so its JSON form is at most `maxChars` characters.
 *
 * The longest text field is cut first, which keeps the shape of `bash` and
 * `read` results. A result that is still too long becomes its own JSON text,
 * cut to half the limit because quoting can double it.
 */
export function clipToolOutput(output: unknown, maxChars: number): unknown {
  const json = JSON.stringify(output) ?? "";
  const excess = json.length - maxChars;
  if (excess <= 0) return output;

  // Never leave half of a surrogate pair at the cut.
  const cut = (text: string, length: number) =>
    text.slice(0, Math.max(0, length)).replace(/[\uD800-\uDBFF]$/, "");
  if (output !== null && typeof output === "object" && !Array.isArray(output)) {
    const [longest] = Object.entries(output)
      .filter((entry): entry is [string, string] => typeof entry[1] === "string")
      .sort((a, b) => b[1].length - a[1].length);
    const keep = (longest?.[1].length ?? 0) - excess - ',"truncated":true'.length;
    if (longest && keep > 0)
      return { ...output, [longest[0]]: cut(longest[1], keep), truncated: true };
  }
  return {
    truncated: true,
    output: cut(json, Math.floor(maxChars / 2) - '{"truncated":true,"output":""}'.length),
  };
}
