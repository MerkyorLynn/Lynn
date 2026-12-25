import { digest, estimate } from "./archive.js";
import { cutSettings, renderCut, resolveStartTokens, selectCuts } from "./pi-plan.mjs";
import type { Group } from "./groups.js";

export type Cut = { id: string; target: string; card: string };
type Charge = { step: number; rewrite: number };

// Pi's planner selects fully paired results. Apply DSH's stricter active-turn
// cost and spacing rules before creating a single, session-scoped transaction.
export class LocalCuts {
  private charges: Charge[] = [];
  private lastTurn = "";
  private after = 0;
  private boundary = "";
  select(view: Group[], total: number, window: number, end: boolean, sweep = false) {
    const startTokens = process.env.PI_LIVE_COMPACT_START ? resolveStartTokens(window) :
      end ? Math.min(20000, resolveStartTokens(window)) : 48000;
    if (total < startTokens || total >= 650000 || (process.env.SPINE_LOCAL_CUT ?? process.env.PI_LIVE_COMPACT_LOCAL_CUT) === "0") return;
    const user = view.map(g => g.kind).lastIndexOf("user");
    const turn = view[user]?.id ?? "";
    if (turn !== this.lastTurn) {
      this.lastTurn = turn;
      this.charges = [];
      this.after = 0;
    }
    const source = end ? view : view.slice(user + 1);
    const rounds = source.filter(g => g.kind === "work" && g.rows[0].tool_calls?.length);
    const step = rounds.length;
    const boundary = (sweep ? "sweep" : String(end)) + ":" + rounds.at(-1)?.id;
    const settings = cutSettings();
    if (!step || (!sweep && step <= settings.keepRounds) || this.boundary === boundary) return;
    if (!end && (source.at(-1) !== rounds.at(-1) || process.env.SPINE_MID_TURN === "0" ||
      (this.after > 0 && total < this.after + 8000))) return;
    const charges = this.charges.filter(c => step - c.step < 48);
    const spent = charges.reduce((sum, c) => sum + c.rewrite, 0);
    if (!end && (charges.length >= 6 || step < (charges.at(-1)?.step ?? -4) + 4)) return;
    const records: object[] = [];
    const prefixes = new Map<string, number>();
    let prefix = total - source.reduce((sum, g) => sum + g.tokens, 0);
    for (const g of source) {
      if (g.kind === "work" && g.rows[0].tool_calls?.length) {
        const calls = g.rows[0].tool_calls;
        records.push({ message: { role: "assistant", content: calls.map(c =>
          ({ type:"toolCall", id:c.id, name:c.function.name, arguments:c.function.arguments })) } });
        for (const row of g.rows) {
          if (row.role !== "tool" || typeof row.content !== "string") continue;
          const id = g.id + "/" + row.tool_call_id;
          prefixes.set(id, prefix);
          const name = calls.find(c => c.id === row.tool_call_id)?.function.name;
          const skip = name === "live_compact_context" || row.content.includes("[shadow:ingress:");
          records.push({ sourceId: id, message: { role:"toolResult", toolName:name, toolCallId:row.tool_call_id,
            content: [{ type:"text", text: skip ? "" : row.content }] } });
        }
      } else records.push({ message: { role: g.kind === "user" ? "user" : "assistant", content:"" } });
      prefix += g.tokens;
    }
    // Pi's default omits explicit keepRounds for completed earlier tasks.
    // Passing a settings object here would disable this distinction.
    const candidates = selectCuts(records, {totalTokens:total, startTokens, contextWindow:window,
      ...(sweep ? {} : {guardUserSpans:Number(process.env.PI_LIVE_COMPACT_GUARD_USER_SPANS) || 0, settings})});
    let saved = 0;
    const cuts: (Cut & { text: string })[] = [];
    for (const item of end ? candidates : candidates.reverse()) {
      const target = "cut:" + digest(item.targetId + "\0" + item.text).slice(0,32);
      const frame = renderCut(item, target, {recallEnabled:true});
      if (!frame) continue;
      const card = frame.cardText.replace(/可用 live_compact_recall .*?按行取回。/,
        '请用 live_compact_context 读取原文 {"action":"read","target":"' + target + '"}。');
      if (!card.includes(target)) continue;
      const gain = estimate(item.text) - estimate(card);
      if (gain <= 0) continue;
      cuts.push({id:item.targetId,target,card,text:item.text});
      saved += gain;
      if (!sweep && saved >= 32000) break;
    }
    if (!cuts.length) return;
    const before = Math.min(...cuts.map(c => prefixes.get(c.id)!));
    const rewrite = Math.max(0,total - saved - before);
    if (!end && (saved < 8000 || rewrite > saved || spent + rewrite > 96000 ||
        (total < 64000 && (before < 16000 || before * 2 < rewrite * 3)) ||
        (spent && total < 80000 && saved < 20000))) return;
    return { cuts, saved, commit: () => {
      this.boundary = boundary;
      if (!end) { this.after = total - saved; this.charges = [...charges, {step, rewrite}]; }
    } };
  }
}
