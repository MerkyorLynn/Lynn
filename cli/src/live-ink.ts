import { streamBrainChat, type BrainChatRequest, type BrainStreamEvent, type ChatMessage } from "./brain-client.js";
import { assistantToolCallsForMessages, createStreamingToolCallAccumulator, toolRequestsFromCollectedCalls } from "./code-tool-protocol.js";
import { cliLive, withLiveTools } from "./live-context.js";

const sessions = new WeakMap<ChatMessage[], ReturnType<typeof cliLive>>();
export function inkLive(messages: ChatMessage[], reset = false) {
  if (reset || !sessions.has(messages)) sessions.set(messages, cliLive());
  return sessions.get(messages)!;
}

// Ink has no client-side shell tools. Only expose the local archive interface.
export async function* streamLiveInk(request: BrainChatRequest & { messages: ChatMessage[] }): AsyncGenerator<BrainStreamEvent> {
  const live = inkLive(request.messages);
  const messages = [...request.messages];
  for (let round = 0; round < 8; round++) {
    const calls = createStreamingToolCallAccumulator();
    let usage: unknown;
    const projected = live.prepare(messages, { id: request.fallbackProvider?.model });
    for await (const event of streamBrainChat({ ...request, messages: projected, tools: withLiveTools(live, []) })) {
      if (event.type === "tool_call.delta") calls.append(event);
      else {
        if (event.type === "usage") usage = event.usage;
        yield event;
      }
    }
    live.observeUsage(usage);
    const tools = toolRequestsFromCollectedCalls(calls.toToolCalls(), round);
    if (!tools.length) return;
    if (!live.hasTool || tools.some(t => t.tool !== "live_compact_context")) throw Error("Unsupported Ink tool");
    messages.push({ role: "assistant", content: "", tool_calls: assistantToolCallsForMessages(tools) });
    for (const t of tools) {
      let content: string;
      try { content = JSON.stringify(live.execute(t.args, tools.length === 1)); }
      catch { content = "Live Compact request rejected"; }
      messages.push({ role: "tool", tool_call_id: t.toolCallId, content });
    }
  }
  throw Error("Live Compact read limit reached");
}
