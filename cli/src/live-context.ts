import path from "node:path";
import { randomUUID } from "node:crypto";
import { LiveContext, liveTool } from "../../shared/live-compact/engine.js";
import { resolveDataDir } from "./session/store.js";
import type { CodeToolRequest } from "./code-tool-protocol.js";
import type { ClientToolResult } from "./tools/types.js";
import type { ChatToolDefinition } from "./brain-client.js";

export function cliLive(model?: string, session?: string, runId: string = randomUUID(), dataDir = resolveDataDir()) {
  return new LiveContext(session ? session + ".penro" : path.join(dataDir, "agents", "cli", runId + ".penro"), { id: model });
}
export function withLiveTools(live: LiveContext, tools: ChatToolDefinition[]): ChatToolDefinition[] {
  return live.hasTool ? [...tools, { type: "function", function: liveTool }] : tools;
}
export function toolPreview(live: LiveContext, request: CodeToolRequest, result: ClientToolResult) {
  const id = request.toolCallId || randomUUID();
  const output = result.output as { exitCode?: number; timedOut?: boolean } | undefined;
  const failed = !result.ok || !!output?.exitCode || !!output?.timedOut;
  live.observeTool(id, request.tool, request.args, failed);
  if (!failed && live.running && request.tool !== liveTool.name) {
    const raw = typeof result.output === "string" ? result.output : JSON.stringify(result.output ?? {});
    // Structured calls keep canonical text in the session for resume and
    // integrity fallback. Only the outbound projection receives the preview.
    return raw.length >= 12000 ? raw : undefined;
  }
}
export const liveCommands = ["/live-compact", "/live-compact freeze", "/live-compact unfreeze",
  ...["latest", "paper-v1", "experimental"].map(p => "/live-compact preset " + p)];
export function liveCommand(text: string, live: LiveContext) {
  const [cmd, action, preset, extra] = text.trim().split(/\s+/);
  if (cmd !== "/live-compact") return null;
  try {
    if (extra || (preset && action !== "preset")) throw Error("Use /live-compact status | freeze | unfreeze | preset latest|paper-v1|experimental");
    const s = live.control(action, preset);
    return ["Live Compact", s.enabled ? s.preset : "off", s.frozen ? "frozen" : "active",
      s.activeTokens + "/" + s.window, "saved ~" + s.savedTokens, "cache " + (s.cacheHitRate == null ? "—" : (100*s.cacheHitRate).toFixed(1)+"%"),
      "peak " + s.peakTokens, "snapshots " + s.snapshots, "brakes " + s.emergency,
      "rereads " + s.rereads, "archive visits " + s.archiveVisits, "offloads " + s.offloads, "cuts " + s.cuts, "folds " + s.folds, "τ " + s.tau.toFixed(1), "q " + s.offload_q.toFixed(2), s.warning].filter(Boolean).join(" · ");
  } catch (e) { return e instanceof Error ? e.message : "Live Compact unavailable"; }
}
