// Derived from Penro Loop v1.2.0 by Xiangjin Xie (muzhi-xie/penro-loop).
// Apache-2.0, see NOTICE and LICENSE-PENRO. Adapted for DSH Live Compact.
/**
 * Penro Loop paper-v1 Unified Expected-Value Context Policy Core (Low-Coupling 3-Layer Module)
 *
 * - Layer 1 (`inventoryContext`): pure objective topology partition, zero thresholds or estimators.
 * - Layer 2 (`PolicyController`): pure expected-value economics + physical safety valve, delegating
 *   all online adaptation and [min, max] bounds to `SessionEstimators` (`./penro-estimators.js`).
 * - Layer 3 (`renderDecisionNotice`, `validateDeletionBoundary`): pure obedient view & multi-span guard.
 */

import { POLICY_PRIORS, SessionEstimators } from "./penro-estimators.js";
export { POLICY_PRIORS, SessionEstimators } from "./penro-estimators.js";

import { DEFAULT_ACTIVE_WORK_HYSTERESIS, policySettings } from "./penro-presets.js";

/** [Exact Price Accounting] Cache-equivalent cost of 1 compaction turn + suffix KV cache rewrite. */
export function computeFixedCompactionCost(
  rates,
  cacheWriteMultiplier,
  inputAfter,
  compactOutputTokens,
  suffixRewriteTokens,
) {
  const [rIn, rCached, rOut] = rates;
  const rC = Math.max(1e-9, rCached);
  const kOut = rOut / rC;
  const kRewrite = Math.max(0, (rIn * cacheWriteMultiplier - rCached) / rC);
  return Math.max(
    1,
    Math.round(Math.max(0, inputAfter) + kOut * compactOutputTokens + kRewrite * suffixRewriteTokens),
  );
}

/** [Exact Price Accounting] Cache-equivalent cost of 1 re-read round trip (plus reloading itemTokens). */
export function computeReworkCost(rates, cacheWriteMultiplier, latestTokens, itemTokens = 0) {
  const [rIn, rCached, rOut] = rates;
  const rC = Math.max(1e-9, rCached);
  const kOut = rOut / rC;
  const kIn = (rIn * cacheWriteMultiplier) / rC;
  const kRewrite = Math.max(0, kIn - 1);
  return Math.max(
    1,
    Math.round(
      Math.max(0, latestTokens) +
        kOut * POLICY_PRIORS.ROUNDTRIP_OUT_TOKENS +
        kRewrite * POLICY_PRIORS.ROUNDTRIP_IN_TOKENS +
        kIn * Math.max(0, itemTokens),
    ),
  );
}

export function measuredPreviewFloorBase(actualPreviewTokens, contentPreviewTokens) {
  return contentPreviewTokens !== undefined
    ? Math.max(actualPreviewTokens, contentPreviewTokens + POLICY_PRIORS.PREVIEW_METADATA_FLOOR_TOKENS)
    : actualPreviewTokens;
}

/** [Exact Price Accounting] Optimal bash ingress offload threshold with exact carryFactor = rIn*cw/rC + carryCalls. */
export function shouldOffloadMeasuredIngress(
  rates,
  cacheWriteMultiplier,
  latestTokens,
  carryCalls,
  totalTokens,
  actualPreviewTokens,
  qOffload,
  readHardCap,
  contentPreviewTokens,
) {
  const D = totalTokens - actualPreviewTokens;
  if (D <= 0) return false;
  const floorBase = measuredPreviewFloorBase(actualPreviewTokens, contentPreviewTokens);
  if (totalTokens < 2 * floorBase) return false;
  const kRt = computeReworkCost(rates, cacheWriteMultiplier, latestTokens, Math.min(totalTokens, readHardCap));
  const rC = Math.max(1e-9, rates[1]);
  const carryFactor = (rates[0] * cacheWriteMultiplier) / rC + Math.max(0, carryCalls);
  return D * carryFactor > Math.max(0, Math.min(1, qOffload)) * kRt;
}

export function computeBashIngressThreshold(
  rates,
  cacheWriteMultiplier,
  latestTokens,
  carryCalls,
  previewTokens,
  qOffload = POLICY_PRIORS.INIT_OFFLOAD_ALPHA /
    (POLICY_PRIORS.INIT_OFFLOAD_ALPHA + POLICY_PRIORS.INIT_OFFLOAD_BETA),
  readHardCap = POLICY_PRIORS.DEFAULT_READ_HARD_CAP,
) {
  const [rIn, rCached] = rates;
  const rC = Math.max(1e-9, rCached);
  const kRt = computeReworkCost(
    rates,
    cacheWriteMultiplier,
    latestTokens,
    POLICY_PRIORS.DEFAULT_RELOAD_SLICE_TOKENS,
  );
  const carryFactor = (rIn * cacheWriteMultiplier) / rC + Math.max(0, carryCalls);
  const raw = previewTokens + (Math.max(0, Math.min(1, qOffload)) * kRt) / Math.max(1e-9, carryFactor);
  return Math.min(readHardCap, Math.max(2 * previewTokens, Math.round(raw)));
}

// ============================================================================
// LAYER 1: PURE OBJECTIVE INVENTORY (zero thresholds, zero tail cutoffs)
// ============================================================================

export function inventoryContext(nodes) {
  let activeUserIdx = -1;
  for (let i = nodes.length - 1; i >= 0; i--) {
    if (nodes[i].kind === "user") {
      activeUserIdx = i;
      break;
    }
  }

  const completedNodes = [];
  const activeWorkNodes = [];
  const summaryNodes = [];
  let firstSummaryIdx = -1;
  let firstCompletedIdx = -1;

  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n.complete) continue;
    if (n.kind === "summary") {
      summaryNodes.push(n);
      if (firstSummaryIdx < 0) firstSummaryIdx = i;
    } else if (n.kind === "work") {
      if (activeUserIdx >= 0 && i < activeUserIdx) {
        completedNodes.push(n);
        if (firstCompletedIdx < 0) firstCompletedIdx = i;
      } else {
        activeWorkNodes.push(n);
      }
    }
  }

  let postSummarySuffixTokens = 0;
  if (firstSummaryIdx >= 0) {
    for (let i = firstSummaryIdx + 1; i < nodes.length; i++) {
      if (nodes[i].kind !== "summary") postSummarySuffixTokens += nodes[i].tokens;
    }
  }

  // Kept non-work tokens (prior/active users, receipts, summaries) sitting after completedNodes[0]
  let postDoneNonWorkTokens = 0;
  const startNonWork = firstCompletedIdx >= 0 ? firstCompletedIdx + 1 : Math.max(0, activeUserIdx);
  for (let i = startNonWork; i < nodes.length; i++) {
    if (nodes[i].kind !== "work") postDoneNonWorkTokens += nodes[i].tokens;
  }

  return {
    completedNodes,
    activeWorkNodes,
    summaryNodes,
    completedTokens: completedNodes.reduce((s, n) => s + n.tokens, 0),
    activeTotalTokens: activeWorkNodes.reduce((s, n) => s + n.tokens, 0),
    summaryTokens: summaryNodes.reduce((s, n) => s + n.tokens, 0),
    summaryCount: summaryNodes.length,
    postDoneNonWorkTokens,
    postSummarySuffixTokens,
  };
}

// ============================================================================
// LAYER 2: UNIFIED EXPECTED-VALUE DECISION CORE
// ============================================================================

export class PolicyController {
  cfg;
  est;
  settings;
  rentDone = 0;
  rentActive = 0;
  rentSummary = 0;
  rentMixed = 0;
  justCompacted = false;
  lastUrgentHeadroom;
  lastCliffHeadroom;
  activeSplitUnlocked = false;
  foldAuthorized = false;
  foldOnlyLatch = false;
  emergencyTailStartId;

  constructor(cfg) {
    this.cfg = cfg;
    this.settings = policySettings(cfg);
    this.est = new SessionEstimators(this.settings.preset);
  }

  getCarrySteps() {
    return this.est.getCarrySteps();
  }
  registerOffload() {
    return this.est.registerOffload();
  }
  registerReread(registeredAt) {
    this.est.registerReread(registeredAt);
  }

  updateConfig(cfg) {
    const settings = policySettings({ ...cfg, preset: cfg.preset ?? this.settings.preset });
    if (settings.preset !== this.settings.preset) throw Error("Create a new controller to switch presets");
    this.settings = settings;
    if (cfg.usableWindow !== this.cfg.usableWindow) this.lastUrgentHeadroom = undefined;
    if (cfg.cliff !== this.cfg.cliff) this.lastCliffHeadroom = undefined;
    this.cfg = cfg;
  }

  updateRates(rates) {
    this.cfg = { ...this.cfg, rates };
  }

  getCompactOut() {
    return this.est.getCompactOut();
  }
  getActiveRent() {
    return this.rentActive;
  }
  getReuseTau() {
    return this.est.getTau();
  }
  getOffloadPrior() {
    return this.est.getOffloadPrior();
  }
  getSummaryRatio() {
    return this.est.getSummaryRatio();
  }

  onUserTurn() {
    this.est.onUserTurn();
    this.foldOnlyLatch = false;
    this.rentActive = 0;
    this.activeSplitUnlocked = false;
    this.emergencyTailStartId = undefined;
    this.lastCliffHeadroom = undefined;
  }

  onReuseObserved(distanceSteps, isArchiveMiss = false) {
    return this.est.observeReuse(distanceSteps, isArchiveMiss);
  }

  onOffloadOutcome(reread) {
    this.est.observeOffload(reread);
  }

  resetStepBaseline() {
    this.est.resetStepBaseline();
  }

  onSurfaceDelta(deltaTokens) {
    this.est.onSurfaceDelta(deltaTokens);
  }

  // A deterministic extract retires only the rent carried by the removed work.
  onLocalWorkPruned(pool, remainingTokens, removedTokens) {
    const priorTokens = remainingTokens + Math.max(0, removedTokens);
    const fraction = Math.min(1, Math.max(0, remainingTokens / Math.max(1, priorTokens)));
    if (pool === "done") this.rentDone *= fraction;
    else this.rentActive *= fraction;
  }

  onCompacted(ev) {
    this.justCompacted = true;
    const reset =
      ev.kind === "native" || (ev.kind === "append" && ev.removedTokens === 0 && ev.summaryTokens === 0);
    if (ev.kind !== "native") this.est.observeCompaction(ev);
    else this.est.observeCompaction({ kind: "append", removedTokens: 0, summaryTokens: 0 });
    if (reset || ev.removedSummaryCount > 0 || ev.kind === "fold" || ev.pool === "fold") {
      this.rentSummary = this.rentMixed = 0;
      this.foldAuthorized = false;
      this.foldOnlyLatch = false;
    }
    if (ev.pool !== "fold" && !(ev.kind === "fold" && !ev.pool)) {
      if (ev.pool === "done") {
        this.rentDone = 0;
      } else {
        this.rentDone = 0;
        this.rentActive = 0;
        this.activeSplitUnlocked = false;
        this.emergencyTailStartId = undefined;
      }
    }
    this.lastUrgentHeadroom = undefined;
    this.lastCliffHeadroom = undefined;
  }

  decide(nodes, latestTokens) {
    const postCompactionCooldown = this.justCompacted;
    this.justCompacted = false;
    const readHardCap = this.cfg.readHardCapTokens ?? POLICY_PRIORS.DEFAULT_READ_HARD_CAP;
    const cw = this.cfg.cacheWriteMultiplier ?? 1;
    this.est.observeStep(latestTokens, readHardCap);

    const inv = inventoryContext(nodes);
    const tau = this.est.getTau();
    const { gMean, gP90, gMax } = this.est.getStepStats();
    const brakingMargin = this.est.getBrakingMargin(this.cfg.usableWindow, readHardCap);

    // --- 1. Emergent Protection via Global Prefix Optimum k* = argmax(tau*D(k) - E_rework(k)) ---
    const [rInRate, rCachedRate, rOutRate] = this.cfg.rates;
    const rCEff = Math.max(1e-9, rCachedRate);
    const kInReload = (rInRate * cw) / rCEff;
    const kRewriteRate = Math.max(0, kInReload - 1);

    const nAct = inv.activeWorkNodes.length;
    let bestK = 0;
    let bestVal = 0;
    let expectedReworkActive = 0;
    let cumD = 0;
    let cumQ = 0;
    let cumReload = 0;
    for (let k = 1; k <= nAct - 1; k++) {
      const node = inv.activeWorkNodes[k - 1];
      const stepsAgo = nAct - k; // 1 for immediately preceding step
      const q = Math.exp(-stepsAgo / tau);
      const reloadTok = Math.min(node.tokens, readHardCap);
      cumD += node.tokens;
      cumQ += q;
      cumReload += q * reloadTok;
      const kRtBase = computeReworkCost(this.cfg.rates, cw, Math.max(0, latestTokens - cumD), 0);
      const eRework = Math.min(1, cumQ) * kRtBase + (kInReload + tau) * cumReload;
      const netCumD = cumD * (1 - this.est.getSummaryRatio());
      const val = tau * netCumD - eRework;
      if (val > bestVal) {
        bestVal = val;
        bestK = k;
        expectedReworkActive = eRework;
      }
    }
    const activeOlderNodes = inv.activeWorkNodes.slice(0, bestK);
    const protectedNodes = inv.activeWorkNodes.slice(bestK);
    const activeOlderTokens = activeOlderNodes.reduce((s, n) => s + n.tokens, 0);
    const protectedTokens = protectedNodes.reduce((s, n) => s + n.tokens, 0);

    // --- 2. Pure Expected-Value Economic Triggers ---
    const netDone = Math.max(0, inv.completedTokens - this.est.expectedSummaryOut(inv.completedTokens));
    const netActiveOnly = Math.max(0, activeOlderTokens - this.est.expectedSummaryOut(activeOlderTokens));
    const doneAndOlderTokens = inv.completedTokens + activeOlderTokens;
    const netDoneAndOlder = Math.max(0, doneAndOlderTokens - this.est.expectedSummaryOut(doneAndOlderTokens));
    const foldOut = this.est.expectedFoldOut(inv.summaryTokens);
    const { preset, lambda, rentCost } = this.settings;
    const netFold = inv.summaryTokens - foldOut;
    const incrementalOut =
      preset !== "paper-v1"
        ? this.est.expectedFoldOut(inv.summaryTokens, true)
        : Math.max(0, foldOut - this.est.getCompactOut());
    const mixedNet = preset !== "paper-v1" ? inv.summaryTokens - incrementalOut : netFold;
    const rent = (pool, savedTokens) => {
      if (savedTokens <= 0) return 0;
      if (!rentCost) return savedTokens;
      const value = rentCost({
        pool,
        inputTokens: latestTokens,
        savedTokens,
        usableWindow: this.cfg.usableWindow,
      });
      if (!Number.isFinite(value) || value < 0) throw Error("Invalid rentCost result");
      return value;
    };
    const doneRent = rent("done", netDone);
    const activeRent = rent("active", netActiveOnly);
    const foldRent = rent("fold", netFold);
    const mixedRent = mixedNet === netFold ? foldRent : rent("fold", mixedNet);

    this.rentDone += doneRent;
    this.rentActive += activeRent;
    if (inv.summaryCount >= 2) {
      this.rentSummary += foldRent;
      this.rentMixed += mixedRent;
    } else {
      this.rentSummary = this.rentMixed = 0;
      this.foldAuthorized = false;
      this.foldOnlyLatch = false;
    }

    const compactOut = this.est.getCompactOut();
    const suffixDone = POLICY_PRIORS.SUFFIX_TEXT_TOKENS + inv.postDoneNonWorkTokens + inv.activeTotalTokens;
    const suffixActive = POLICY_PRIORS.SUFFIX_TEXT_TOKENS + protectedTokens;
    const cFixDone = computeFixedCompactionCost(this.cfg.rates, cw, latestTokens, compactOut, suffixDone);
    const cFixActiveAll = computeFixedCompactionCost(this.cfg.rates, cw, latestTokens, compactOut, suffixActive);
    const cFixFold =
      lambda *
      computeFixedCompactionCost(
        this.cfg.rates,
        cw,
        latestTokens,
        foldOut,
        POLICY_PRIORS.SUFFIX_TEXT_TOKENS + inv.postSummarySuffixTokens,
      );

    const maxPaybackCalls = Math.max(
      POLICY_PRIORS.MIN_PAYBACK_CALLS,
      Math.round(POLICY_PRIORS.PAYBACK_TAU_MULT * tau),
    );
    const activeTotalCost = lambda * (cFixActiveAll + Math.round(expectedReworkActive));
    const doneMissRate = this.est.getDoneMissRate();
    const expectedReworkDone =
      doneMissRate > 0
        ? Math.round(
            doneMissRate *
              computeReworkCost(
                this.cfg.rates,
                cw,
                Math.max(0, latestTokens - inv.completedTokens),
                POLICY_PRIORS.DEFAULT_RELOAD_SLICE_TOKENS,
              ),
          )
        : 0;
    const doneTotalCost = lambda * (cFixDone + expectedReworkDone);
    const donePaybackCalls = Math.max(
      POLICY_PRIORS.MIN_PAYBACK_CALLS,
      Math.round(POLICY_PRIORS.PAYBACK_TAU_MULT * this.est.getDonePaybackTau()),
    );
    const combinedRent = rentCost ? activeRent + doneRent : netDoneAndOlder;
    const doneDue =
      !postCompactionCooldown &&
      netDone > 0 &&
      this.rentDone >= doneTotalCost &&
      doneRent * donePaybackCalls >= doneTotalCost;
    const activeDue =
      !postCompactionCooldown &&
      activeOlderTokens > 0 &&
      netDoneAndOlder > 0 &&
      this.rentActive >= this.settings.activeWorkHysteresis * activeTotalCost &&
      combinedRent * maxPaybackCalls >= activeTotalCost;
    const foldDue =
      !postCompactionCooldown &&
      inv.summaryCount >= 2 &&
      netFold > 0 &&
      this.rentSummary >= cFixFold &&
      foldRent * maxPaybackCalls >= cFixFold;

    const canPiggyback = (deletedWorkTokens, workSuffixWithText) => {
      if (inv.summaryCount < 2 || mixedNet <= 0) return false;
      const workNodeSuffix = Math.max(0, workSuffixWithText - POLICY_PRIORS.SUFFIX_TEXT_TOKENS);
      const extraRewrite = Math.max(0, inv.postSummarySuffixTokens - deletedWorkTokens - workNodeSuffix);
      const deltaCost = Math.round((rOutRate / rCEff) * incrementalOut + kRewriteRate * extraRewrite);
      return this.rentMixed >= lambda * Math.max(1, deltaCost);
    };

    // --- 3. Physical Hard-Window Valve vs Economic Pricing-Cliff Valve ---
    const hardHeadroom = this.cfg.usableWindow - latestTokens;
    const hardUrgent =
      hardHeadroom <= brakingMargin &&
      (this.lastUrgentHeadroom === undefined ||
        hardHeadroom <= this.lastUrgentHeadroom - Math.max(POLICY_PRIORS.USER_TURN_PADDING, Math.round(gP90)) ||
        hardHeadroom <= gMax + POLICY_PRIORS.USER_TURN_PADDING);

    const cliff = this.cfg.cliff;
    const cliffMult = this.cfg.cliffMultiplier ?? POLICY_PRIORS.DEFAULT_CLIFF_MULT;
    const cliffHeadroom = cliff !== undefined ? cliff - latestTokens : Infinity;
    const cliffEligible =
      cliff !== undefined &&
      cliff < this.cfg.usableWindow &&
      cliffMult > 1 &&
      cliffHeadroom <= brakingMargin &&
      (this.lastCliffHeadroom === undefined ||
        cliffHeadroom <= this.lastCliffHeadroom - Math.max(POLICY_PRIORS.USER_TURN_PADDING, Math.round(gP90)));

    let mode = "none";
    let selected = [];
    let protectedTailStartId = protectedNodes[0]?.id;
    let piggybackFold = false;
    let emergencyTailRelaxed = false;

    if (hardUrgent) {
      const neededRelief = Math.max(
        gP90,
        latestTokens - (this.cfg.usableWindow - brakingMargin) + POLICY_PRIORS.USER_TURN_PADDING,
      );
      if (netDone >= neededRelief) {
        mode = "urgent";
        selected = inv.completedNodes;
        protectedTailStartId = activeOlderNodes[0]?.id ?? protectedNodes[0]?.id;
        this.rentDone = 0;
      } else if (netDoneAndOlder >= neededRelief) {
        mode = "urgent";
        this.activeSplitUnlocked = true;
        selected = [...inv.completedNodes, ...activeOlderNodes];
        protectedTailStartId = protectedNodes[0]?.id;
        this.rentDone = 0;
        this.rentActive = 0;
      } else if (netDoneAndOlder > 0 && inv.summaryCount >= 2 && netDoneAndOlder + mixedNet >= neededRelief) {
        // Combine unprotected work + summary fold BEFORE relaxing working-memory protection!
        mode = "urgent";
        if (activeOlderTokens > 0) this.activeSplitUnlocked = true;
        selected = [...inv.completedNodes, ...activeOlderNodes];
        protectedTailStartId = protectedNodes[0]?.id;
        piggybackFold = true;
        this.foldAuthorized = true;
        this.foldOnlyLatch = false;
        this.rentDone = 0;
        this.rentActive = 0;
        this.rentSummary = this.rentMixed = 0;
      } else {
        let emergencyPool;
        let emergencyTailStart;
        let emergencyNet = 0;
        if (protectedNodes.length > 1) {
          const pool = [...inv.completedNodes, ...activeOlderNodes];
          let gross = doneAndOlderTokens;
          let peel = 0;
          while (peel < protectedNodes.length - 1 && gross - this.est.expectedSummaryOut(gross) < neededRelief) {
            pool.push(protectedNodes[peel]);
            gross += protectedNodes[peel].tokens;
            peel++;
          }
          const net = Math.max(0, gross - this.est.expectedSummaryOut(gross));
          if (net > 0) {
            emergencyPool = pool;
            emergencyTailStart = protectedNodes[peel]?.id;
            emergencyNet = net;
          }
        }
        if (
          inv.summaryCount >= 2 &&
          netFold >= neededRelief &&
          netFold > Math.max(emergencyNet, netDoneAndOlder)
        ) {
          mode = "fold";
          selected = inv.summaryNodes;
          this.foldAuthorized = true;
          this.rentSummary = this.rentMixed = 0;
        } else if (emergencyPool && emergencyNet > netDoneAndOlder) {
          mode = "urgent";
          emergencyTailRelaxed = true;
          this.activeSplitUnlocked = true;
          this.emergencyTailStartId = emergencyTailStart;
          selected = emergencyPool;
          protectedTailStartId = emergencyTailStart;
          this.rentDone = 0;
          this.rentActive = 0;
          if (emergencyNet < neededRelief && inv.summaryCount >= 2 && mixedNet > 0) {
            piggybackFold = true;
            this.foldAuthorized = true;
            this.rentSummary = this.rentMixed = 0;
          }
        } else if (netDoneAndOlder > 0) {
          mode = "urgent";
          if (activeOlderTokens > 0) this.activeSplitUnlocked = true;
          selected = [...inv.completedNodes, ...activeOlderNodes];
          protectedTailStartId = protectedNodes[0]?.id;
          this.rentDone = 0;
          this.rentActive = 0;
          if (netDoneAndOlder < neededRelief && inv.summaryCount >= 2 && mixedNet > 0) {
            piggybackFold = true;
            this.foldAuthorized = true;
            this.rentSummary = this.rentMixed = 0;
          }
        } else if (inv.summaryCount >= 2 && netFold > 0) {
          mode = "fold";
          selected = inv.summaryNodes;
          this.foldAuthorized = true;
          this.rentSummary = this.rentMixed = 0;
        }
      }
      if (mode !== "none") this.lastUrgentHeadroom = hardHeadroom;
    }

    if (mode === "none" && cliffEligible && cliff !== undefined) {
      const cliffDeltaPerTurn = latestTokens * (cliffMult - 1);
      const tryCliff = (net, cost) => {
        if (net <= 0) return false;
        const subCliffSaved = Math.max(0, Math.min(net, cliff - (latestTokens - net)));
        return subCliffSaved > 0 && (subCliffSaved / Math.max(1, gMean)) * cliffDeltaPerTurn >= cost;
      };
      if (tryCliff(netDone, lambda * cFixDone)) {
        mode = "cliff";
        selected = inv.completedNodes;
        protectedTailStartId = activeOlderNodes[0]?.id ?? protectedNodes[0]?.id;
        this.rentDone = 0;
      } else if (tryCliff(netDoneAndOlder, activeTotalCost)) {
        mode = "cliff";
        this.activeSplitUnlocked = true;
        selected = [...inv.completedNodes, ...activeOlderNodes];
        protectedTailStartId = protectedNodes[0]?.id;
        this.rentDone = 0;
        this.rentActive = 0;
      } else if (inv.summaryCount >= 2 && tryCliff(netFold, cFixFold)) {
        mode = "fold";
        selected = inv.summaryNodes;
        this.foldAuthorized = true;
        this.rentSummary = this.rentMixed = 0;
      }
      if (mode !== "none") this.lastCliffHeadroom = cliffHeadroom;
    }

    if (mode === "none") {
      if (doneDue) {
        mode = "done";
        selected = inv.completedNodes;
        protectedTailStartId = activeOlderNodes[0]?.id ?? protectedNodes[0]?.id;
        this.rentDone = 0;
        if (canPiggyback(inv.completedTokens, suffixDone)) {
          piggybackFold = true;
          this.foldAuthorized = true;
          this.rentSummary = this.rentMixed = 0;
        }
      } else if (
        activeDue ||
        (this.activeSplitUnlocked &&
          !postCompactionCooldown &&
          activeOlderTokens > 0 &&
          netDoneAndOlder > 0 &&
          this.rentActive >= activeTotalCost &&
          combinedRent * maxPaybackCalls >= activeTotalCost)
      ) {
        mode = "active";
        this.activeSplitUnlocked = true;
        selected = [...inv.completedNodes, ...activeOlderNodes];
        protectedTailStartId = protectedNodes[0]?.id;
        this.rentDone = 0;
        this.rentActive = 0;
        if (canPiggyback(doneAndOlderTokens, suffixActive)) {
          piggybackFold = true;
          this.foldAuthorized = true;
          this.rentSummary = this.rentMixed = 0;
        }
      } else if (foldDue) {
        mode = "fold";
        selected = inv.summaryNodes;
        this.foldAuthorized = true;
        this.rentSummary = this.rentMixed = 0;
      }
    }

    const removableTokens = selected.reduce((s, n) => s + n.tokens, 0);
    const shouldNotify = mode !== "none" && selected.length > 0 && removableTokens > 0;
    const candidateIds = shouldNotify ? selected.map((n) => n.id) : [];

    const stateTailStartId = this.activeSplitUnlocked
      ? (this.emergencyTailStartId ?? protectedNodes[0]?.id)
      : (activeOlderNodes[0]?.id ?? protectedNodes[0]?.id);
    const effectiveTailStartId = shouldNotify && mode !== "fold" ? protectedTailStartId : stateTailStartId;
    const authorizedWorkNodes = this.activeSplitUnlocked
      ? [
          ...inv.completedNodes,
          ...activeOlderNodes,
          ...(this.emergencyTailStartId
            ? protectedNodes.slice(
                0,
                Math.max(
                  0,
                  protectedNodes.findIndex((n) => n.id === this.emergencyTailStartId),
                ),
              )
            : []),
        ]
      : inv.completedNodes;
    if (mode === "fold") this.foldOnlyLatch = true;
    else if (mode !== "none") this.foldOnlyLatch = false;

    const authorizedWorkIds = this.foldOnlyLatch ? [] : authorizedWorkNodes.map((n) => n.id);
    const authorizedSummaryIds =
      this.foldAuthorized && inv.summaryCount >= 2 ? inv.summaryNodes.map((n) => n.id) : [];
    const authorizedIds =
      mode === "fold" || this.foldOnlyLatch
        ? authorizedSummaryIds
        : [...authorizedSummaryIds, ...authorizedWorkIds];
    const allowedUpToId = shouldNotify
      ? candidateIds[candidateIds.length - 1]
      : authorizedIds[authorizedIds.length - 1];

    const decision = {
      shouldNotify,
      mode: shouldNotify ? mode : "none",
      urgent: shouldNotify && hardUrgent,
      piggybackFold: shouldNotify && piggybackFold,
      emergencyTailRelaxed,
      tauSteps: +tau.toFixed(2),
      brakingMargin,
      protectedCount: protectedNodes.length,
      protectedTokens,
      activeOlderTokens,
      inventory: inv,
      removableTokens: shouldNotify ? removableTokens : 0,
      candidateIds,
      authorizedIds,
      authorizedWorkIds,
      authorizedSummaryIds,
      foldOnlyAuthorized: mode === "fold" || this.foldOnlyLatch,
      allowedUpToId,
      protectedTailStartId: effectiveTailStartId,
      notice: "",
    };
    decision.notice = renderDecisionNotice(decision);
    return decision;
  }
}

// ============================================================================
// LAYER 3: PURE OBEDIENT VIEW & MULTI-SPAN CONTIGUOUS GUARD
// ============================================================================

export function renderDecisionNotice(decision) {
  if (!decision.shouldNotify) return "";
  const k = (decision.removableTokens / 1000).toFixed(1);
  if (decision.mode === "fold") {
    return `[Penro Loop] ${decision.inventory.summaryCount} summaries (${k}K) eligible to fold.`;
  }
  const extra = decision.piggybackFold ? ` (+ piggyback fold ${decision.inventory.summaryCount} summaries)` : "";
  return `[Penro Loop] ${decision.mode}: ${decision.candidateIds.length} nodes (${k}K) eligible up to ${decision.allowedUpToId}${extra}.`;
}

function sequenceError(allowed, requested, kind) {
  if (requested.length < 2) return null;
  const order = new Map(allowed.map((id, i) => [id, i]));
  const indices = requested.map((id) => order.get(id)).sort((a, b) => a - b);
  for (let i = 1; i < indices.length; i++) {
    const prev = indices[i - 1];
    if (indices[i] === prev) return `Duplicate ${kind} group: ${allowed[prev]}`;
    if (indices[i] !== prev + 1)
      return `Invalid non-contiguous fold boundary: ${kind} skips ${allowed[prev + 1]} after ${allowed[prev]}`;
  }
  return null;
}

/** Work and summary IDs each follow surface order, not their numeric suffixes. */
export function deletionBoundaryError(decision, requestedIds) {
  if (!requestedIds.length || !decision.authorizedIds.length) return "No authorized fold range";
  const summaries = decision.authorizedSummaryIds;
  const work = decision.mode === "fold" || decision.foldOnlyAuthorized ? [] : decision.authorizedWorkIds;
  const summarySet = new Set(summaries), workSet = new Set(work);
  const reqSum = [], reqWork = [];
  for (const id of requestedIds) {
    if (summarySet.has(id)) reqSum.push(id);
    else if (workSet.has(id)) reqWork.push(id);
    else return "Protected fold range";
  }
  return sequenceError(summaries, reqSum, "summary") ?? sequenceError(work, reqWork, "work");
}

export function validateDeletionBoundary(decision, requestedIds) {
  return deletionBoundaryError(decision, requestedIds) === null;
}
export * from "./penro-rates.js";
export * from "./penro-presets.js";

export function resolveModelConservatism(model, override = "auto") {
  const light =
    override === "light" ||
    (override === "auto" && (/\b(?:flash|lite|mini|haiku|nano|small|step-5)\b/i.test(model ?? "") ||
      /deepseek/i.test(model ?? "") && /flash/i.test(model ?? "")));
  const lambda = Number.isFinite(override) && override > 0 ? override : light ? 2 : 1;
  return {
    lambda,
    activeWorkHysteresis: DEFAULT_ACTIVE_WORK_HYSTERESIS,
    fidelityContract: light || lambda >= 2,
  };
}
