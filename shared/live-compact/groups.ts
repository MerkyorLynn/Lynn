import { digest, estimate } from "./archive.js";
import type { NodeInfo } from "./penro-policy.js";
import { readable } from "./penro-structure-view.js";

export interface Message {
  role: string;
  content?: unknown;
  name?: string;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
// Host-generated ledgers are never inferred from human-authored content.
const receipts = new WeakSet<object>();
export function receipt<T extends Message>(message: T): T {
  receipts.add(message);
  return message;
}
// A legacy host encodes observations as a user-role envelope. Only the
// dispatcher can mark it. Model/human text must never promote itself to work.
type Envelope = {id: string; name: string};
const envelopes = new WeakMap<Message, Envelope>();
export function observation<T extends Message>(row: T, id: string, name: string): T {
  envelopes.set(row, {id, name});
  return row;
}
export function wireRows(group: Group): Message[] {
  if (!group.envelope) return group.rows;
  return [group.envelope[0], {...group.envelope[1], content:group.rows[1].content}];
}
export interface Group extends NodeInfo {
  envelope?: Message[];
  rows: Message[];
  targets: string[];
}
export function group(id: string, kind: string, rows: Message[], targets: string[] = []): Group {
  return { id, kind, rows, targets, complete: kind === "work" || kind === "summary", tokens: estimate(JSON.stringify(rows)) };
}

export function groups(rows: Message[], failed: Set<string>) {
  const result: Group[] = [];
  const seen = new Map<string, number>();
  let branch = "";
  for (let i = 0; i < rows.length; i++) {
    const first = rows[i];
    const observation = first.role === "assistant" && !first.tool_calls?.length && envelopes.get(rows[i+1]);
    if (observation) {
      const { id, name } = observation;
      const output = rows[++i];
      const key = digest(branch + id + JSON.stringify([first.content,output.content]));
      const item = group("r"+key.slice(0,24)+"-0", "work", [
        {...first, tool_calls:[{id,function:{name,arguments:"{}"}}]},
        {role:"tool", name, tool_call_id:id, content:output.content},
      ]);
      item.envelope = [first,output];
      result.push(item);
      continue;
    }
    const batch = [first];
    let kind = first.role === "user" ? "user" : "protected";
    if (first.role === "assistant") {
      const calls = first.tool_calls || [];
      const ids = new Set(calls.map(c => c.id));
      const valid = ids.size === calls.length && !ids.has("") && calls.every(c => !!c.id);
      while (rows[i + 1]?.role === "tool") batch.push(rows[++i]);
      if (valid && batch.length === calls.length + 1 &&
          batch.slice(1).every(m => m.tool_call_id && ids.delete(m.tool_call_id) && !failed.has(m.tool_call_id)) &&
          batch.every(m => m.content == null || typeof m.content === "string")) kind = "work";
    }
    if (kind === "work" && rows[i+1] && receipts.has(rows[i+1])) batch.push(rows[++i]);
    // Stable under insertion of a system prompt or a temporary instruction.
    if (kind === "user") branch = digest(branch + JSON.stringify(first.content));
    const key = digest(branch + JSON.stringify(batch.map(m => [m.role, m.content, m.tool_calls, m.tool_call_id])));
    const n = seen.get(key) || 0;
    seen.set(key, n + 1);
    result.push(group("r" + key.slice(0, 24) + "-" + n, kind, batch));
  }
  return result;
}

export function transcript(items: Group[]) {
  let line = 1;
  const catalog: string[] = [];
  const text = items.map(g => {
    const body = g.rows.map(m => readable(JSON.stringify(m))).join("\n");
    const block = "@@ " + g.id + " " + g.kind + "\n" + body;
    const size = block.split("\n").length;
    catalog.push(g.id + " #L" + line + "-L" + (line + size - 1));
    line += size;
    return block;
  }).join("\n");
  return { text, catalog: catalog.join("\n"), children: [...new Set(items.flatMap(g => g.targets))] };
}
