// Derived from Penro Loop v1.2.0 by Xiangjin Xie (muzhi-xie/penro-loop).
// Apache-2.0, see NOTICE and LICENSE-PENRO. Adapted for DSH Live Compact.
/**
 * Bounded Cold-Start & Online-Adaptive Estimators for Penro Loop paper-v1
 *
 * Isolates all empirical cold-start priors, online smoothing, Winsorization,
 * and strict [min, max] anti-oscillation clamps away from economic decision logic.
 */

import { DEFAULT_ACTIVE_WORK_HYSTERESIS, resolvePreset } from "./penro-presets.js";

/**
 * Centralized Prior & Constant Registry (Zero inline magic numbers outside this table).
 * Cold-start priors are measured from real conversation and coding logs and adapted online.
 */
export const POLICY_PRIORS = {
  // --- [Empirical Cold-Start Prior & Anti-Oscillation Bounds] ---
  INIT_REUSE_TAU: 10, // cold-start reuse horizon in steps (p50=6-7 => exp(-7/10)=0.5)
  TAU_MIN: 4, // lower bound on reuse horizon (prevents collapsing on tiny bursts)
  TAU_MAX: 40, // upper bound on reuse horizon (prevents outlier lockup)
  TAU_MAX_STEP_DELTA: 8, // max single-update step change in tau (anti-oscillation damping)
  EWMA_TAU_ALPHA: 0.25, // smooth online adaptation rate for tau
  ARCHIVE_FEEDBACK_DECAY: 0.9,
  ARCHIVE_MISS_BOOST: 1.35, // upward tau nudge when model reads back a compressed archive entry

  INIT_STEP_DELTAS: [480, 915, 1584, 2024], // measured p50/p75/p90/p95 step sizes
  DELTA_WINDOW_LEN: 20, // sliding window size for online step-size quantiles

  INIT_OFFLOAD_ALPHA: 1, // Beta-Binomial cold-start alpha (q0 = 1/(1+9) = 0.10; measured Coding 1.2%, Conversation-Discount 14.6%)
  INIT_OFFLOAD_BETA: 9, // Beta-Binomial cold-start beta
  OFFLOAD_MAX_EFFECTIVE_N: 20, // sliding effective sample cap (prevents late-session freeze)
  DEFAULT_PREVIEW_TOKENS: 650,
  PREVIEW_METADATA_FLOOR_TOKENS: 90,
  DEFAULT_RELOAD_SLICE_TOKENS: 1000,
  MIN_PAYBACK_CALLS: 20,
  PAYBACK_TAU_MULT: 3,
  ERROR_INGRESS_FLOOR_TOKENS: 8000,
  OFFLOAD_Q_MAX: 0.85, // upper bound on offload re-read probability
  MAX_CARRY_STEPS: 128,

  INIT_COMPACT_OUT: 1000, // cold-start compaction output tokens
  COMPACT_OUT_MIN: 300, // lower bound on expected compaction output
  COMPACT_OUT_MAX: 4500, // upper bound on expected compaction output
  INIT_SUMMARY_RATIO: 0.08, // cold-start summary compression ratio
  SUMMARY_RATIO_MIN: 0.03, // lower bound (pure-delete never pulls ratio to 0)
  SUMMARY_RATIO_MAX: 0.35, // upper bound on summary retention ratio
  INIT_FOLD_RATIO: 0.4, // cold-start summary fold retention ratio
  FOLD_RATIO_MIN: 0.15, // lower bound on fold retention ratio
  FOLD_RATIO_MAX: 0.7, // upper bound on fold retention ratio
  EWMA_RATIO_ALPHA: 0.3, // online adaptation rate for compaction output/ratios

  // --- [Exact Price Accounting] ---
  ACTIVE_SKI_RENTAL_MULT: DEFAULT_ACTIVE_WORK_HYSTERESIS, // mid-stage cost multiplier (paired with forward-payoff sliver filter)
  DEFAULT_CLIFF_MULT: 2, // default pricing-cliff multiplier (2x above cliff)
  ROUNDTRIP_IN_TOKENS: 400, // tool-call input overhead for one re-read round trip
  ROUNDTRIP_OUT_TOKENS: 350, // tool-call output+reasoning overhead (measured median 262-611 across Coding/Conversation)
  SUFFIX_TEXT_TOKENS: 600, // post-compaction assistant text rewrite overhead
  USER_TURN_PADDING: 400, // user-turn token arrival padding for physical braking

  // --- [Physical Engineering Cap] ---
  DEFAULT_READ_HARD_CAP: 12000, // single max tool-read physical cap
  MAX_BRAKING_READS: 2, // braking margin ceiling = 2 * readHardCap (24K) even under anomalies
  MAX_BRAKING_FRACTION: 0.35, // physical cap so braking margin never exceeds 35% of tiny windows
  BRAKING_P90_MULT: 2, // 2x high-quantile burst step for physical braking
  FOLD_OUTPUT_CAP: 4500, // max single merged summary output tokens
};

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Self-contained online estimator bank with strict [min, max] bounds and Winsorization.
 * Zero knowledge of policy rules or deletion guards.
 */
export class SessionEstimators {
  tau = POLICY_PRIORS.INIT_REUSE_TAU;
  baseTau = POLICY_PRIORS.INIT_REUSE_TAU;
  deltas = [...POLICY_PRIORS.INIT_STEP_DELTAS];
  offloadAlpha = POLICY_PRIORS.INIT_OFFLOAD_ALPHA;
  offloadBeta = POLICY_PRIORS.INIT_OFFLOAD_BETA;
  ewmaCompactOut = POLICY_PRIORS.INIT_COMPACT_OUT;
  ewmaSummaryRatio = POLICY_PRIORS.INIT_SUMMARY_RATIO;
  ewmaFoldRatio = POLICY_PRIORS.INIT_FOLD_RATIO;
  prevLatest;
  stageCalls = 0;
  doneCompactions = 0;
  archiveMisses = 0;

  paper;
  experimental;
  missedThisTurn = false;
  mixedRatio = POLICY_PRIORS.INIT_FOLD_RATIO;
  carrySteps = 10;
  intervalSteps = 0;
  offloadDiscounts = 0;

  constructor(preset) {
    const resolved = resolvePreset(preset);
    this.paper = resolved === "paper-v1";
    this.experimental = resolved === "experimental";
  }

  getCarrySteps() {
    return Math.round(this.experimental ? this.carrySteps : this.tau);
  }

  // Each offload contributes one trial. A late success changes its outcome in place.
  registerOffload() {
    if (!this.experimental) return;
    this.observeOffload(false);
    return this.offloadDiscounts;
  }
  registerReread(registeredAt = this.offloadDiscounts) {
    if (!this.experimental) return;
    // Transfer only the original trial's remaining weight after intervening discounts.
    const cap = POLICY_PRIORS.OFFLOAD_MAX_EFFECTIVE_N;
    if (!Number.isFinite(registeredAt) || registeredAt > this.offloadDiscounts) return;
    const weight = Math.min(this.offloadBeta, ((cap - 1) / cap) ** (this.offloadDiscounts - registeredAt));
    this.offloadBeta -= weight;
    this.offloadAlpha += weight;
  }

  getTau() {
    return this.tau;
  }
  getDonePaybackTau() {
    return this.baseTau;
  }
  getCompactOut() {
    return this.ewmaCompactOut;
  }
  getSummaryRatio() {
    return this.ewmaSummaryRatio;
  }
  getFoldRatio() {
    return this.ewmaFoldRatio;
  }
  getDoneMissRate() {
    if (this.experimental) return Math.min(3.0, this.archiveMisses / Math.max(1, this.doneCompactions));
    return this.archiveMisses === 0
      ? 0
      : Math.min(3.0, this.archiveMisses / Math.min(4, Math.max(1, this.doneCompactions)));
  }

  getOffloadPrior() {
    const total = this.offloadAlpha + this.offloadBeta;
    const raw = this.offloadAlpha / total;
    const uncertaintyFloor = 1 / (Math.min(POLICY_PRIORS.OFFLOAD_MAX_EFFECTIVE_N, total) + 2);
    return clamp(Math.max(raw, uncertaintyFloor), uncertaintyFloor, POLICY_PRIORS.OFFLOAD_Q_MAX);
  }

  onUserTurn() {
    this.stageCalls = 0;
    if (this.experimental) {
      if (!this.missedThisTurn)
        this.tau = this.baseTau + (this.tau - this.baseTau) * POLICY_PRIORS.ARCHIVE_FEEDBACK_DECAY;
      this.decayFeedback();
    }
    this.missedThisTurn = false;
  }

  decayFeedback() {
    // Half-life of about seven turns or completed-work compactions.
    this.archiveMisses *= POLICY_PRIORS.ARCHIVE_FEEDBACK_DECAY;
    this.doneCompactions *= POLICY_PRIORS.ARCHIVE_FEEDBACK_DECAY;
  }

  resetStepBaseline() {
    this.prevLatest = undefined;
  }

  onSurfaceDelta(deltaTokens) {
    if (this.prevLatest !== undefined) this.prevLatest = Math.max(0, this.prevLatest + deltaTokens);
  }

  observeStep(latestTokens, readHardCap) {
    this.intervalSteps++;
    this.stageCalls += 1;
    if (this.prevLatest !== undefined) {
      const delta = latestTokens - this.prevLatest;
      if (delta > 0) {
        // Winsorize single-step outlier at readHardCap
        this.deltas.push(Math.min(readHardCap, delta));
        if (this.deltas.length > POLICY_PRIORS.DELTA_WINDOW_LEN) this.deltas.shift();
      }
    }
    this.prevLatest = latestTokens;
  }

  /** Online adaptation of reuse horizon tau with Winsorization, rate damping, and [TAU_MIN, TAU_MAX] clamp. */
  observeReuse(distanceSteps, isArchiveMiss = false) {
    if (isArchiveMiss) {
      if (this.experimental && this.missedThisTurn) return false;
      this.missedThisTurn = true;
      this.archiveMisses++;
    }
    if (distanceSteps <= 0) return;
    const stageBounded =
      !isArchiveMiss && this.stageCalls > 0 ? Math.min(distanceSteps, this.stageCalls) : distanceSteps;
    // Winsorize single-sample outlier before mapping to tau
    const winsorized = Math.min(POLICY_PRIORS.TAU_MAX, stageBounded);
    const mapped = winsorized / Math.LN2;
    const target = isArchiveMiss ? this.tau * POLICY_PRIORS.ARCHIVE_MISS_BOOST : mapped;
    const rawNext = POLICY_PRIORS.EWMA_TAU_ALPHA * target + (1 - POLICY_PRIORS.EWMA_TAU_ALPHA) * this.tau;
    const dampedDelta = clamp(
      rawNext - this.tau,
      -POLICY_PRIORS.TAU_MAX_STEP_DELTA,
      POLICY_PRIORS.TAU_MAX_STEP_DELTA,
    );
    this.tau = clamp(this.tau + dampedDelta, POLICY_PRIORS.TAU_MIN, POLICY_PRIORS.TAU_MAX);
    if (!isArchiveMiss) {
      const rawBase = POLICY_PRIORS.EWMA_TAU_ALPHA * mapped + (1 - POLICY_PRIORS.EWMA_TAU_ALPHA) * this.baseTau;
      const baseDelta = clamp(
        rawBase - this.baseTau,
        -POLICY_PRIORS.TAU_MAX_STEP_DELTA,
        POLICY_PRIORS.TAU_MAX_STEP_DELTA,
      );
      this.baseTau = clamp(this.baseTau + baseDelta, POLICY_PRIORS.TAU_MIN, POLICY_PRIORS.TAU_MAX);
    }
  }

  /** Beta-Binomial update with strict effective sample cap <= OFFLOAD_MAX_EFFECTIVE_N (20). */
  observeOffload(reread) {
    const total = this.offloadAlpha + this.offloadBeta;
    if (total + 1 > POLICY_PRIORS.OFFLOAD_MAX_EFFECTIVE_N) {
      const scale = (POLICY_PRIORS.OFFLOAD_MAX_EFFECTIVE_N - 1) / total;
      if (this.experimental) this.offloadDiscounts++;
      this.offloadAlpha *= scale;
      this.offloadBeta *= scale;
    }
    if (reread) this.offloadAlpha += 1;
    else this.offloadBeta += 1;
  }

  /** Updates compaction output & ratios; ignores pure-delete (summaryTokens=0) so ratios never collapse to 0. */
  observeCompaction(obs) {
    if (this.experimental && this.intervalSteps > 0) {
      this.carrySteps = 0.7 * this.carrySteps + 0.3 * Math.min(POLICY_PRIORS.MAX_CARRY_STEPS, this.intervalSteps);
      this.intervalSteps = 0;
    }
    if (
      (obs.removedTokens !== 0 || obs.summaryTokens !== 0) &&
      (obs.pool === "done" || (obs.kind === "append" && !obs.pool))
    ) {
      if (this.experimental) this.decayFeedback();
      this.doneCompactions++;
    }
    const outTok = obs.compactionOutputTokens ?? obs.summaryTokens;
    if (obs.kind !== "delete" && outTok > 0 && !(!this.paper && obs.kind === "fold")) {
      const clampedOut = clamp(outTok, POLICY_PRIORS.COMPACT_OUT_MIN, POLICY_PRIORS.COMPACT_OUT_MAX);
      this.ewmaCompactOut = clamp(
        POLICY_PRIORS.EWMA_RATIO_ALPHA * clampedOut + (1 - POLICY_PRIORS.EWMA_RATIO_ALPHA) * this.ewmaCompactOut,
        POLICY_PRIORS.COMPACT_OUT_MIN,
        POLICY_PRIORS.COMPACT_OUT_MAX,
      );
    }
    if (obs.kind !== "delete" && obs.removedTokens > 0 && obs.summaryTokens > 0) {
      const ratio = obs.summaryTokens / obs.removedTokens;
      if (obs.kind === "fold") {
        // Attribute only output beyond the raw-work prediction to a piggyback fold.
        // Hosts without component counts can still distinguish mixed work by pool.
        const mixed = obs.pool === "active" || obs.pool === "done";
        const summaries = obs.removedSummaryTokens ?? (mixed ? obs.removedTokens / 2 : obs.removedTokens);
        if (!this.paper && summaries > 0 && summaries < obs.removedTokens) {
          const incremental = obs.summaryTokens - this.expectedSummaryOut(obs.removedTokens - summaries);
          const alpha = POLICY_PRIORS.EWMA_RATIO_ALPHA;
          this.mixedRatio += alpha * (clamp(incremental / summaries, 0, 2) - this.mixedRatio);
          return;
        }
        const upper = !this.paper ? 2 : POLICY_PRIORS.FOLD_RATIO_MAX;
        const clamped = clamp(ratio, POLICY_PRIORS.FOLD_RATIO_MIN, upper);
        this.ewmaFoldRatio = clamp(
          POLICY_PRIORS.EWMA_RATIO_ALPHA * clamped + (1 - POLICY_PRIORS.EWMA_RATIO_ALPHA) * this.ewmaFoldRatio,
          POLICY_PRIORS.FOLD_RATIO_MIN,
          upper,
        );
      } else {
        const clamped = clamp(ratio, POLICY_PRIORS.SUMMARY_RATIO_MIN, POLICY_PRIORS.SUMMARY_RATIO_MAX);
        this.ewmaSummaryRatio = clamp(
          POLICY_PRIORS.EWMA_RATIO_ALPHA * clamped + (1 - POLICY_PRIORS.EWMA_RATIO_ALPHA) * this.ewmaSummaryRatio,
          POLICY_PRIORS.SUMMARY_RATIO_MIN,
          POLICY_PRIORS.SUMMARY_RATIO_MAX,
        );
      }
    }
  }

  getStepStats() {
    const sorted = [...this.deltas].sort((a, b) => a - b);
    const n = sorted.length;
    return {
      gMean: sorted.reduce((s, v) => s + v, 0) / n,
      gP90: sorted[Math.min(n - 1, Math.floor(0.9 * n))],
      gMax: sorted[n - 1],
    };
  }

  /** Strictly bounded braking margin: [min(readHardCap, 0.35*W), min(2*readHardCap, 0.35*W)]. */
  getBrakingMargin(usableWindow, readHardCap) {
    const { gP90, gMax } = this.getStepStats();
    const winCap = Math.round(POLICY_PRIORS.MAX_BRAKING_FRACTION * usableWindow);
    const upperCap = Math.min(winCap, POLICY_PRIORS.MAX_BRAKING_READS * readHardCap);
    const lowerFloor = Math.min(upperCap, readHardCap);
    const raw =
      Math.max(Math.round(POLICY_PRIORS.BRAKING_P90_MULT * gP90), gMax) + POLICY_PRIORS.USER_TURN_PADDING;
    return clamp(raw, lowerFloor, upperCap);
  }

  expectedSummaryOut(removedTokens) {
    return Math.min(POLICY_PRIORS.COMPACT_OUT_MAX, Math.round(removedTokens * this.ewmaSummaryRatio));
  }

  expectedFoldOut(summaryTokens, mixed = false) {
    const ratio = mixed && !this.paper ? this.mixedRatio : this.ewmaFoldRatio;
    return Math.min(POLICY_PRIORS.FOLD_OUTPUT_CAP, Math.round(summaryTokens * ratio));
  }
}
