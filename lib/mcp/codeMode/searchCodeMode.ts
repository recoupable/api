import { createHmac } from "node:crypto";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { recoupSkillsToolSchema } from "../skills/recoupSkillsToolSchema";
import { queryRecoupSkills } from "../skills/queryRecoupSkills";
import type { McpAuthInfo } from "../verifyApiKey";
import { CodeModeError } from "./CodeModeError";
import type { getCodeModeDiscovery } from "./getCodeModeDiscovery";

export const searchSchema = z
  .strictObject({
    id: z.string().min(1).max(256).optional().describe("Exact API operation or skill ID"),
    query: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .optional()
      .describe("Find operations and skills by topic"),
    skill: recoupSkillsToolSchema.shape.skill,
    file: recoupSkillsToolSchema.shape.file,
    cursor: z.string().min(1).max(256).optional().describe("Continue the authorized search"),
  })
  .refine(
    ({ id, query, skill, file, cursor }) =>
      [id, query, skill, cursor].filter(value => value !== undefined).length <= 1 &&
      (!file || !!skill),
    "Choose one exact operation, topic, cursor or skill with optional file.",
  );

type Preview = { id: string; summary: string; effect: string } | { skill: string; summary: string };

// The current roster is rebuilt on every page. A bit per remaining hit keeps the opaque
// cursor short even for a long Unicode query, without storing search text or server sessions.
function searchPage(
  all: Preview[],
  revision: string,
  binding: string,
  query?: string,
  cursor?: string,
) {
  const size = Math.ceil(all.length / 8);
  const signature = (mask: string) =>
    createHmac("sha256", binding)
      .update(JSON.stringify(["search", revision, mask]))
      .digest("base64url");
  const [mask, tag, ...extra] = cursor?.split(".") ?? [];
  const remaining = mask ? Buffer.from(mask, "base64url") : Buffer.alloc(size);
  if (
    cursor &&
    (!mask ||
      extra.length ||
      remaining.length !== size ||
      remaining.toString("base64url") !== mask ||
      tag !== signature(mask))
  )
    throw new CodeModeError("stale");
  const terms = query?.toLowerCase().split(/\s+/);
  const items: Preview[] = [];
  let more = false;
  all.forEach((item, i) => {
    const bit = 1 << i % 8;
    const byte = Math.floor(i / 8);
    if (cursor) {
      if (!(remaining[byte] & bit)) return;
    } else if (terms) {
      const text = (("id" in item ? item.id : item.skill) + " " + item.summary).toLowerCase();
      if (!terms.every(term => text.includes(term))) return;
    } else if ("id" in item) return;
    if (items.length < 8) {
      items.push(item);
      remaining[byte] &= ~bit;
    } else {
      remaining[byte] |= bit;
      more = true;
    }
  });
  const next = remaining.toString("base64url");
  return { items, ...(more ? { nextCursor: next + "." + signature(next) } : {}) };
}

/** Discover only authorized previews. Only an explicit file lookup can load guide contents. */
export async function searchCodeMode(
  { id, query, cursor, skill, file = "SKILL.md" }: z.infer<typeof searchSchema>,
  { revision, operations, guides }: Awaited<ReturnType<typeof getCodeModeDiscovery>>,
  auth: McpAuthInfo,
  binding: string,
): Promise<CallToolResult> {
  if (skill) {
    const result = await queryRecoupSkills({ skill, file }, auth);
    if (result.isError) return result;
    if (Buffer.byteLength(JSON.stringify(result.content)) > 128 * 1024)
      throw new CodeModeError("invalid");
    return { ...result, structuredContent: { revision, guide: { skill, file } } };
  }
  const page = id
    ? {
        items: [
          ...operations.filter(item => item.id === id),
          ...guides.filter(item => item.skill === id),
        ],
      }
    : searchPage(
        [...operations.map(({ id, summary, effect }) => ({ id, summary, effect })), ...guides],
        revision,
        binding,
        query,
        cursor,
      );
  const structuredContent = { revision, ...page };
  const text = JSON.stringify(structuredContent);
  if (Buffer.byteLength(text) > 64 * 1024) throw new CodeModeError("invalid");
  return { content: [{ type: "text", text }], structuredContent };
}
