import { createHash } from "node:crypto";
import { z } from "zod";
import { getRecoupSkills } from "../skills/getRecoupSkills";
import { resolveRecoupSkillsAudience } from "../skills/resolveRecoupSkillsAudience";
import type { McpAuthInfo } from "../verifyApiKey";
import { CodeModeError } from "./CodeModeError";
import type { CodeModeScope } from "./authorizeCodeModeConnection";
import type { CodeModeOperations } from "./types";

/** Bind a catalog revision to the actual grant, capabilities and authorized file manifests. */
export async function getCodeModeDiscovery(
  catalog: CodeModeOperations,
  scope: CodeModeScope,
  auth: McpAuthInfo,
) {
  const audience = await resolveRecoupSkillsAudience(auth);
  if (!audience) throw new CodeModeError("denied");
  const { entries } = await getRecoupSkills(audience);
  const operations = [...catalog].map(([id, operation]) => ({
    id,
    summary: operation.description.slice(0, 512),
    effect: operation.effect ?? "read",
    detail: {
      args: z.toJSONSchema(operation.schema, { io: "input", unrepresentable: "any" }),
      example: operation.example,
    },
  }));
  const guides = entries.map(({ frontmatter }) => ({
    skill: frontmatter.name,
    summary: frontmatter.description.slice(0, 512),
  }));
  const revision = createHash("sha256")
    .update(
      JSON.stringify([scope.binding, operations, guides, entries.map(entry => entry.resources)]),
    )
    .digest("hex");
  return { revision, operations, guides };
}
