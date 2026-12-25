import { applyReasoningToBody, type ReasoningOptions } from "./reasoning.js";
import { modelStreamFetch } from "../../shared/model-stream-fetch.js";
import type { ChatContentPart } from "./media.js";
import type { CliProviderProfile } from "./provider-profile.js";
import { t } from "./i18n.js";
import { registerRemoteBrainDevice, signedBrainHeaders } from "./brain-auth.js";
import { brainEndpointUrl } from "./brain-url.js";
import { createRequestDeadline } from '../../shared/request-deadline.js';
import { createTimedSignal } from '../../shared/model-stream-timeout.js';
import { readModelCallTimeouts, resolveModelCallTimeouts, cliBrainHeaderTimeout } from '../../core/agent-runtime/model-call-timeouts.js';

export interface BrainChatRequest {
  brainUrl: string;
  prompt?: string;
  messages?: ChatMessage[];
  reasoning: ReasoningOptions;
  fallbackProvider?: CliProviderProfile | null;
  tools?: ChatToolDefinition[];
  toolChoice?: "none";
  signal?: AbortSignal;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | ChatContentPart[];
  tool_call_id?: string;
  name?: string;
  tool_calls?: ChatAssistantToolCall[];
}

export interface ChatAssistantToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface ChatToolDefinition {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: unknown;
  };
}

export type BrainStreamEvent =
  | { type: "assistant.delta"; text: string }
  | { type: "reasoning.delta"; text: string; hidden?: boolean }
  | { type: "tool_call.delta"; index: number; id?: string; name?: string; arguments?: string }
  | { type: "provider"; activeProvider: string; fallbackFrom?: Array<{ id: string; reason?: string }> }
  | { type: "tool_progress"; event: string; name: string; ms?: number; ok?: boolean; summary?: string; details?: string[]; argsSummary?: string; toolCall?: unknown; result?: string }
  | { type: "review_start"; reviewId: string; reviewerName?: string; reviewerModelLabel?: string; autoReview?: boolean; reviewMode?: string | null; triggerReasons?: string[] }
  | { type: "review_progress"; reviewId: string; stage?: string; findingsCount?: number; verdict?: string; workflowGate?: string; autoReview?: boolean; reviewMode?: string | null; triggerReasons?: string[] }
  | { type: "review_result"; reviewId: string; content?: string; error?: string; reviewerName?: string; reviewerModelLabel?: string; autoReview?: boolean; reviewMode?: string | null; triggerReasons?: string[]; structured?: Record<string, unknown>; secondOpinion?: Record<string, unknown>; fallbackNote?: string }
  | { type: "brain.error"; error: string; code?: string }
  | { type: "usage"; usage: unknown }
  | { type: "done"; finishReason?: string | null };

export class BrainConnectionError extends Error {
  readonly brainUrl: string;

  constructor(brainUrl: string, cause: unknown) {
    super(formatBrainConnectionError(brainUrl, cause), { cause });
    this.name = "BrainConnectionError";
    this.brainUrl = brainUrl;
  }
}

export class BrainUnavailableError extends Error {
  readonly brainUrl: string;
  readonly status: number;

  constructor(brainUrl: string, status: number, statusText: string) {
    super(`Brain request failed: ${status} ${statusText}`.trim());
    this.name = "BrainUnavailableError";
    this.brainUrl = brainUrl;
    this.status = status;
  }
}

export class BrainStreamInterruptedError extends Error {
  readonly brainUrl: string;

  constructor(brainUrl: string, cause: unknown) {
    const detail = cause instanceof Error && cause.message ? ` (${cause.message})` : "";
    super(`Brain stream interrupted before completion${detail}`);
    this.name = "BrainStreamInterruptedError";
    this.brainUrl = brainUrl;
  }
}

export function formatBrainRecoveryHint(error: unknown): string {
  if (error instanceof BrainConnectionError) {
    return t("brain.recovery.offline");
  }
  return error instanceof Error ? error.message : String(error);
}

export async function checkBrainReachable(brainUrl: string, timeoutMs = 350): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(brainEndpointUrl(brainUrl, "/health"), {
      method: "GET",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export function parseSsePayloads(chunk: string): string[] {
  const payloads: string[] = [];
  for (const block of chunk.split(/\n\n+/)) {
    const dataLines = block
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart());
    if (dataLines.length) payloads.push(dataLines.join("\n"));
  }
  return payloads;
}

export function parseBrainStreamPayload(payload: string): BrainStreamEvent[] {
  if (!payload || payload === "[DONE]") return [{ type: "done" }];
  const parsed = JSON.parse(payload) as {
    object?: string;
    meta?: { active_provider?: unknown; fallback_from?: unknown };
    tool_progress?: { event?: unknown; name?: unknown; ms?: unknown; ok?: unknown; summary?: unknown; details?: unknown; args_summary?: unknown; argsSummary?: unknown; tool_call?: unknown; result?: unknown };
    error?: unknown;
    code?: unknown;
    type?: unknown;
    reviewId?: unknown;
    reviewerName?: unknown;
    reviewerModelLabel?: unknown;
    autoReview?: unknown;
    reviewMode?: unknown;
    triggerReasons?: unknown;
    stage?: unknown;
    findingsCount?: unknown;
    verdict?: unknown;
    workflowGate?: unknown;
    content?: unknown;
    structured?: unknown;
    secondOpinion?: unknown;
    fallbackNote?: unknown;
    choices?: Array<{
      delta?: {
        content?: unknown;
        reasoning_content?: unknown;
        reasoning?: unknown;
        tool_calls?: unknown;
        toolCalls?: unknown;
        function_call?: unknown;
        functionCall?: unknown;
      };
      finish_reason?: string | null;
    }>;
    usage?: unknown;
  };
  const events: BrainStreamEvent[] = [];
  const rawType = typeof parsed.type === "string" ? parsed.type : typeof parsed.object === "string" ? parsed.object : "";
  const reviewId = typeof parsed.reviewId === "string" ? parsed.reviewId : "";
  const reviewCommon = () => ({
    reviewId,
    autoReview: typeof parsed.autoReview === "boolean" ? parsed.autoReview : undefined,
    reviewMode: typeof parsed.reviewMode === "string" ? parsed.reviewMode : null,
    triggerReasons: Array.isArray(parsed.triggerReasons)
      ? parsed.triggerReasons.filter((reason): reason is string => typeof reason === "string" && !!reason.trim())
      : undefined,
  });
  if (reviewId && (rawType === "review_start" || rawType === "lynn.review_start")) {
    events.push({
      type: "review_start",
      ...reviewCommon(),
      reviewerName: typeof parsed.reviewerName === "string" ? parsed.reviewerName : undefined,
      reviewerModelLabel: typeof parsed.reviewerModelLabel === "string" ? parsed.reviewerModelLabel : undefined,
    });
  }
  if (reviewId && (rawType === "review_progress" || rawType === "lynn.review_progress")) {
    events.push({
      type: "review_progress",
      ...reviewCommon(),
      stage: typeof parsed.stage === "string" ? parsed.stage : undefined,
      findingsCount: typeof parsed.findingsCount === "number" ? parsed.findingsCount : undefined,
      verdict: typeof parsed.verdict === "string" ? parsed.verdict : undefined,
      workflowGate: typeof parsed.workflowGate === "string" ? parsed.workflowGate : undefined,
    });
  }
  if (reviewId && (rawType === "review_result" || rawType === "lynn.review_result")) {
    events.push({
      type: "review_result",
      ...reviewCommon(),
      reviewerName: typeof parsed.reviewerName === "string" ? parsed.reviewerName : undefined,
      reviewerModelLabel: typeof parsed.reviewerModelLabel === "string" ? parsed.reviewerModelLabel : undefined,
      content: typeof parsed.content === "string" ? parsed.content : undefined,
      error: typeof parsed.error === "string" ? parsed.error : undefined,
      structured: parsed.structured && typeof parsed.structured === "object" && !Array.isArray(parsed.structured)
        ? parsed.structured as Record<string, unknown>
        : undefined,
      secondOpinion: parsed.secondOpinion && typeof parsed.secondOpinion === "object" && !Array.isArray(parsed.secondOpinion)
        ? parsed.secondOpinion as Record<string, unknown>
        : undefined,
      fallbackNote: typeof parsed.fallbackNote === "string" ? parsed.fallbackNote : undefined,
    });
  }
  if (parsed.object === "lynn.provider") {
    const activeProvider = typeof parsed.meta?.active_provider === "string" ? parsed.meta.active_provider : "";
    const fallbackFrom = Array.isArray(parsed.meta?.fallback_from)
      ? parsed.meta.fallback_from
          .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === "object")
          .map((entry) => ({
            id: typeof entry.id === "string" ? entry.id : "",
            reason: typeof entry.reason === "string" ? entry.reason : undefined,
          }))
          .filter((entry) => entry.id)
      : undefined;
    if (activeProvider) events.push({ type: "provider", activeProvider, fallbackFrom });
  }
  if (parsed.object === "lynn.tool_progress") {
    const progress = parsed.tool_progress || {};
    const event = typeof progress.event === "string" ? progress.event : "";
    const name = typeof progress.name === "string" ? progress.name : "";
    if (event && name) {
      events.push({
        type: "tool_progress",
        event,
        name,
        ms: typeof progress.ms === "number" ? progress.ms : undefined,
        ok: typeof progress.ok === "boolean" ? progress.ok : undefined,
        argsSummary: typeof progress.args_summary === "string" && progress.args_summary ? progress.args_summary : typeof progress.argsSummary === "string" && progress.argsSummary ? progress.argsSummary : undefined,
        summary: typeof progress.summary === "string" && progress.summary ? progress.summary : undefined,
        details: Array.isArray(progress.details) ? progress.details.filter((line): line is string => typeof line === "string" && !!line.trim()) : undefined,
        ...(progress.tool_call ? { toolCall: progress.tool_call } : {}),
        ...(typeof progress.result === "string" ? { result: progress.result } : {}),
      });
    }
  }
  if (parsed.object === "lynn.error" || (parsed.error && !parsed.choices)) {
    events.push({
      type: "brain.error",
      error: typeof parsed.error === "string" ? parsed.error : "Brain returned an error",
      code: typeof parsed.code === "string" ? parsed.code : undefined,
    });
  }
  for (const choice of parsed.choices || []) {
    const delta = choice.delta || {};
    if (typeof delta.reasoning_content === "string" && delta.reasoning_content) {
      events.push({ type: "reasoning.delta", text: delta.reasoning_content, hidden: true });
    } else if (typeof delta.reasoning === "string" && delta.reasoning) {
      events.push({ type: "reasoning.delta", text: delta.reasoning, hidden: true });
    }
    if (typeof delta.content === "string" && delta.content) {
      events.push({ type: "assistant.delta", text: delta.content });
    }
    for (const toolCall of parseToolCallDeltas(delta)) events.push(toolCall);
    if (choice.finish_reason) {
      events.push({ type: "done", finishReason: choice.finish_reason });
    }
  }
  if (parsed.usage) events.push({ type: "usage", usage: parsed.usage });
  return events;
}

function parseToolCallDeltas(delta: Record<string, unknown>): Array<Extract<BrainStreamEvent, { type: "tool_call.delta" }>> {
  const events: Array<Extract<BrainStreamEvent, { type: "tool_call.delta" }>> = [];
  const toolCalls = delta.tool_calls ?? delta.toolCalls;
  if (Array.isArray(toolCalls)) {
    for (const [fallbackIndex, raw] of toolCalls.entries()) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const record = raw as Record<string, unknown>;
      const fn = record.function && typeof record.function === "object" && !Array.isArray(record.function)
        ? record.function as Record<string, unknown>
        : {};
      const index = typeof record.index === "number" && Number.isFinite(record.index) ? record.index : fallbackIndex;
      events.push({
        type: "tool_call.delta",
        index,
        id: typeof record.id === "string" ? record.id : undefined,
        name: typeof fn.name === "string" ? fn.name : typeof record.name === "string" ? record.name : undefined,
        arguments: typeof fn.arguments === "string" ? fn.arguments : typeof record.arguments === "string" ? record.arguments : undefined,
      });
    }
  }
  const functionCall = delta.function_call ?? delta.functionCall;
  if (functionCall && typeof functionCall === "object" && !Array.isArray(functionCall)) {
    const fn = functionCall as Record<string, unknown>;
    events.push({
      type: "tool_call.delta",
      index: 0,
      name: typeof fn.name === "string" ? fn.name : undefined,
      arguments: typeof fn.arguments === "string" ? fn.arguments : undefined,
    });
  }
  return events;
}

export async function* streamBrainChat(request: BrainChatRequest): AsyncGenerator<BrainStreamEvent> {
  yield* streamLynnChat(request);
}

export async function* streamLynnChat(request: BrainChatRequest): AsyncGenerator<BrainStreamEvent> {
  const attempts = brainRetryAttempts();
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      let sawAssistantOutput = false;
      for await (const event of streamBrainOnlyChat(request)) {
        if (event.type === "assistant.delta" || event.type === "reasoning.delta" || event.type === "tool_call.delta") {
          sawAssistantOutput = true;
        }
        if (event.type === "brain.error" && request.fallbackProvider && !sawAssistantOutput && isRecoverableBrainStreamError(event)) {
          yield* streamDirectProviderChat(request, request.fallbackProvider);
          return;
        }
        yield event;
      }
      return;
    } catch (error) {
      if (request.signal?.aborted) throw request.signal.reason || error;
      lastError = error;
      if (error instanceof BrainStreamInterruptedError && attempt < attempts) {
        await sleep(brainRetryDelayMs(attempt), request.signal);
        continue;
      }
      if ((error instanceof BrainConnectionError || error instanceof BrainUnavailableError || error instanceof BrainStreamInterruptedError) && request.fallbackProvider) {
        yield* streamDirectProviderChat(request, request.fallbackProvider);
        return;
      }
      throw error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function isRecoverableBrainStreamError(event: Extract<BrainStreamEvent, { type: "brain.error" }>): boolean {
  return /all providers failed/i.test(event.error) || event.code === "all_providers_failed";
}

async function* streamBrainOnlyChat(request: BrainChatRequest): AsyncGenerator<BrainStreamEvent> {
  yield* streamWithTimeouts(request, 'brain', streamBrainOnlyChatBody);
}

async function* streamWithTimeouts(
  request: BrainChatRequest,
  provider: string,
  stream: (request: BrainChatRequest, activity: () => void) => AsyncGenerator<BrainStreamEvent>,
): AsyncGenerator<BrainStreamEvent> {
  const timed = createTimedSignal(request.signal, resolveModelCallTimeouts(readModelCallTimeouts(), provider));
  try {
    yield* stream({ ...request, signal: timed.signal }, timed.activity);
  } catch (error) {
    throw timed.timeoutError() || error;
  } finally { timed.cleanup(); }
}

async function* streamBrainOnlyChatBody(request: BrainChatRequest, activity: () => void): AsyncGenerator<BrainStreamEvent> {
  const messages = request.messages || (request.prompt ? [{ role: "user" as const, content: request.prompt }] : []);
  if (!messages.length) {
    throw new Error("Brain request requires a prompt or messages");
  }
  const body = applyReasoningToBody({
    model: "step-5-preview",
    stream: true,
    ...(request.toolChoice === "none" ? { tool_choice: "none" } : request.tools?.length ? { tools: request.tools, tool_choice: "auto" } : {}),
    messages,
  }, request.reasoning);

  const response = await fetchBrainResponseWithRetry(request, body);
  if (!response.ok) {
    if (isRecoverableBrainStatus(response.status)) {
      throw new BrainUnavailableError(request.brainUrl, response.status, response.statusText);
    }
    throw new Error(`Brain request failed: ${response.status} ${response.statusText}`.trim());
  }
  if (!response.body) {
    throw new BrainUnavailableError(request.brainUrl, response.status, "missing response body");
  }

  const decoder = new TextDecoder();
  let buffer = "";
  let emittedContentfulEvent = false;
  const reader = response.body.getReader();
  let completed = false;
  try {
    while (true) {
      const { value: chunk, done } = await reader.read();
      request.signal?.throwIfAborted();
      if (done) {
        completed = true;
        break;
      }
      buffer += decoder.decode(chunk, { stream: true });
      if (chunk.byteLength > 0) activity();
      const split = buffer.split(/\n\n+/);
      buffer = split.pop() || "";
      for (const block of split) {
        for (const payload of parseSsePayloads(`${block}\n\n`)) {
          if (payload === '[DONE]') { yield { type: 'done' }; return; }
          for (const event of parseBrainStreamPayload(payload)) {
            if (isContentfulStreamEvent(event)) emittedContentfulEvent = true;
            yield event;
          }
        }
      }
    }
  } catch (error) {
    if (!emittedContentfulEvent) throw new BrainStreamInterruptedError(request.brainUrl, error);
    throw error;
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  buffer += decoder.decode();
  for (const payload of parseSsePayloads(buffer)) {
    for (const event of parseBrainStreamPayload(payload)) {
      if (isContentfulStreamEvent(event)) emittedContentfulEvent = true;
      yield event;
    }
  }
}

function isContentfulStreamEvent(event: BrainStreamEvent): boolean {
  return event.type === "assistant.delta" || event.type === "reasoning.delta" || event.type === "tool_call.delta";
}

async function fetchBrainResponseWithRetry(request: BrainChatRequest, body: Record<string, unknown>): Promise<Response> {
  const attempts = brainRetryAttempts();
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchBrainResponseOnce(request, body);
      if (!response.ok && isRecoverableBrainStatus(response.status) && attempt < attempts) {
        lastError = new BrainUnavailableError(request.brainUrl, response.status, response.statusText);
        await sleep(brainRetryDelayMs(attempt), request.signal);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
      // Fetch rejects forbidden ports locally. Retrying the same URL can
      // never reach Brain, so let an already configured provider handle it.
      const cause = error instanceof BrainConnectionError ? error.cause : error;
      if (cause instanceof TypeError && cause.cause instanceof Error && cause.cause.message === "bad port") break;
      if (attempt >= attempts) break;
      await sleep(brainRetryDelayMs(attempt), request.signal);
    }
  }
  throw new BrainConnectionError(request.brainUrl, lastError);
}

async function fetchBrainResponseOnce(request: BrainChatRequest, body: Record<string, unknown>): Promise<Response> {
  let response: Response;
  const headerTimeout = cliBrainHeaderTimeout(!!request.fallbackProvider);
  const deadline = createRequestDeadline(headerTimeout.timeoutMs, request.signal, new Error(`Brain response headers timed out（连接/响应头等待）after ${headerTimeout.timeoutMs}ms; source=${headerTimeout.source}. 调整 LYNN_CLI_BRAIN_TIMEOUT_MS（250–30000ms）；Lynn doctor --offline 可查看所有本进程超时。`));
  const signal = deadline.signal;
  try {
    response = await modelStreamFetch(brainEndpointUrl(request.brainUrl, "/v1/chat/completions"), {
      method: "POST",
      headers: { "content-type": "application/json", ...signedBrainHeaders({ pathname: "/v1/chat/completions" }) },
      body: JSON.stringify(body),
      signal,
    });
    if (response.status === 401) {
      const registered = await registerRemoteBrainDevice(request.brainUrl);
      if (registered) {
        response = await modelStreamFetch(brainEndpointUrl(request.brainUrl, "/v1/chat/completions"), {
          method: "POST",
          headers: { "content-type": "application/json", ...signedBrainHeaders({ pathname: "/v1/chat/completions" }) },
          body: JSON.stringify(body),
          signal,
        });
      }
    }
  } catch (error) {
    if (request.signal?.aborted) throw request.signal.reason || error;
    throw new BrainConnectionError(request.brainUrl, error);
  } finally {
    // This timeout protects connection/header establishment only. Once fetch()
    // resolves, an SSE response may legitimately stream for several minutes.
    deadline.dispose();
  }
  return response;
}

export async function* streamDirectProviderChat(request: BrainChatRequest, provider: CliProviderProfile): AsyncGenerator<BrainStreamEvent> {
  yield* streamWithTimeouts(request, provider.provider, (timedRequest, activity) => streamDirectProviderChatBody(timedRequest, provider, activity));
}

async function* streamDirectProviderChatBody(request: BrainChatRequest, provider: CliProviderProfile, activity: () => void): AsyncGenerator<BrainStreamEvent> {
  const messages = request.messages || (request.prompt ? [{ role: "user" as const, content: request.prompt }] : []);
  if (!messages.length) {
    throw new Error("Provider request requires a prompt or messages");
  }
  const body = applyDirectProviderReasoningToBody({
    model: provider.model,
    stream: true,
    stream_options: { include_usage: true },
    ...(request.toolChoice === "none" ? { tool_choice: "none" } : request.tools?.length ? { tools: request.tools, tool_choice: "auto" } : {}),
    messages,
  }, request.reasoning);
  let response: Response;
  try {
    response = await modelStreamFetch(chatCompletionsUrl(provider.baseUrl), {
      method: "POST",
      headers: providerHeaders(provider),
      body: JSON.stringify(body),
      signal: request.signal,
    });
  } catch (error) {
    throw new Error(`CLI BYOK provider request failed (${provider.provider}): ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => "");
    throw new Error(`CLI BYOK provider request failed: ${response.status} ${response.statusText}${detail ? ` · ${detail.slice(0, 240)}` : ""}`.trim());
  }

  yield { type: "provider", activeProvider: `cli-byok:${provider.provider}`, fallbackFrom: [{ id: "brain", reason: "offline" }] };

  const decoder = new TextDecoder();
  let buffer = "";
  const reader = response.body.getReader();
  let completed = false;
  try {
    while (true) {
      const { value: chunk, done } = await reader.read();
      request.signal?.throwIfAborted();
      if (done) {
        completed = true;
        break;
      }
      buffer += decoder.decode(chunk, { stream: true });
      if (chunk.byteLength > 0) activity();
      const split = buffer.split(/\n\n+/);
      buffer = split.pop() || "";
      for (const block of split) {
        for (const payload of parseSsePayloads(`${block}\n\n`)) {
          if (payload === '[DONE]') { yield { type: 'done' }; return; }
          for (const event of parseBrainStreamPayload(payload)) yield event;
        }
      }
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  buffer += decoder.decode();
  for (const payload of parseSsePayloads(buffer)) {
    for (const event of parseBrainStreamPayload(payload)) yield event;
  }
}

export function chatCompletionsUrl(baseUrl: string): URL {
  const url = new URL(baseUrl);
  const cleanPath = url.pathname.replace(/\/+$/, "");
  url.pathname = cleanPath.endsWith("/chat/completions") ? cleanPath : `${cleanPath}/chat/completions`;
  return url;
}

function brainRetryAttempts(): number {
  const raw = process.env.LYNN_CLI_BRAIN_RETRY_ATTEMPTS;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  if (Number.isFinite(parsed) && parsed >= 1) return Math.min(5, parsed);
  return 3;
}

function brainRetryDelayMs(attempt: number): number {
  const raw = process.env.LYNN_CLI_BRAIN_RETRY_BASE_MS;
  const parsed = raw ? Number.parseInt(raw, 10) : NaN;
  const base = Number.isFinite(parsed) && parsed >= 0 ? parsed : 500;
  const jitter = base > 0 ? Math.floor(Math.random() * Math.min(250, base)) : 0;
  return Math.min(5_000, base * (2 ** Math.max(0, attempt - 1)) + jitter);
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason || new Error("Request cancelled"));
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason || new Error("Request cancelled"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isRecoverableBrainStatus(status: number): boolean {
  return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500;
}

function providerHeaders(provider: CliProviderProfile): Record<string, string> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  return headers;
}

function applyDirectProviderReasoningToBody(body: Record<string, unknown>, options: ReasoningOptions): Record<string, unknown> {
  if (options.effort === "auto" || options.effort === "off") return body;
  body.reasoning_effort = options.effort;
  return body;
}

function formatBrainConnectionError(brainUrl: string, error: unknown): string {
  const detail = error instanceof Error && error.message ? ` (${error.message})` : "";
  return [
    t("brain.connection.error", { brainUrl, detail }),
    t("brain.connection.recovery"),
    t("brain.connection.byok"),
  ].join(" ");
}
