// Derived from Penro Loop v1.2.0 by Xiangjin Xie (muzhi-xie/penro-loop).
// Apache-2.0, see NOTICE and LICENSE-PENRO. Adapted for DSH Live Compact.

export const DEFAULT_ACTIVE_WORK_HYSTERESIS = 2;

export const lightModel = { preset: "latest", lambda: 2, fidelityContract: true };

export const fidelityContract = [
  "Preserve the latest request and all binding constraints.",
  "Keep exact names, numbers, units and source references.",
  "Distinguish observations from assumptions and proposals.",
  "Record unresolved questions, failures and next actions.",
  "Check original evidence before correcting a fact.",
].join("\n");

export function resolvePreset(value = process.env.PENRO_PRESET ?? "latest") {
  if (value === "vnext") return "latest";
  if (value === "latest" || value === "paper-v1" || value === "experimental") return value;
  throw Error("Unknown preset. Choose latest, vnext, experimental or paper-v1.");
}

export function policySettings(options = {}, defaultLambda = 1) {
  const preset = resolvePreset(options.preset);
  if (preset === "paper-v1")
    return { preset, lambda: 1, activeWorkHysteresis: DEFAULT_ACTIVE_WORK_HYSTERESIS, rentCost: undefined };
  const { lambda, conservatism, rentCost, activeWorkHysteresis = DEFAULT_ACTIVE_WORK_HYSTERESIS } = options;
  if (!Number.isFinite(activeWorkHysteresis) || activeWorkHysteresis <= 0)
    throw Error("Invalid activeWorkHysteresis: expected a positive finite number");
  if (lambda !== undefined && conservatism !== undefined && lambda !== conservatism)
    throw Error("Conflicting conservatism and lambda");
  const multiplier = conservatism ?? lambda ?? defaultLambda;
  if (!Number.isFinite(multiplier) || multiplier <= 0) throw Error("Invalid conservatism");
  if (rentCost !== undefined && typeof rentCost !== "function") throw Error("Invalid rentCost");
  return { preset, lambda: multiplier, activeWorkHysteresis, rentCost };
}
