import { liveTool, type LiveContext } from "../../shared/live-compact/engine.js";
import type { Message } from "../../shared/live-compact/groups.js";

type Item = Record<string, any>;

// Only project complete stateless Responses histories. Keep unmodified wire
// items (including IDs/namespaces) and never rewrite opaque reasoning objects.
export function projectResponses(raw: string, live?: LiveContext): string {
  if (!live?.running) return raw;
  live.invalidateRequest();
  let body: Item;
  try { body = JSON.parse(raw); } catch { return raw; }
  if (!body || body.previous_response_id || !Array.isArray(body.input) || !Array.isArray(body.tools) ||
      !body.tools.some((t: Item) => t?.type === "function" && t.name === liveTool.name)) return raw;
  const origin = new Map<Message, Item[]>();
  const messages: Message[] = [];
  for (const item of body.input) {
    if (!item || typeof item !== "object") return raw;
    let row: Message;
    if ((!item.type || item.type === "message") && item.role) {
      const parts = item.content;
      row = { role: item.role, content: Array.isArray(parts) && parts.every(p =>
        p && (p.type === "input_text" || p.type === "output_text") && typeof p.text === "string")
        ? parts.map(p => p.text).join("\n") : parts };
    } else if (item.type === "function_call" || item.type === "custom_tool_call") {
      if (!item.call_id || !item.name) return raw;
      const call = { id: item.call_id, function: { name: item.name, arguments: item.arguments ?? item.input ?? "{}" } };
      const last = messages.at(-1);
      if (last?.tool_calls) {
        last.tool_calls.push(call);
        origin.get(last)!.push(item);
        continue;
      }
      row = { role: "assistant", content: "", tool_calls: [call] };
    } else if ((item.type === "function_call_output" || item.type === "custom_tool_call_output") &&
               item.call_id && typeof item.output === "string") {
      row = { role: "tool", tool_call_id: item.call_id, content: item.output };
    } else return raw;
    origin.set(row, [item]);
    messages.push(row);
  }
  const projected = live.prepare(messages, { id:body.model, api:"openai-responses" });
  if (projected.length === messages.length && projected.every((row, i) => row === messages[i])) return raw;
  const input: Item[] = [];
  let lastSource = -1;
  for (const row of projected) {
    const original = origin.get(row);
    if (original) {
      input.push(...original);
      lastSource = messages.indexOf(row);
    } else if (row.role === "tool") {
      const idx = messages.findIndex((m, i) => i > lastSource && m.role === "tool" && m.tool_call_id === row.tool_call_id);
      if (idx < 0) return raw;
      lastSource = idx;
      input.push({ ...origin.get(messages[idx])![0], output: row.content });
    } else input.push({ role: row.role, type: "message", content: row.content });
  }
  return JSON.stringify({ ...body, input, parallel_tool_calls: false });
}
