import { execFileSync } from "node:child_process";
import { verifyPreview } from "./verifyPreview.mjs";

export function resolvePreview(id, sha) {
  if (!/^dpl_[a-zA-Z0-9]+$/.test(id)) throw new Error("Supply a Vercel deployment ID");
  const json = execFileSync(
    "vercel",
    ["api", "/v13/deployments/" + id, "--scope", "recoup", "--raw"],
    {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      timeout: 30000,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return verifyPreview(JSON.parse(json), id, sha);
}
