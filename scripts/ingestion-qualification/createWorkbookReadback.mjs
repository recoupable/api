import { isDeepStrictEqual } from "node:util";
import { check } from "./check.mjs";

export function createWorkbookReadback({
  first,
  readMcp,
  http,
  params,
  key,
  outsider,
  expectDenied,
  expectUnavailable,
}) {
  return async (args, heldOutput = false) => {
    const request =
      args.action === "artifact"
        ? { ...params, stage: args.stage }
        : { organization_id: params.organization_id, ...args };
    await http({ params: request, key: outsider, statuses: [403] });
    await expectDenied(args);
    if (heldOutput) {
      await http({ params: request, key, statuses: [409] });
      await expectUnavailable(args);
      return;
    }
    const response = await http({ params: request, key, statuses: [200] });
    const result = await readMcp(args);
    check(isDeepStrictEqual(result, response.body), "HTTP and MCP readback differ");
    if (args.action === "artifact") {
      check(
        result.job_id === first.job_id && result.stage === args.stage,
        "Wrong artifact job or stage",
      );
      return result.artifact;
    }
    return result;
  };
}
