import { randomUUID } from "node:crypto";
import path from "node:path";
import { stderr as errorOutput, stdin as input, stdout as output } from "node:process";
import { getStringFlag, hasFlag, type ParsedArgs } from "../args.js";
import { formatBrainRecoveryHint } from "../brain-client.js";
import { resolveDefaultBrainUrl } from "../brain-url.js";
import { readClipboardImage } from "../clipboard-image.js";
import {
runCodeAgentLoop,
type CodeAgentApprovalDecision,
type CodeAgentApprovalRequest,
type CodeAgentEvent,
type CodeAgentLoopInput,
} from "../code-agent-loop.js";
import { bestCodeArgs, bestEnabled, parseBestSlashTask, withBestCodeFlags } from "../code-best.js";
import {
codeHarness,
codeCwd as cwd,
maxSteps,
parseCodeResumeSlash,
timeoutMs,
withLongRunCodeFlags
} from "../code-command-options.js";
import { collectOneCompletion } from "../code-completion.js";
import {
codeMediaPaths,
collectCodeContext,
renderMockCodeTask
} from "../code-context.js";
import { renderCodeHeadlessHelp } from "../code-headless-help.js";
import { prepareCodeTaskInput } from "../code-input.js";
import {
codeRouteLabel,
renderAssistantBlock,
renderCodeFooter,
renderCodeIntro,
renderCodeTaskHeader,
} from "../code-output.js";
import {
extractLatestPlan,
loadResumeMessages,
readResumeSessionInfo,
resolveCodeResumePath,
resumeCommandForSession,
shouldSaveCodeSession,
summarizeResumeMessages,
truncateForResume
} from "../code-resume.js";
import { runCodeRewindCommand, runCodeRewindSlash } from "../code-rewind-command.js";
import { buildCodeRuntimeFrames } from "../code-runtime-frames.js";
import { buildDistillPrompt, formatSkillRecallFrame, parseDistilledSkill, recallSkills, skillCrystallizeEnabled } from "../code-skill-distill.js";
import { appendSkill, loadSkills } from "../code-skill-store.js";
import { persistCodeTask } from "../code-task-persistence.js";
import {
formatDangerousToolPreview,
resolveToolApproval
} from "../code-tool-render.js";
import { runUltraCodeBranch, ultraEnabled } from "../code-ultra-command.js";
import { cliLive, liveCommand, liveCommands } from "../live-context.js";
import { liveEnabled } from "../../../shared/live-compact/engine.js";
import { runCodexHarnessLoop } from "../codex-harness-loop.js";
import {
resolveCodeHarnessSelection,
} from "../codex-harness-selection.js";
import { looksLikeSlashCommand, normalizeSlashInput } from "../completion.js";
import { computeCodeContextLayerDiagnostics } from "../context-layers.js";
import { resolveCustomCommand } from "../custom-commands.js";
import { HistoryNavigator, appendHistory, historyPath, loadHistory } from "../history.js";
import { loadHookConfig } from "../hooks.js";
import { t } from "../i18n.js";
import { nowIso, writeJsonLine } from "../jsonl.js";
import { isLocalExitText, parseLocalReadOnlyCommand, renderLocalReadOnlyBlocked, renderLocalReadOnlyResult, runLocalReadOnlyCommand } from "../local-command.js";
import { renderMarkdown } from "../markdown.js";
import { parseImagePromptCommand } from "../pasted-context.js";
import { resolveCliProviderProfile } from "../provider-profile.js";
import { parseReasoningOptions } from "../reasoning.js";
import { isLocalRuntimeQuestion } from "../runtime-answer.js";
import { buildMemoryContextFrameSync } from "../session/memory.js";
import { appendSessionLine, appendSessionMetadata, appendSessionTurn, listSessions, readSessionLines, resolveDataDir } from "../session/store.js";
import { shouldUseInkTui } from "../terminal-safety.js";
import { renderPlanCard } from "../terminal-spinner.js";
import { dim, supportsColor } from "../terminal-style.js";
import { CLIENT_TOOL_DEFINITIONS, runClientTool } from "../tools/registry.js";
import type { ClientToolName, ToolRunContext } from "../tools/types.js";
import { applyModeCommand, applyReasoningCommand, applyThinkCommand, buildChatProviderArgs, renderMode, shouldRefreshProviderRoute, shouldShowProviderSetUsage } from "./chat.js";
import { codeTaskPrompt, readCodeLine, renderCodeLocalRuntimeAnswer, renderModeChange, resolveCodeMode, runCodeLocalRuntimeAnswer } from "./code-command-helpers.js";
import { renderBrainModelChoices, renderProvidersInfo, resolveProvidersInfo, runProviders } from "./providers.js";
export { codeTaskPrompt, readCodeLine } from "./code-command-helpers.js";


export { renderCodeHeadlessHelp } from "../code-headless-help.js";

export { renderCodeIntro, renderCodeTaskHeader } from "../code-output.js";


export {
assistantToolCallsForMessages,codeToolDefinitions,
createStreamingToolCallAccumulator,
parseCodeToolRequest,
parseCodeToolRequests,
toolRequestFingerprint,
toolRequestsFromCollectedCalls,type CodeToolRequest,
type CollectedToolCall
} from "../code-tool-protocol.js";


export {
canPromptForDangerousTool,
isDangerousClientTool
} from "../code-tool-render.js";


export {
RESUME_COMPACTION_NOTE,
RESUME_REPAIR_NOTE,
RESUME_TORN_NOTE,buildResumableMessageGroups,
extractLatestPlan,
formatToolResultForLoop,
loadResumeMessages,
readResumeSessionInfo,resumeCommandForSession,
summarizeResumeMessages
} from "../code-resume.js";


export { buildCodeRuntimeFrames } from "../code-runtime-frames.js";

export type { CodeAgentApprovalDecision, CodeAgentApprovalRequest, CodeAgentEvent } from "../code-agent-loop.js";


export {
codeHarness,
isLongRun,
maxSteps,
parseCodeResumeSlash,
withLongRunCodeFlags
} from "../code-command-options.js";


export async function runCode(args: ParsedArgs): Promise<number> {
  const json = hasFlag(args.flags, "json", "jsonl");
  if (hasFlag(args.flags, "help", "h")) {
    const text = renderCodeHeadlessHelp();
    if (json) writeJsonLine({ type: "code.help", ts: nowIso(), text });
    else process.stdout.write(`${text}\n`);
    return 0;
  }
  if (hasFlag(args.flags, "list-tools")) {
    const payload = { type: "code.tools", ts: nowIso(), tools: CLIENT_TOOL_DEFINITIONS };
    if (json) writeJsonLine(payload);
    else process.stdout.write(`${CLIENT_TOOL_DEFINITIONS.map((tool) => `${tool.name}${tool.dangerous ? " (approval required)" : ""}: ${tool.description}`).join("\n")}\n`);
    return 0;
  }
  if (hasFlag(args.flags, "rewind")) {
    return runCodeRewindCommand(args, json, { output, errorOutput });
  }

  const tool = getStringFlag(args.flags, "tool") as ClientToolName | null;
  if (!tool) {
    const task = codeTaskPrompt(args);
    if (task && isLocalRuntimeQuestion(task)) return runCodeLocalRuntimeAnswer(args, task, json);
    if (task) return runCodeTask(args, task, json);
    if (!json && input.isTTY && output.isTTY) {
      if (ultraEnabled(args)) {
        errorOutput.write(`${dim("note: --ultra applies to headless tasks (e.g. Lynn code --ultra -p \"…\"); this interactive session runs normally.", supportsColor(errorOutput))}\n`);
      }
      if (shouldUseInkTui(args)) {
        const { runInkCode } = await import("../ink-code.js");
        return runInkCode(args, runCodeTaskWithEvents);
      }
      return runCodeInteractive(args);
    }
    const message = "code mode ready; pass a task, --list-tools, or --tool <name>";
    if (json) writeJsonLine({ type: "code.ready", ts: nowIso(), message, cwd: cwd(args) });
    else process.stdout.write(`${message}\n`);
    return 0;
  }

  const toolCwd = cwd(args);
  const toolMode = await resolveCodeMode(args);
  const toolArgsForApproval = {
    path: getStringFlag(args.flags, "path") || undefined,
    text: getStringFlag(args.flags, "text", "content") || args.positionals.join(" ") || undefined,
    command: getStringFlag(args.flags, "command") || args.positionals.join(" ") || undefined,
  };
  const toolApproval = await resolveToolApproval({
    tool,
    approval: toolMode.approval,
    cwd: toolCwd,
    json,
    input,
    output: errorOutput,
    preview: formatDangerousToolPreview(tool, toolArgsForApproval, supportsColor(errorOutput)),
    args: toolArgsForApproval,
  });
  const toolSandbox = tool === "bash" && toolMode.approval === "ask" && toolApproval === "yolo"
    ? "danger-full-access"
    : toolMode.sandbox;
  const result = await runClientTool(
    { cwd: toolCwd, approval: toolApproval, sandbox: toolSandbox, timeoutMs: timeoutMs(args) },
    {
      name: tool,
      path: getStringFlag(args.flags, "path") || undefined,
      text: getStringFlag(args.flags, "text", "content") || args.positionals.join(" ") || undefined,
      query: getStringFlag(args.flags, "query") || undefined,
      pattern: getStringFlag(args.flags, "pattern") || undefined,
      command: getStringFlag(args.flags, "command") || args.positionals.join(" ") || undefined,
      maxBytes: Number(getStringFlag(args.flags, "max-bytes") || 0) || undefined,
    },
  );
  if (json) writeJsonLine({ type: "code.tool.result", ts: nowIso(), ...result });
  else process.stdout.write(`${JSON.stringify(result.output, null, 2)}\n`);
  return result.ok ? 0 : 1;
}


async function runCodeInteractive(args: ParsedArgs): Promise<number> {
  const mode = await resolveCodeMode(args);
  let reasoning = parseReasoningOptions(args);
  let cliProvider = await resolveCliProviderProfile(args);
  const interactiveCwd = getStringFlag(args.flags, "cwd") || process.cwd();
  output.write(renderCodeIntro(mode, reasoning, { color: supportsColor(output), modelLabel: codeRouteLabel(false, cliProvider?.profile) }));
  const histFile = historyPath();
  const history = loadHistory(histFile);
  let live = cliLive(cliProvider?.profile.model);
  const selected: { preset?: string; frozen?: boolean } = {};
  const slashCommands = [
    ...liveCommands,
    "/yolo",
    "/ask",
    "/model",
    "/mode",
    "/think",
    "/think high",
    "/think medium",
    "/think low",
    "/fast",
    "/tools",
    "/goal",
    "/best",
    "/exhaustive",
    "/resume",
    "/rewind",
    "/providers",
    "/help",
    "/exit",
    "/quit",
    "/version",
    "/about",
    "/reasoning",
    "/continue",
    "/model stepfun",
  "/model spark",
  "/setup",
  "/byok",
  "/providers set",
    "/providers unset",
    "/providers test",
    "/providers presets",
    "/byok set",
    "/byok unset",
  ];
  try {
    for (;;) {
      const raw = await readCodeLine("› ", mode, {
        placeholder: t("code.placeholder"),
        history: new HistoryNavigator(history),
        completions: slashCommands,
      });
      if (raw === null) break;
      let text = normalizeSlashInput(raw.trim());
      if (!text) {
        const clipboard = await readClipboardImage().catch(() => null);
        if (!clipboard) continue;
        text = "/image";
      }
      if (isLocalExitText(text)) break;
      history.push(text);
      appendHistory(text, histFile);
      const command = liveCommand(text, live);
      if (command) {
        if (command.startsWith("Live Compact ·")) {
          const action = text.trim().split(/\s+/)[1];
          if (action === "preset") selected.preset = live.status().preset;
          if (action === "freeze" || action === "unfreeze") selected.frozen = live.status().frozen;
        }
        output.write(command + "\n\n");
        continue;
      }
      if (text === "/help") {
        output.write(`${t("code.help")}\n\n`);
        continue;
      }
      if (isLocalRuntimeQuestion(text)) {
        output.write(`${await renderCodeLocalRuntimeAnswer(args, text, mode, reasoning, cliProvider?.profile)}\n\n`);
        continue;
      }
      if (text === "/tools") {
        output.write(`${CLIENT_TOOL_DEFINITIONS.map((tool) => `${tool.name}${tool.dangerous ? t("tool.approval.suffix") : ""}: ${tool.description}`).join("\n")}\n\n`);
        continue;
      }
      if (text === "/fast") {
        reasoning = { ...reasoning, effort: "off" };
        output.write(`${t("code.fast")}\n\n`);
        continue;
      }
      if (text === "/think") {
        reasoning = { ...reasoning, effort: "high" };
        output.write(`${t("code.think")}\n\n`);
        continue;
      }
      if (text.startsWith("/think ")) {
        const result = applyThinkCommand(reasoning, text.slice(7).trim(), "code");
        reasoning = result.reasoning;
        output.write(`✓ ${result.message}\n${t("code.reasoning.state", { effort: reasoning.effort, display: reasoning.display })}\n\n`);
        continue;
      }
      if (text === "/reasoning") {
        output.write(`${t("code.reasoning.show", { effort: reasoning.effort, display: reasoning.display })}\n\n`);
        continue;
      }
      if (text.startsWith("/reasoning ")) {
        const result = applyReasoningCommand(reasoning, text.slice(11).trim());
        reasoning = result.reasoning;
        output.write(`✓ ${result.message}\n${t("code.reasoning.state", { effort: reasoning.effort, display: reasoning.display })}\n\n`);
        continue;
      }
      if (text === "/goal") {
        output.write(`${t("code.goal.usage")}\n\n`);
        continue;
      }
      if (text.startsWith("/goal ")) {
        const task = text.slice(6).trim();
        output.write(`${t("code.goal.started")}\n\n`);
        try {
          await runCodeTask(bestCodeArgs(args, task, mode, reasoning), task, false, { compact: false });
        } catch (error) {
          const message = formatBrainRecoveryHint(error);
          errorOutput.write(`• ${message}\n`);
        }
        output.write("\n");
        continue;
      }
      if (text === "/best" || text === "/exhaustive") {
        output.write(`${t("code.best.usage")}\n\n`);
        continue;
      }
      const bestTask = parseBestSlashTask(text);
      if (bestTask) {
        output.write(`${t("code.best.started")}\n\n`);
        try {
          await runCodeTask(bestCodeArgs(args, bestTask, mode, reasoning), bestTask, false, { compact: false });
        } catch (error) {
          const message = formatBrainRecoveryHint(error);
          errorOutput.write(`• ${message}\n`);
        }
        output.write("\n");
        continue;
      }
      if (text === "/rewind" || text.startsWith("/rewind ")) {
        await runCodeRewindSlash(text, args, { output, errorOutput });
        continue;
      }
      if (text === "/resume" || text === "/continue" || text.startsWith("/resume ") || text.startsWith("/continue ")) {
        const parsed = parseCodeResumeSlash(text);
        output.write(`${t("code.resume.started", { resume: parsed.resume })}\n\n`);
        const taskArgs: ParsedArgs = {
          ...args,
          positionals: [parsed.task],
          flags: withLongRunCodeFlags({
            ...args.flags,
            resume: parsed.resume,
            approval: mode.approval,
            sandbox: mode.sandbox,
            reasoning: reasoning.effort,
            "show-reasoning": reasoning.display,
          }),
        };
        try {
          await runCodeTask(taskArgs, parsed.task, false, { compact: true });
        } catch (error) {
          const message = formatBrainRecoveryHint(error);
          errorOutput.write(`• ${message}\n`);
        }
        output.write("\n");
        continue;
      }
      if (text === "/mode") {
        output.write(`${t("code.mode.show", { mode: renderMode(mode) })}\n\n`);
        continue;
      }
      if (text === "/yolo" || text === "/ask") {
        const result = applyModeCommand(mode, text.slice(1));
        output.write(renderModeChange(result, mode, supportsColor(output)));
        continue;
      }
      if (text.startsWith("/mode ")) {
        const result = applyModeCommand(mode, text.slice(6).trim());
        output.write(renderModeChange(result, mode, supportsColor(output)));
        continue;
      }
      if (text === "/model") {
        output.write(`${renderBrainModelChoices(await resolveProvidersInfo(args))}\n\n`);
        continue;
      }
      if (text === "/providers" || text === "/byok") {
        output.write(`${renderProvidersInfo(await resolveProvidersInfo(args))}\n\n`);
        continue;
      }
      const providerCommand = buildChatProviderArgs(text, args);
      if (providerCommand) {
        if (shouldShowProviderSetUsage(providerCommand, input.isTTY && output.isTTY)) {
          output.write(`${t("chat.providers.setUsage")}\n\n`);
          continue;
        }
        const previousRoute = codeRouteLabel(false, cliProvider?.profile);
        try {
          const code = await runProviders(providerCommand, false);
          if (shouldRefreshProviderRoute(providerCommand)) {
            cliProvider = await resolveCliProviderProfile(providerCommand) || await resolveCliProviderProfile(args);
            const nextRoute = codeRouteLabel(false, cliProvider?.profile);
            const changed = previousRoute !== nextRoute;
            output.write(`\n${t(changed ? "chat.providers.routeReloaded" : "chat.providers.routeUnchanged", { route: nextRoute })}\n\n`);
          } else if (code === 0) {
            output.write("\n");
          }
        } catch (error) {
          const message = formatBrainRecoveryHint(error);
          errorOutput.write(`• ${message}\n`);
        }
        continue;
      }
      if (text.startsWith("/providers ") || text.startsWith("/byok ")) {
        output.write(`${t("chat.providers.usage")}\n\n`);
        continue;
      }
      const localReadOnly = parseLocalReadOnlyCommand(text, interactiveCwd);
      if (localReadOnly?.kind === "blocked") {
        output.write(`${renderLocalReadOnlyBlocked(localReadOnly, output)}\n\n`);
        continue;
      }
      if (localReadOnly?.kind === "command") {
        const result = await runLocalReadOnlyCommand(localReadOnly.command);
        output.write(`${renderLocalReadOnlyResult(localReadOnly.command, result, output)}\n\n`);
        continue;
      }
      if (looksLikeSlashCommand(text) && !/^\/(?:image|images|attach)\b/i.test(text)) {
        output.write(`${t("slash.unknown")}\n\n`);
        continue;
      }
      const taskArgs: ParsedArgs = {
        ...args,
        positionals: [text],
        flags: {
          ...args.flags,
          approval: mode.approval,
          sandbox: mode.sandbox,
          reasoning: reasoning.effort,
          "show-reasoning": reasoning.display,
        },
      };
      try {
        await runCodeTask(taskArgs, text, false, { compact: true, onLive: session => {
          live = session;
          if (!session.running) return;
          const current = session.status();
          if (selected.preset && selected.preset !== current.preset) session.control("preset", selected.preset);
          if (selected.frozen !== undefined && selected.frozen !== current.frozen)
            session.control(selected.frozen ? "freeze" : "unfreeze");
        } });
      } catch (error) {
        const message = formatBrainRecoveryHint(error);
        errorOutput.write(`• ${message}\n`);
      }
      output.write("\n");
    }
  } finally {
    // no-op; readCodeLine restores raw mode per prompt
  }
  return 0;
}


export async function runCodeTaskWithEvents(
  args: ParsedArgs,
  task: string,
  onEvent: (event: CodeAgentEvent) => void,
  options: { requestApproval?: (request: CodeAgentApprovalRequest) => Promise<CodeAgentApprovalDecision>; signal?: AbortSignal } = {},
): Promise<number> {
  return runCodeTask(args, task, false, { compact: true, onEvent, requestApproval: options.requestApproval, signal: options.signal });
}


async function runCodeTask(
  args: ParsedArgs,
  task: string,
  json: boolean,
  options: {
    compact?: boolean;
    onLive?: (live: ReturnType<typeof cliLive>) => void;
    onEvent?: (event: CodeAgentEvent) => void;
    requestApproval?: (request: CodeAgentApprovalRequest) => Promise<CodeAgentApprovalDecision>;
    signal?: AbortSignal;
  } = {},
): Promise<number> {
  const runStartedAt = Date.now();
  if (bestEnabled(args)) {
    args = { ...args, flags: withBestCodeFlags(args.flags) };
  }
  const context = await collectCodeContext(cwd(args));
  // Resolve /image before generic path extraction: the generic extractor would
  // otherwise split "screen shots/screen shot.png" at the space.
  const imageCommand = parseImagePromptCommand(task, context.cwd);
  let seedImages: string[] = [];
  let baseTask = task;
  if (imageCommand) {
    seedImages = imageCommand.imageRefs.map((ref) => ref.path);
    if (!seedImages.length) {
      const clipboard = await readClipboardImage().catch(() => null);
      if (clipboard) seedImages = [clipboard.path];
    }
    if (seedImages.length) {
      baseTask = imageCommand.prompt;
      if (json) writeJsonLine({ type: "code.image.attached", ts: nowIso(), images: seedImages });
    }
  }
  const preparedInput = prepareCodeTaskInput(baseTask, context.cwd, t("chat.image.defaultPrompt"));
  const mediaPaths = codeMediaPaths(args, [...seedImages, ...preparedInput.mediaPaths]);
  let taskText = preparedInput.task || (mediaPaths.length ? t("chat.image.defaultPrompt") : baseTask);
  const customCommand = await resolveCustomCommand(taskText, context.cwd);
  if (customCommand) {
    const original = taskText;
    taskText = customCommand.prompt;
    if (json) writeJsonLine({ type: "code.custom_command", ts: nowIso(), name: customCommand.command.name, source: customCommand.command.source, original });
    options.onEvent?.({ type: "custom.command", name: customCommand.command.name, prompt: taskText });
  }
  const reasoning = parseReasoningOptions(args);
  const stepBudget = maxSteps(args);
  const requestedHarness = codeHarness(args);
  const brainUrl = await resolveDefaultBrainUrl(args);
  const mockBrain = hasFlag(args.flags, "mock-brain", "mock");
  const mode = await resolveCodeMode(args);
  const cliProvider = await resolveCliProviderProfile(args);
  const hookConfig = await loadHookConfig(context.cwd);
  const hasHooks = Object.values(hookConfig.hooks).some((list) => !!list?.length);
  const harnessSelection = mockBrain
    ? { requested: requestedHarness, selected: "legacy" as const, reason: "mock brain uses the deterministic legacy loop" }
    : await resolveCodeHarnessSelection({
        requested: requestedHarness,
        cwd: context.cwd,
        brainUrl,
        provider: cliProvider?.profile,
        ultra: ultraEnabled(args),
        hasMedia: mediaPaths.length > 0,
        machineReadable: json,
        approval: mode.approval,
        hasHooks,
        planMode: hasFlag(args.flags, "plan"),
        reasoning,
      });
  const harness = harnessSelection.selected;
  if (harness === "codex" && hasHooks) {
    const message = "Codex harness selected: hooks, permission rules and plan mode are not applied on this path. Use --harness legacy to run them.";
    if (json) writeJsonLine({ type: "code.harness.warning", ts: nowIso(), message });
    options.onEvent?.({ type: "harness.warning", message });
    if (!json && !options.onEvent) errorOutput.write(`${dim(message, supportsColor(errorOutput))}\n`);
  }
  const dataDir = resolveDataDir(getStringFlag(args.flags, "data-dir"));
  let memoryFrame = buildMemoryContextFrameSync(dataDir, taskText);
  // ① Recall: inject SOPs crystallized from past similar tasks (opt-in).
  if (skillCrystallizeEnabled()) {
    const recalled = recallSkills(taskText, loadSkills(dataDir));
    const recallFrame = formatSkillRecallFrame(recalled);
    if (recallFrame) {
      memoryFrame = memoryFrame ? `${recallFrame}\n\n${memoryFrame}` : recallFrame;
      if (json) writeJsonLine({ type: "code.skill.recalled", ts: nowIso(), titles: recalled.map((s) => s.title) });
    }
  }
  const resumePath = await resolveCodeResumePath(getStringFlag(args.flags, "resume"), dataDir);
  const resumeMessages = resumePath ? await loadResumeMessages(resumePath, liveEnabled() && harness !== "codex" ? Infinity : undefined) : [];
  const resumeDiag = resumePath ? summarizeResumeMessages(resumeMessages) : null;
  const resumeInfo = resumePath ? await readResumeSessionInfo(resumePath) : null;
  const resumePlan = resumePath ? extractLatestPlan(resumeMessages) : [];
  const saveSession = shouldSaveCodeSession(args, { json, mockBrain, resumePath });
  const sessionPath = getStringFlag(args.flags, "session") || resumePath;
  const title = getStringFlag(args.flags, "title") || taskText;
  let liveSessionPath = sessionPath;
  if (!json && !options.compact && !options.onEvent) {
    errorOutput.write(renderCodeTaskHeader({
      cwd: context.cwd,
      approval: mode.approval,
      sandbox: mode.sandbox,
      reasoning,
      maxSteps: stepBudget,
      mockBrain,
      fallbackProvider: cliProvider?.profile,
    }));
  }
  if (!json && !options.onEvent) {
    errorOutput.write(`${dim(`harness: ${harnessSelection.selected} · ${harnessSelection.reason}`, supportsColor(errorOutput))}\n`);
  }
  if (resumeDiag && !json && !options.compact && !options.onEvent) {
    if (resumeInfo?.firstPrompt) {
      errorOutput.write(`${t("code.resume.task", { task: truncateForResume(resumeInfo.firstPrompt) })}\n`);
    }
    let detail = "";
    if (resumeDiag.repairedTools > 0) detail += t("code.resume.repaired", { n: resumeDiag.repairedTools });
    if (resumeDiag.compacted) detail += t("code.resume.compacted");
    if (resumeDiag.tornLines > 0) detail += t("code.resume.torn", { n: resumeDiag.tornLines });
    errorOutput.write(`${t("code.resume.summary", { messages: resumeDiag.messages, detail })}\n`);
    if (resumePlan.length) {
      errorOutput.write(`${renderPlanCard(resumePlan.map((item) => ({
        status: item.status,
        text: item.content,
      })), supportsColor(errorOutput))}\n`);
    }
    if (resumeInfo?.cwd && path.resolve(resumeInfo.cwd) !== path.resolve(context.cwd)) {
      errorOutput.write(`${t("code.resume.cwdDrift", { saved: resumeInfo.cwd, current: context.cwd })}\n`);
    }
    // When we auto-picked the latest session, name a couple of recent alternatives
    // so resume is an informed choice, not a silent guess.
    if (["last", "latest"].includes((getStringFlag(args.flags, "resume") || "").trim())) {
      const others = (await listSessions(dataDir))
        .filter((entry) => path.resolve(entry.path) !== path.resolve(resumePath as string))
        .slice(0, 2);
      if (others.length) {
        const list = others.map((entry) => truncateForResume(entry.title || entry.firstMessage || entry.path, 40)).join(" · ");
        errorOutput.write(`${t("code.resume.others", { list })}\n`);
      }
    }
  }
  if (json) {
    writeJsonLine({ type: "code.task.started", ts: nowIso(), task: taskText, context, mediaPaths });
    writeJsonLine({ type: "code.harness.selected", ts: nowIso(), ...harnessSelection });
    if (resumePath) writeJsonLine({ type: "session.resumed", ts: nowIso(), path: resumePath, messages: resumeMessages.length, repairedTools: resumeDiag?.repairedTools ?? 0, compacted: resumeDiag?.compacted ?? false, tornLines: resumeDiag?.tornLines ?? 0, plan: resumePlan });
  }
  options.onEvent?.({ type: "harness.selected", ...harnessSelection });
  if (resumePath) options.onEvent?.({ type: "session.resumed", path: resumePath, messages: resumeMessages.length });

  if (mockBrain) {
    const text = renderMockCodeTask(taskText, context);
    options.onEvent?.({ type: "assistant.delta", text });
    options.onEvent?.({ type: "task.finished", ok: true, text, usageSummary: null });
    if (json) {
      writeJsonLine({ type: "assistant.delta", ts: nowIso(), text });
      writeJsonLine({ type: "code.task.finished", ts: nowIso(), ok: true });
    } else if (!options.onEvent) {
      process.stdout.write(renderAssistantBlock(text, renderCodeFooter({ context, mode, mockBrain, reasoning })));
    }
    if (saveSession) {
      const savedPath = await appendSessionTurn({ dataDir, sessionPath, cwd: context.cwd, title, prompt: taskText, assistant: text, modelProvider: "mock", modelId: "mock-brain" });
      await appendSessionMetadata({ dataDir, sessionPath: savedPath, data: { kind: "code_task", mock: true, cwd: context.cwd, images: mediaPaths, resumedFrom: resumePath || null } });
      options.onEvent?.({ type: "session.saved", path: savedPath });
      if (json) writeJsonLine({ type: "session.saved", ts: nowIso(), path: savedPath });
    }
    return 0;
  }

  const toolCtx: ToolRunContext = {
    cwd: cwd(args),
    approval: mode.approval,
    sandbox: mode.sandbox,
    timeoutMs: timeoutMs(args),
    signal: options.signal,
    planMode: hasFlag(args.flags, "plan"),
  };
  if (ultraEnabled(args)) {
    return runUltraCodeBranch({
      args,
      taskText,
      context,
      brainUrl,
      fallbackProvider: cliProvider?.profile,
      reasoning,
      json,
      toolCtx,
      stepBudget,
      mode,
      options,
      dataDir,
      saveSession,
      sessionPath,
      title,
      modelProvider: cliProvider?.profile.provider || "brain",
      modelId: cliProvider?.profile.model || "step-5-preview",
    });
  }
  let savedSessionPath: string | null = null;
  let rewindBeforeLine: number | null = null;
  const rewindSnapshots: Array<{ ref: string; restoreCommand: string }> = [];
  if (saveSession) {
    rewindBeforeLine = liveSessionPath ? (await readSessionLines(liveSessionPath).catch(() => [])).length : 0;
    liveSessionPath = await appendSessionLine({
      dataDir,
      sessionPath: liveSessionPath,
      cwd: context.cwd,
      title,
      line: { type: "user", content: taskText, data: { kind: "code_user_turn" } },
      modelProvider: cliProvider?.profile.provider || "brain",
      modelId: cliProvider?.profile.model || "step-5-preview",
    });
    if (json) writeJsonLine({ type: "session.checkpoint", ts: nowIso(), path: liveSessionPath, line: "user" });
    options.onEvent?.({ type: "session.checkpoint", path: liveSessionPath, line: "user" });
  }
  const liveContext = cliLive(cliProvider?.profile.model, liveSessionPath || undefined, undefined, dataDir);
  if (liveContext) options.onLive?.(liveContext);
  const loopInput: CodeAgentLoopInput = {
    liveContext,
    task: taskText,
    context,
    brainUrl,
    fallbackProvider: cliProvider?.profile,
    reasoning,
    json,
    maxSteps: stepBudget,
    toolCtx,
    input,
    output: errorOutput,
    imagePaths: mediaPaths,
    resumeMessages,
    memoryFrame,
    onEvent: (event) => {
      if (event.type === "snapshot") rewindSnapshots.push({ ref: event.ref, restoreCommand: event.restoreCommand });
      options.onEvent?.(event);
    },
    requestApproval: options.requestApproval,
    signal: options.signal,
    codexProtocol: harnessSelection.protocol,
    onCheckpoint: saveSession && liveSessionPath
      ? async (line) => {
          liveSessionPath = await appendSessionLine({
            dataDir,
            sessionPath: liveSessionPath,
            cwd: context.cwd,
            title,
            line,
            modelProvider: cliProvider?.profile.provider || "brain",
            modelId: cliProvider?.profile.model || "step-5-preview",
          });
          if (json) writeJsonLine({ type: "session.checkpoint", ts: nowIso(), path: liveSessionPath, line: line.type });
          options.onEvent?.({ type: "session.checkpoint", path: liveSessionPath, line: line.type });
        }
      : undefined,
  };
  const final = harness === "codex"
    ? await runCodexHarnessLoop(loopInput)
    : await runCodeAgentLoop(loopInput);
  if (saveSession) {
    savedSessionPath = await persistCodeTask({
      dataDir, liveSessionPath, sessionPath, cwd: context.cwd, title, task: taskText, text: final.text,
      modelProvider: cliProvider?.profile.provider || 'brain', modelId: cliProvider?.profile.model || 'step-5-preview',
      rewindBeforeLine, snapshots: rewindSnapshots,
      onAssistantCheckpoint: (savedPath) => {
        if (json) writeJsonLine({ type: 'session.checkpoint', ts: nowIso(), path: savedPath, line: 'assistant' });
        options.onEvent?.({ type: 'session.checkpoint', path: savedPath, line: 'assistant' });
      },
      metadata: {
        kind: "code_task",
        cwd: context.cwd,
        images: mediaPaths,
        reasoning,
        maxSteps: stepBudget,
        maxStepsReached: final.maxStepsReached,
        harness,
        harnessRequested: harnessSelection.requested,
        harnessReason: harnessSelection.reason,
        harnessProtocol: harnessSelection.protocol || null,
        runId: final.runId,
        terminal: final.terminal,
        cacheDiagnostics: computeCodeContextLayerDiagnostics(buildCodeRuntimeFrames({ context, toolCtx, memoryFrame }), resumeMessages.length),
        usageSummary: final.usageSummary,
        usageRecords: final.usageRecords,
        resumedFrom: resumePath || null,
      },
    });
    options.onEvent?.({ type: "session.saved", path: savedSessionPath });
    if (json) writeJsonLine({ type: "session.saved", ts: nowIso(), path: savedSessionPath });
  }
  const resumeCommand = final.maxStepsReached && savedSessionPath
    ? resumeCommandForSession(savedSessionPath)
    : null;
  const durationMs = Date.now() - runStartedAt;
  const stopReason = final.maxStepsReached ? "max_steps" : final.terminal.code;
  options.onEvent?.({
    type: "task.finished",
    ok: final.terminal.ok,
    text: final.text,
    usageSummary: final.usageSummary,
    runId: final.runId,
    code: final.terminal.code,
    resumable: final.terminal.resumable,
    partial: final.terminal.partial,
    maxStepsReached: final.maxStepsReached,
    resumeCommand: resumeCommand || undefined,
    sessionPath: savedSessionPath,
    permissionDenials: final.permissionDenials,
    stopReason,
    durationMs,
  });
  // ② Crystallize: on a clean success, distill the trace into a reusable SOP (opt-in, best-effort).
  if (skillCrystallizeEnabled() && !final.maxStepsReached && final.text.trim()) {
    try {
      const distillText = await collectOneCompletion(brainUrl, cliProvider?.profile, reasoning, buildDistillPrompt(taskText, final.text));
      const draft = parseDistilledSkill(distillText, taskText);
      if (draft) {
        appendSkill(dataDir, { ...draft, id: randomUUID(), createdAt: new Date().toISOString() });
        if (json) writeJsonLine({ type: "code.skill.crystallized", ts: nowIso(), title: draft.title });
        options.onEvent?.({ type: "tool.progress", message: `crystallized SOP: ${draft.title}` });
      }
    } catch {
      // Distillation is best-effort — never fail an already-successful task over it.
    }
  }
  if (json) {
    if (final.text.trim()) writeJsonLine({ type: "assistant.delta", ts: nowIso(), text: final.text });
    writeJsonLine({
      type: "code.task.finished",
      ts: nowIso(),
      ok: final.terminal.ok,
      runId: final.runId,
      code: final.terminal.code,
      resumable: final.terminal.resumable,
      partial: final.terminal.partial,
      contentReturned: !!final.text.trim(),
      stop_reason: stopReason,
      duration_ms: durationMs,
      api_calls: final.usageRecords.length,
      permission_denials: final.permissionDenials,
      ...(final.usageSummary ? { usageSummary: final.usageSummary } : {}),
      ...(savedSessionPath ? { sessionPath: savedSessionPath } : {}),
      ...(resumeCommand ? { resumeCommand } : {}),
    });
  } else if (!options.onEvent) {
    const answer = [
      renderMarkdown(final.text.trim() || "(no answer)", supportsColor(output)),
      resumeCommand ? t("code.resume.maxSteps", { command: resumeCommand }) : "",
    ].filter(Boolean).join("\n\n");
    process.stdout.write(renderAssistantBlock(answer, renderCodeFooter({
      context,
      mode,
      mockBrain,
      reasoning,
      fallbackProvider: cliProvider?.profile,
      usage: final.usageSummary,
    })));
  }
  return final.maxStepsReached ? 2 : 0;
}
