import type { Provider } from "oidc-provider";

const hosted = new Map([
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
  ["https://www.perplexity.ai/rest/connections/oauth_callback", "Perplexity"],
  ["https://enterprise.perplexity.ai/rest/connections/oauth_callback", "Perplexity"],
  ["https://www.cursor.com/agents/mcp/oauth/callback", "Cursor"],
  ["https://opencode.ai/console/auth/integrations/callback", "OpenCode"],
]);

const localNames = [
  "Claude",
  "Claude Code",
  "Grokbot",
  "Grok Build",
  "Grok",
  "Muse",
  "OpenCode",
  "Hermes",
  "OpenClaw",
  "Codex",
  "Cursor",
  "Perplexity",
  "Gemini CLI",
  "Kiro",
  "n8n",
  "GitHub Copilot",
  "Cline",
  "Windsurf",
  "Goose",
  "Roo Code",
  "Antigravity",
];
const aliases = new Map(localNames.map(name => [name.toLowerCase().replaceAll(" ", ""), name]));
aliases.set("hermesagent", "Hermes");
aliases.set("openaicodex", "Codex");
aliases.set("codexcli", "Codex");
aliases.set("claudedesktop", "Claude");
aliases.set("cursordesktop", "Cursor");

/** Presentation only. Loopback registrations can claim any name, so always flag them. */
export async function getConsentDestination(params: Record<string, unknown>, provider: Provider) {
  const redirect = params.redirect_uri;
  if (typeof redirect !== "string") return { destination: null };
  if (
    /^https:\/\/chatgpt\.com\/(?:connector_platform_oauth_redirect|connector\/oauth\/[A-Za-z0-9_-]+)$/.test(
      redirect,
    )
  )
    return { destination: "ChatGPT" };
  const known = hosted.get(redirect);
  if (known) return { destination: known };
  if (
    !/^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[0-9]+(?:\/|$)/.test(redirect) ||
    typeof params.client_id !== "string"
  )
    return { destination: null };
  const client = await provider.Client.find(params.client_id);
  const name = client?.clientName?.toLowerCase().replace(/[ _-]/g, "");
  const destination = name && aliases.get(name);
  return destination ? { destination, local: true } : { destination: null };
}
