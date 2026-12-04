import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";

export type CodeModeExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;
export interface CodeModeOperation {
  description: string;
  schema: z.ZodType;
  example: string;
  read: (args: Record<string, unknown>, extra: CodeModeExtra) => Promise<unknown>;
}
export type CodeModeOperations = ReadonlyMap<string, CodeModeOperation>;
