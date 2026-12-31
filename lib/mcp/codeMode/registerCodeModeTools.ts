import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getToolResultError } from "../getToolResultError";
import { getToolResultSuccess } from "../getToolResultSuccess";
import type { McpAuthInfo } from "../verifyApiKey";
import { queryRecoupSkills } from "../skills/queryRecoupSkills";
import { runCodeModeProgram } from "./runCodeModeProgram";
import type { CodeModeOperations } from "./types";

const searchSchema = z
  .object({
    id: z.string().min(1).max(100).optional().describe("Exact API operation ID"),
    query: z
      .string()
      .trim()
      .max(200)
      .optional()
      .describe("Find API operations and skills by topic"),
    skill: z
      .string()
      .regex(/^[a-z0-9.-]{1,64}$/)
      .optional()
      .describe("Exact skill name"),
    file: z
      .string()
      .min(1)
      .max(1024)
      .optional()
      .describe("File in the selected skill, default SKILL.md"),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe("Continue skill results from a previous page"),
  })
  .strict()
  .refine(
    ({ id, query, skill, file, offset }) =>
      id !== undefined
        ? query === undefined && skill === undefined && file === undefined && offset === undefined
        : skill !== undefined
          ? query === undefined && offset === undefined
          : file === undefined,
    "Choose an exact operation, an exact skill with optional file, or topic search.",
  );

const executeSchema = z
  .object({
    source: z
      .string()
      .min(1)
      .max(16_000)
      .describe("Async JavaScript function expression (recoup, params) => result"),
    params: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("JSON data for the program, separate from JavaScript"),
  })
  .strict();

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

/** Publish only the two pilot tools. Guest reads resolve through the explicit operation catalog. */
export function registerCodeModeTools(server: McpServer, catalog: CodeModeOperations) {
  server.registerTool(
    "search",
    {
      description:
        "Find Recoup API operations and authorized skills. Exact operation results include schemas and runnable examples. Read a selected skill or its supporting file directly here.",
      inputSchema: searchSchema,
      annotations: readOnly,
    },
    async ({ id, query, skill, file, offset }, extra) => {
      try {
        const auth = extra.authInfo as McpAuthInfo | undefined;
        if (skill) return await queryRecoupSkills({ skill, file }, auth);
        const terms = query?.toLowerCase().match(/[a-z0-9]+/g) ?? [];
        const operations = [...catalog]
          .filter(([name, details]) =>
            id
              ? name === id
              : !offset &&
                terms.some(term => `${name} ${details.description}`.toLowerCase().includes(term)),
          )
          .map(([name, details]) => ({
            id: name,
            description: details.description,
            ...(id
              ? {
                  args: z.toJSONSchema(details.schema, { io: "input", unrepresentable: "any" }),
                  example: details.example,
                }
              : {}),
          }));
        if (id) return getToolResultSuccess({ operations });
        const result = await queryRecoupSkills({ query, offset }, auth);
        if (result.isError) return result;
        const text = result.content.find(item => item.type === "text");
        const skills: unknown = text?.type === "text" ? JSON.parse(text.text) : {};
        return getToolResultSuccess({ operations, ...(skills as object) });
      } catch {
        return { ...getToolResultError("Search unavailable for this connection."), isError: true };
      }
    },
  );

  server.registerTool(
    "execute",
    {
      description:
        "Run a JavaScript function against permitted Recoup reads. Use recoup.read('exact_operation_id', args), with resource IDs inside args. Search by exact ID for a runnable example. Pass text and data in params. This pilot has read access.",
      inputSchema: executeSchema,
      annotations: readOnly,
    },
    async ({ source, params = {} }, extra) => {
      try {
        if (Buffer.byteLength(JSON.stringify(params)) > 64 * 1024)
          throw new Error("Parameters too large");
        const value = await runCodeModeProgram({
          source,
          params,
          signal: extra.signal,
          async read(id, args) {
            const operation = catalog.get(id);
            if (!operation) throw new Error("Unknown read operation");
            const validated = z.record(z.string(), z.unknown()).parse(operation.schema.parse(args));
            return operation.read(validated, extra);
          },
        });
        return getToolResultSuccess({ value });
      } catch {
        return {
          ...getToolResultError(
            "Program failed. Check the operation ID and arguments or retry within the read limits.",
          ),
          isError: true,
        };
      }
    },
  );
}
