import { execFileSync } from "node:child_process";

/** Resolve only the immutable, ready preview for the explicitly selected API revision. */
export function verifyPreview(deployment, id, sha) {
  if (
    !/^dpl_[a-zA-Z0-9]+$/.test(id) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    deployment.id !== id ||
    deployment.name !== "api" ||
    ![null, "preview"].includes(deployment.target) ||
    deployment.readyState !== "READY" ||
    deployment.meta?.githubCommitOrg !== "recoupable" ||
    deployment.meta?.githubCommitRepo !== "api" ||
    deployment.meta?.githubCommitSha !== sha ||
    !/^api-[a-z0-9]+-recoup\.vercel\.app$/.test(deployment.url)
  ) {
    throw new Error("Expected the selected ready Recoup API preview at the supplied commit");
  }
  return "https://" + deployment.url;
}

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
