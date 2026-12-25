import { DEFAULT_ACTIVE_WORK_HYSTERESIS, resolvePreset } from "./penro-presets.js";

// Adapted from DSH Live Compact for Pi's projected AssistantMessage blocks.
export function settings(env = process.env) {
  const enabled = key => !/^(0|false|off)$/i.test(env["PI_LIVE_COMPACT_" + key]?.trim());
  const level = env.PI_LIVE_COMPACT_FOLD_CONSERVATISM?.trim().toLowerCase();
  const mode = env.PI_LIVE_COMPACT_APPEND_ONLY_GUARD?.trim().toLowerCase();
  const floor = Number(env.PI_LIVE_COMPACT_INGRESS_MIN_TOKENS);
  const hysteresis = Number(env.PI_LIVE_COMPACT_HYSTERESIS);
  const preset = resolvePreset(env.PI_LIVE_COMPACT_PRESET?.trim() || env.PENRO_PRESET?.trim() || "latest");
  return {
    preset,
    activeWorkHysteresis: Number.isFinite(hysteresis) && hysteresis > 0 ? hysteresis : DEFAULT_ACTIVE_WORK_HYSTERESIS,
    localCut: enabled("LOCAL_CUT"),
    ingressOffload: enabled("INGRESS_OFFLOAD"),
    ingressMinTokens: Number.isSafeInteger(floor) && floor > 0 ? floor : 0,
    stageFold: enabled("STAGE_FOLD"),
    foldConservatism: ["light", "standard"].includes(level) ? level
      : Number.isFinite(+level) && +level > 0 ? +level : "auto",
    appendOnlyGuard: ["on", "off"].includes(mode) ? mode : "auto",
  };
}

function protectedMessage(message) {
  if (message?.role !== "assistant" || !Array.isArray(message.content)) return false;
  return message.content.some(block =>
    block?.type === "redacted_thinking" ||
    (["reasoning", "thinking"].includes(block?.type) &&
      [block.signature, block.thinkingSignature, block.encrypted_content, block.encryptedContent]
        .some(value => typeof value === "string" && value.trim())));
}

export function appendOnlyReason(mode, model, messages) {
  if (mode === "on") return "forced";
  if (mode === "off") return;
  if (messages.some(protectedMessage)) return "protected-replay";
  const name = String(model?.id ?? "").split("/").at(-1);
  const match = /^gpt-(\d+)(?:\.(\d+))?/i.exec(name);
  if (/^(?:o3|o4)\b/i.test(name) || (match && (+match[1] > 6 || (+match[1] === 6 && +match[2] >= 2)))) {
    if (/(?:^|-)responses$/i.test(model?.api ?? "")) return "responses";
  }
}
