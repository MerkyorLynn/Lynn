// Derived from Penro Loop v1.1.0 by Xiangjin Xie (muzhi-xie/penro-loop).
// Apache-2.0, see NOTICE and LICENSE-PENRO. Adapted for DSH Live Compact.
import { resolve, sep } from "node:path";
import { realpathSync } from "node:fs";


import { POLICY_PRIORS, computeBashIngressThreshold, shouldOffloadMeasuredIngress } from "./penro-policy.js";
import { collectReadTargets, readTargets } from "./penro-read-targets.js";

const excluded = new Set([
  "live_compact_context", "edit", "write", "todo_write", "subagent_run", "job_kill", "job_list",
]);
const reads = new Set(["read", "read_file", "view", "fs_read", "str_replace_editor"]);

const diagnostic = /error\b|exception\b|\b(?:fail(?:ed)?|fatal|panic:|traceback|TS\d+|HTTP [45]\d\d)/i;

function touchesVault(name, args, root) {
  if (readTargets(name, args, root).length) return true;
  for (const path of collectReadTargets(name, args, root)) {
    let full = resolve(path);
    try {
      full = realpathSync(full);
    } catch {}
    if (full === root || full.startsWith(root + sep)) return true;
  }
  return false;
}

function structured(text, lines) {
  if (!/^\s*[[{]/.test(text)) return;
  const sample = (v) => JSON.stringify(v).slice(0, 500);
  const keys = (v) => Object.keys(v).slice(0, 32).join(", ").slice(0, 500);
  try {
    const obj = JSON.parse(text);
    if (Array.isArray(obj))
      return `JSON array (${obj.length})\nFirst: ${sample(obj[0])}\nLast: ${sample(obj.at(-1))}`;
    return `JSON object keys: ${keys(obj)}\nSample: ${text.trimStart().slice(0, 1000)}`;
  } catch {}
  const records = lines.filter((s) => s.trim());
  if (records.length < 2) return;
  try {
    const first = JSON.parse(records[0]);
    if (
      ![...records.slice(0, 16), ...records.slice(-16)].every(
        (s) => s.trimStart().startsWith("{") && JSON.parse(s),
      )
    )
      return;
    return `NDJSON (${records.length} records) keys: ${keys(first)}\nFirst: ${records[0].slice(0, 700)}\nLast: ${records.at(-1).slice(0, 700)}`;
  } catch {}
}

function excerpt(lines) {
  const head = lines.slice(0, 30).join("\n").slice(0, 1500);
  const tail = lines.slice(-35).join("\n").slice(-1750);
  const error = lines.findIndex((line) => diagnostic.test(line));
  const parts = [head];
  if (error >= 0) {
    const at = lines[error].search(diagnostic);
    parts.push(`[first error @ line ${error + 1}] ${lines[error].slice(Math.max(0, at - 150), at + 450)}`);
  }
  parts.push(
    lines.length > 65 ? `[omitted lines 31–${lines.length - 35}, edges may be clipped]` : "[middle omitted]",
    tail,
  );
  return parts.join("\n");
}

// Lynn host: archive only successful text after policy, before any clipping.
// Pairs, native failures and background execution receipts remain intact.
export function ingress(controller, callId, name, args, text) {
  const { policy, root } = controller;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return; }
  }
  const dispatches = name === "run_code" ? controller.dispatches || [] : [];
  if (dispatches.some(d => d.isError || d.ok === false || touchesVault(d.name,d.arguments,root))) return;
  const read = (reads.has(name) && (name !== "str_replace_editor" || args?.command === "view")) ||
    (dispatches.length > 0 && dispatches.every(d => ["read","read_file","view","fs_read"].includes(d.name)));
  if (excluded.has(name) || name === "write_file" || name === "apply_patch" ||
      args?.run_in_background || touchesVault(name, args, root)) return;
  const cw = controller.cacheWriteMultiplier ?? 1;
  const readCap = POLICY_PRIORS.DEFAULT_READ_HARD_CAP;
  const base = read
    ? readCap
    : computeBashIngressThreshold(
        controller.rates, cw, controller.latest, policy.getCarrySteps(),
        POLICY_PRIORS.DEFAULT_PREVIEW_TOKENS, policy.getOffloadPrior(), readCap,
      );
  const floor = Number(process.env.PI_LIVE_COMPACT_INGRESS_MIN_TOKENS);
  const threshold = Number.isSafeInteger(floor) && floor > base ? floor : base;
  const large = text.length > 200000;
  if (!large && Buffer.byteLength(text) * 2 < threshold) return;
  const total = controller.estimate(text);
  if (total <= threshold && (!large || floor > total)) return;
  const lines = text.split("\n");
  const body = structured(text, lines) || excerpt(lines);
  const target = "ingress:" + callId;
  const frame = (saved) =>
    `${body}\n[shadow:${target}]\n[Live Compact ingress preview: ${lines.length} lines / ~${total} tokens (${saved} saved). Verbatim output archived as ${target} — call live_compact_context {"action":"read","target":"${target}","offset":1,"limit":120} or {"action":"read","target":"${target}","query":"..."} for omitted lines.]`;
  const preview = frame(total - controller.estimate(frame(total)));
  const cost = controller.estimate(preview);
  const bodyTokens = controller.estimate(body);
  if (cost >= total) return;
  if (
    !large && !read &&
    !shouldOffloadMeasuredIngress(
      controller.rates,
      cw,
      controller.latest,
      policy.getCarrySteps(),
      total,
      cost,
      policy.getOffloadPrior(),
      readCap,
      bodyTokens,
    )
  )
    return;
  return { preview, total, cost };
}

import { archiveTarget } from "./penro-ids.js";
const denied = () => { throw Error("Unknown or unavailable session archive"); };
export function readArchive(lookup, args, estimate) {
  const { target, query, limit = 160, column = 0 } = args;
  if (
    typeof target !== "string" ||
    target.length > 300 ||
    (query !== undefined && (typeof query !== "string" || query.length > 512))
  )
    denied();
  const { key, resultSeq, first, last } = archiveTarget(target) ?? {};
  const offset = args.offset ?? Number(first ?? 1);
  if (!key || ![offset, limit, column].every(Number.isSafeInteger) || offset < 1 || limit < 1 || column < 0)
    denied();
  const lines = lookup(key, resultSeq).split("\n");
  const end = Math.min(lines.length, Number(last ?? first ?? lines.length));
  if (offset > end || (first && offset < Number(first))) denied();
  const result = { target, totalLines: lines.length, offset, nextOffset: null, lines: [] };
  const fits = () => estimate(JSON.stringify(result)) <= 3900;
  for (let i = offset - 1; i < end; i++) {
    if (query && !lines[i].includes(query)) continue;
    if (result.lines.length >= Math.min(500, limit)) {
      result.nextOffset = i + 1;
      break;
    }
    const start = i === offset - 1 ? column : 0;
    const row = { line: i + 1, text: lines[i].slice(start, start + 16000) };
    result.lines.push(row);
    if (start + row.text.length < lines[i].length || !fits()) {
      result.nextOffset = i + 1;
      if (result.lines.length > 1) {
        result.lines.pop();
        break;
      }
      while (!fits() && row.text.length) row.text = row.text.slice(0, Math.floor(row.text.length / 2));
      if (/[\ud800-\udbff]$/.test(row.text)) row.text = row.text.slice(0, -1);
      if (!row.text) denied();
      result.nextColumn = start + row.text.length;
      break;
    }
  }
  return result;
}
