import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps";
import { OpenAIExtensions } from "@openai/mcp-extensions/app";
import { applyHostLayout } from "./applyHostLayout";

const CONNECTION_HINT_MS = 8000;
type MessageTarget = "new" | "active";
type BridgeState = { connected: boolean; messageTarget?: MessageTarget };

function applyContext(app: App) {
  const context = app.getHostContext();
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  applyHostLayout(context);
}

async function connectHost(app: App, status: HTMLElement, state: BridgeState) {
  if (window.parent === window) {
    status.textContent = "Browser preview · Open the connected Recoup plugin to continue in chat.";
    return;
  }
  const timer = setTimeout(() => {
    status.textContent = "Still connecting. You can explore while the host connects.";
  }, CONNECTION_HINT_MS);
  try {
    await app.connect();
    state.connected = true;
    applyContext(app);
    status.textContent = "Connected to your conversation";
  } catch {
    status.textContent = "Could not connect. Reopen Recoup in your host.";
  } finally {
    clearTimeout(timer);
  }
}

// Sidebar and thread panels can both be fullscreen. Only the launch tool identifies the target.
function targetFromTool(app: App): MessageTarget | undefined {
  const tool = app.getHostContext()?.toolInfo?.tool.name;
  if (tool === "open_recoup_workflows_sidebar") return "new";
  if (tool === "open_recoup_workflows") return "active";
}

function sendPrompt(app: App, extensions: OpenAIExtensions, target: MessageTarget, prompt: string) {
  const params = { role: "user" as const, content: [{ type: "text" as const, text: prompt }] };
  const message = extensions.message;
  if (message) {
    return message.send({ ...params, _meta: { "openai/message": { target, send: true } } });
  }
  if (target === "new") {
    throw new Error(
      "This host cannot start a new chat from Recoup. Open Recoup in a conversation panel instead.",
    );
  }
  return app.sendMessage(params);
}

export function createHostBridge(status: HTMLElement) {
  const app = new App({ name: "Recoup", version: "1.0.0" });
  const extensions = new OpenAIExtensions(app);
  const state: BridgeState = { connected: false };
  app.ontoolresult = result => {
    const target = result.structuredContent?.messageTarget;
    if (target === "new" || target === "active") state.messageTarget = target;
    status.textContent = "Choose an experience to start with your music.";
  };
  app.onhostcontextchanged = () => applyContext(app);
  void connectHost(app, status, state);
  return async (prompt: string) => {
    if (!state.connected)
      throw new Error("Open Recoup inside your connected plugin to continue in chat.");
    const target = state.messageTarget ?? targetFromTool(app);
    if (!target) throw new Error("Recoup is still loading. Try the card again in a moment.");
    return sendPrompt(app, extensions, target, prompt);
  };
}
