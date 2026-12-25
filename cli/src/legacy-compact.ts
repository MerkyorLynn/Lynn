import type { InternalCodeAgentLoopInput } from "./code-agent-loop-types.js";
import type { ChatMessage } from "./brain-client.js";
import { collectBrainText } from "./code-agent-loop-support.js";
import { t } from "./i18n.js";
import { compactConversation, shouldCompact } from "./code-compaction.js";
import { compactRuntimeMessages } from "./code-runtime-compaction.js";
import { clearReadState } from "./tools/read-state.js";

export async function legacyCompact(inputData: InternalCodeAgentLoopInput, messages: ChatMessage[], runId: string, runtimeAnchorCount: number) {
    const maxChars = Math.max(20_000, Number(process.env.LYNN_CLI_COMPACT_CHARS || 150_000) || 150_000);
    if (!shouldCompact(messages, maxChars)) return null;
    try {
      const outcome = await compactConversation({
        messages,
        keepGroups: Math.max(2, Number(process.env.LYNN_CLI_COMPACT_KEEP_GROUPS || 6) || 6),
        maxChars,
        anchorCount: runtimeAnchorCount,
        cwd: inputData.toolCtx.cwd,
        runId,
        complete: async (prompt) => {
          const result = await collectBrainText({
            brainUrl: inputData.brainUrl,
            fallbackProvider: inputData.fallbackProvider,
            messages: [{ role: "user", content: prompt }],
            reasoning: inputData.reasoning,
            json: false,
            label: t("spinner.compacting"),
            noTools: true,
            onEvent: () => {},
            signal: inputData.signal,
          });
          return result.text;
        },
      });
      if (!outcome) return null;
      messages.splice(0, messages.length, ...outcome.messages);
      clearReadState();
      if (inputData.onCheckpoint) {
        await inputData.onCheckpoint({
          type: "user",
          content: String(outcome.boundary.content),
          data: { compaction: "boundary", compacted: outcome.compactedCount, summaryChars: outcome.summary.length },
        });
        if (outcome.refreshMessage) {
          await inputData.onCheckpoint({
            type: "user",
            content: String(outcome.refreshMessage.content),
            data: { compaction: "refresh" },
          });
        }
      }
      return { engine: "model", compacted: outcome.compactedCount, summaryChars: outcome.summary.length };
    } catch {
      const fallback = compactRuntimeMessages(messages, undefined, undefined, runtimeAnchorCount);
      return fallback > 0
        ? { engine: "fallback", compacted: fallback, summaryChars: 0 }
        : null;
    }
  }
