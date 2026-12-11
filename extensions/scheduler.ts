import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Pending wakeups live only as long as the current session runtime.
interface Wakeup {
  key: string;
  prompt: string;
  reason: string;
  dueAt: number;
  timer?: ReturnType<typeof setTimeout>;
}

const MIN_DELAY_SECONDS = 60;
const MAX_DELAY_SECONDS = 24 * 60 * 60;

function hhmm(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export default function scheduler(pi: ExtensionAPI) {
  const wakeups = new Map<string, Wakeup>();
  const due: Wakeup[] = [];
  let ctxRef: ExtensionContext | undefined;

  function refreshStatus() {
    if (!ctxRef?.hasUI) return;
    const next = [...wakeups.values()].sort((a, b) => a.dueAt - b.dueAt)[0];
    ctxRef.ui.setStatus("wakeup", next ? `⏰ ${next.key} ${hhmm(next.dueAt)}` : undefined);
  }

  function dispatch(wakeup: Wakeup) {
    // expandPromptTemplates runs /skill:name and extension commands as if typed.
    pi.sendUserMessage(wakeup.prompt, { expandPromptTemplates: true });
  }

  function fire(key: string) {
    const wakeup = wakeups.get(key);
    if (!wakeup) return;
    wakeups.delete(key);
    refreshStatus();
    if (ctxRef?.isIdle()) dispatch(wakeup);
    // A turn is running: wait until Pi settles so the prompt still expands as a command.
    else due.push(wakeup);
  }

  function cancel(key?: string): string[] {
    const keys = key ? [key] : [...wakeups.keys()];
    const cancelled: string[] = [];
    for (const k of keys) {
      const wakeup = wakeups.get(k);
      if (!wakeup) continue;
      clearTimeout(wakeup.timer);
      wakeups.delete(k);
      cancelled.push(k);
    }
    for (let i = due.length - 1; i >= 0; i--) {
      if (!key || due[i].key === key) {
        if (!cancelled.includes(due[i].key)) cancelled.push(due[i].key);
        due.splice(i, 1);
      }
    }
    refreshStatus();
    return cancelled;
  }

  pi.on("session_start", async (_event, ctx) => {
    ctxRef = ctx;
  });

  pi.on("agent_settled", async (_event, ctx) => {
    ctxRef = ctx;
    const next = due.shift();
    if (next) dispatch(next);
  });

  pi.on("session_shutdown", async () => {
    cancel();
    ctxRef = undefined;
  });

  pi.registerTool({
    name: "schedule_wakeup",
    label: "Schedule wakeup",
    description:
      "Send a prompt to this Pi session after a delay, as if the user typed it. A prompt starting with /skill:name or an extension command runs as that command. One pending wakeup per key: scheduling again replaces it. Pending wakeups are lost when Pi quits, reloads or switches session.",
    promptSnippet: "Run a prompt in this session after a delay (self-rescheduling loops)",
    promptGuidelines: [
      "Use schedule_wakeup only when a skill or the user asks for a delayed or recurring run; use cancel_wakeup to stop one.",
    ],
    parameters: Type.Object({
      delaySeconds: Type.Number({ description: `Delay in seconds, ${MIN_DELAY_SECONDS} to ${MAX_DELAY_SECONDS}` }),
      prompt: Type.String({ description: "Prompt or slash command to send to this session" }),
      reason: Type.Optional(Type.String({ description: "Short note shown to the user" })),
      key: Type.Optional(Type.String({ description: "Slot name; defaults to the first word of the prompt" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      ctxRef = ctx;
      const delay = Math.round(params.delaySeconds);
      if (!(delay >= MIN_DELAY_SECONDS && delay <= MAX_DELAY_SECONDS)) {
        throw new Error(`delaySeconds must be between ${MIN_DELAY_SECONDS} and ${MAX_DELAY_SECONDS}`);
      }
      const prompt = params.prompt.trim();
      if (!prompt) throw new Error("prompt is empty");
      const key = params.key?.trim() || prompt.split(/\s+/)[0].replace(/^\/(skill:)?/, "");
      cancel(key);
      const wakeup: Wakeup = { key, prompt, reason: params.reason ?? "", dueAt: Date.now() + delay * 1000 };
      wakeup.timer = setTimeout(() => fire(key), delay * 1000);
      wakeups.set(key, wakeup);
      refreshStatus();
      const text = `Wakeup "${key}" scheduled for ${hhmm(wakeup.dueAt)} (${delay}s): ${prompt}`;
      return { content: [{ type: "text", text }], details: { key, prompt, dueAt: wakeup.dueAt } };
    },
  });

  pi.registerTool({
    name: "cancel_wakeup",
    label: "Cancel wakeup",
    description: "Cancel a pending schedule_wakeup by key, or every pending wakeup when no key is given.",
    parameters: Type.Object({
      key: Type.Optional(Type.String({ description: "Slot name; omit to cancel all" })),
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      ctxRef = ctx;
      const cancelled = cancel(params.key?.trim() || undefined);
      const text = cancelled.length ? `Cancelled: ${cancelled.join(", ")}` : "No pending wakeup matched.";
      return { content: [{ type: "text", text }], details: { cancelled } };
    },
  });

  pi.registerCommand("wakeups", {
    description: "List pending wakeups, or cancel them: /wakeups cancel [key]",
    handler: async (args, ctx) => {
      ctxRef = ctx;
      const [action, key] = args.trim().split(/\s+/);
      if (action === "cancel") {
        const cancelled = cancel(key || undefined);
        ctx.ui.notify(cancelled.length ? `Cancelled: ${cancelled.join(", ")}` : "No pending wakeup matched.", "info");
        return;
      }
      const list = [...wakeups.values()].sort((a, b) => a.dueAt - b.dueAt);
      ctx.ui.notify(
        list.length ? list.map((w) => `${w.key} at ${hhmm(w.dueAt)}: ${w.prompt}${w.reason ? ` (${w.reason})` : ""}`).join("\n") : "No pending wakeups.",
        "info",
      );
    },
  });
}
