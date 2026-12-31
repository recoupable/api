import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import type { z } from "zod";
import type { CodeModeScope } from "./authorizeCodeModeConnection";

export type CodeModeExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

interface OperationDetail {
  description: string;
  schema: z.ZodType;
  example: string;
}
export type CodeModeOperation = OperationDetail &
  (
    | {
        effect?: "read";
        context?: boolean;
        read: (
          args: Record<string, unknown>,
          extra: CodeModeExtra,
          scope: CodeModeScope,
        ) => Promise<unknown>;
      }
    | { effect: "write" }
  );
export type CodeModeOperations = ReadonlyMap<string, CodeModeOperation>;
