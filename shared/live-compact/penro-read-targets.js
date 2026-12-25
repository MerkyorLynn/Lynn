// Derived from Penro Loop v1.2.0 by Xiangjin Xie (muzhi-xie/penro-loop).
// Apache-2.0, see NOTICE and LICENSE-PENRO. Adapted for DSH Live Compact.
import { posix } from "node:path";
import { archiveTarget, validArchiveId } from "./penro-ids.js";

const toPosix = (path) => path.replaceAll("\\", "/");
const basename = (path) => posix.basename(toPosix(path));

// Preserve the UNC authority while resolving relative components on every host.
export function normalizeReadPath(path) {
  const value = toPosix(path.replace(/^@/, ""));
  const full = posix.normalize(value);
  return value.startsWith("//") && !full.startsWith("//") ? "/" + full : full;
}

export function failedCalls(messages) {
  const failed = new Set();
  for (const entry of messages ?? []) {
    const data = entry?.data ?? entry;
    const message = data?.message ?? data;
    if (!message || typeof message !== "object") continue;
    if (message.isError || data?.isError || data?.error) {
      for (const id of [message.resultFor, message.toolCallId, data?.subCallId, data?.callId])
        if (typeof id === "string" && id) failed.add(id);
      for (const id of Object.keys(message.resultContents ?? {})) failed.add(id);
    }
    for (const [id, error] of Object.entries(message.resultErrors ?? {}))
      if (error) failed.add(id);
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (block?.type !== "tool-result" || !(block.isError || block.error)) continue;
      const id = block.toolCallId ?? block.callId ?? block.id;
      if (typeof id === "string" && id) failed.add(id);
    }
  }
  return failed;
}

// The start and settled event use the same name/arguments vocabulary. Do not
// borrow a different outer call's dispatches, including when call IDs are reused.
export function ptcDispatches(session, callId) {
  if (typeof callId !== "string" || !callId) return [];
  const scan = (count, at) => {
    const result = [];
    for (let i = count - 1; i >= 0; i--) {
      const event = at(i), data = event?.data;
      if (!event) return;
      if ((event.type === "tool/call" && data?.callId === callId) ||
          (event.type === "assistant/message" && Array.isArray(data?.message?.content) && data.message.content.some(
            (block) => block.type === "tool-call" && block.id === callId,
          ))) break;
      if ((event.type === "tool/ptc-dispatch-start" || event.type === "tool/ptc-dispatch") &&
          data && (data.rootCallId ?? data.callId) === callId) result.push(event);
    }
    return result.reverse();
  };
  // Real sessions expose the next sequence number and direct indexed reads.
  // Stop at this call's issuance instead of materializing the entire log.
  if (typeof session?.eventAt === "function" && Number.isSafeInteger(session.seq) && session.seq >= 0) {
    try {
      const result = scan(session.seq, (seq) => session.eventAt(seq));
      if (result) return result;
    } catch { /* Detached or partial fixtures may only support snapshots. */ }
  }
  if (typeof session?.snapshotEvents !== "function") return [];
  const events = session.snapshotEvents();
  return scan(events.length, (index) => events[index]) ?? [];
}

const nonReadTools = new Set([
  'write', 'write_file', 'edit', 'edit_file', 'replace_file', 'delete', 'delete_file',
  'remove', 'rm', 'mv', 'move', 'mkdir',
]);
const shells = new Set(['bash', 'sh', 'shell', 'zsh', 'exec', 'exec_command', 'run_command']);
const nonReadCommands = new Set([
  ':', 'echo', 'printf', 'tee', 'ls', 'll', 'la', 'dir', 'rm', 'rmdir', 'mv', 'cp', 'touch', 'stat',
  'mkdir', 'chmod', 'chown', 'ln', 'test', '[', '[[', 'true', 'false', 'cd', 'pwd', 'export',
  'unset', 'basename', 'dirname', 'realpath', 'readlink', 'find', 'git',
]);
const optionValues = {
  head: ['-n', '-c', '--lines', '--bytes'],
  tail: ['-n', '-c', '--lines', '--bytes'],
  cut: ['-d', '-f', '-b', '-c', '--delimiter', '--fields', '--bytes', '--characters'],
  grep: ['-A', '-B', '-C', '-m', '--include', '--exclude'],
  rg: ['-A', '-B', '-C', '-m', '-g', '--glob', '-t', '--type'],
  awk: ['-F', '-v'],
  jq: ['-L'],
};

// Take only input operands. A grep pattern, sed program or output destination may itself name an archive.
function inputs([command, ...args]) {
  if (!command) return [];
  const tool = basename(command);
  if (nonReadCommands.has(tool) || tool.includes('=')) return [];
  const takesProgram = ['grep', 'rg', 'sed', 'awk', 'jq'].includes(tool);
  let needsProgram = takesProgram;
  let options = true;
  const files = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (options && arg === '--') {
      options = false;
    } else if (options && arg.startsWith('-') && arg !== '-') {
      if (tool === 'sed' && (/^-[^-]*i/.test(arg) || arg.startsWith('--in-place'))) return [];
      if (tool === 'rg' && (arg === '--files' || arg === '--type-list')) return [];
      if (takesProgram && /^(-[ef]|--(regexp|expression|file)(=|$))/.test(arg)) {
        if (/^(-[ef]|--(regexp|expression|file))$/.test(arg)) i++;
        needsProgram = false;
      } else if (tool === 'jq' && ['--arg', '--argjson'].includes(arg)) i += 2;
      else if (Object.hasOwn(optionValues, tool) && optionValues[tool].includes(arg)) i++;
      else if (!takesProgram && arg.includes('=')) files.push(arg.slice(arg.indexOf('=') + 1));
    } else if (needsProgram) needsProgram = false;
    else files.push(arg);
  }
  return files;
}

function commandArgs(words) {
  const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
  let start = 0;
  while (start < words.length) {
    while (assignment.test(words[start])) start++;
    const name = words[start] ? basename(words[start]) : '';
    if (name === 'env') {
      start++;
      while (words[start] && words[start].startsWith('-')) start++;
      continue;
    }
    if (name === 'command') {
      start++;
      while (words[start] && words[start].startsWith('-')) {
        if (words[start] === '--') { start++; break; }
        start++;
      }
      continue;
    }
    break;
  }
  return words.slice(start);
}

// A heredoc belongs to the command that declares it, even in a pipeline.
function heredoc(command, start, delimiter, stripTabs) {
  let line = start;
  while (line < command.length) {
    const newline = command.indexOf('\n', line);
    const end = newline < 0 ? command.length : newline;
    const text = command.slice(line, end);
    if ((stripTabs ? text.replace(/^\t+/, '') : text) === delimiter)
      return { body: command.slice(start, line), end };
    line = end + 1;
  }
  return { body: command.slice(start), end: command.length };
}

// Tokenize literal commands only. Quoted operators stay in their word. Never evaluate shell input.
function shellInputs(command) {
  const files = [];
  let args = [];
  let redirected;
  let heredocEnd = -1;
  let word;
  let quotedWord = false;
  let quote = '';
  let redirect = '';
  let i = 0;
  const finishWord = () => {
    if (word !== undefined && (redirect === '<<' || redirect === '<<-')) {
      const start = (heredocEnd >= 0 ? heredocEnd : command.indexOf('\n', i)) + 1;
      if (start > 0) {
        const doc = heredoc(command, start, word, redirect === '<<-');
        redirected = doc.body;
        heredocEnd = doc.end;
      }
    }
    if (word !== undefined && !redirect) args.push(word);
    if (word !== undefined && redirect === '<') redirected = word;
    if (word !== undefined) redirect = '';
    word = undefined;
    quotedWord = false;
  };
  let skip = false;
  let success;
  const finishCommand = (operator) => {
    finishWord();
    if (operator === '\n' && heredocEnd >= 0) {
      i = heredocEnd;
      heredocEnd = -1;
    }
    if (redirected) args.push('--', redirected);
    if (!skip) {
      const resolved = commandArgs(args);
      files.push(...inputs(resolved));
      success = resolved[0] === 'false' ? false : ['true', ':', 'echo'].includes(resolved[0]) ? true : undefined;
    }
    skip = (operator === '&&' && success === false) || (operator === '||' && success === true);
    args = [];
    redirected = undefined;
    redirect = '';
  };
  for (; i <= command.length; i++) {
    const c = command[i] ?? '\n';
    if (c === '\\' && quote !== "'") {
      const next = command[i + 1];
      // Double quotes only escape shell-special characters. Unquoted words preserve `\` as a
      // Windows path separator before ordinary path characters (drive-letter, relative, rooted,
      // and UNC paths) while keeping POSIX escapes (`\cat`, `\&`, `\ `, `\\`) intact.
      const isUncLead = !word && next === '\\' && /[\p{L}\p{N}_.-]/u.test(command[i + 2] ?? '');
      const isPathChar = Boolean(next && /[\p{L}\p{N}_.-]/u.test(next));
      const separator = quote === '"'
        ? Boolean(next && !'"\\$`\n'.includes(next))
        : Boolean(
            isUncLead ||
            (isPathChar && (word ? true : /^\\[^\s"';&|<>]*\\/.test(command.slice(i)))),
          );
      if (separator) {
        word = (word ?? '') + c;
        continue;
      }
      if (++i >= command.length) return files;
      if (command[i] !== '\n') {
        quotedWord = true;
        word = (word ?? '') + command[i];
      }
    } else if (quote) {
      if (c === quote) quote = '';
      else word = (word ?? '') + c;
    } else if (c === '"' || c === "'") {
      quote = c;
      quotedWord = true;
      word ??= '';
    } else if (c === '#' && word === undefined) {
      while (i < command.length && command[i] !== '\n') i++;
      finishCommand('\n');
    } else if (c === '&' && command[i + 1] === '>') {
      finishWord();
      redirect = '>';
      i += command[i + 2] === '>' ? 2 : 1;
    } else if (c === '>' || c === '<') {
      // An adjacent descriptor belongs to the redirection, not the command's operands.
      if (!quotedWord && word && /^\d+$/.test(word)) word = undefined;
      finishWord();
      if (c === '<' && command[i + 1] === '<') {
        redirect = command[i + 2] === '<' ? '<<<' : command[i + 2] === '-' ? '<<-' : '<<';
        i += redirect.length - 1;
      } else if (command[i + 1] === '&') {
        redirect = c + '&';
        i++;
      } else redirect = c;
    } else if (';&|\n'.includes(c)) {
      const double = (c === '&' || c === '|') && command[i + 1] === c;
      finishCommand(double ? c + c : c);
      if (double) i++;
    } else if (/\s/.test(c)) finishWord();
    else word = (word ?? '') + c;
  }
  return files;
}

const directReads = new Set(["read", "read_file", "read_lines", "view", "view_file", "fs_read", "grep", "rg", "search"]);
const contextTools = new Set(["live_compact_context", "penro_context"]);
const searchTools = new Set(["search", "grep", "rg"]);
const pathFields = new Set(["path", "paths", "file", "files", "file_path", "filePath", "filename", "directory", "directories", "target", "uri"]);
const splitInputs = /[\s"'\x60()[\]{},;=<>|&]+/;

export function isDirectRead(tool) {
  return directReads.has(tool);
}

function argumentsOf(raw) {
  try {
    const args = typeof raw === "string" ? JSON.parse(raw) : raw;
    return args && typeof args === "object" && !Array.isArray(args) ? args : undefined;
  } catch {
    return;
  }
}

function readInputs(tool, args) {
  if (!args || nonReadTools.has(tool) || contextTools.has(tool) || tool === "run_code") return [];
  if (tool === "str_replace_editor" && args.command !== "view") return [];
  if (shells.has(tool) || tool === "pwsh" || tool === "powershell") {
    const command = args.command ?? args.cmd;
    return typeof command === "string" ? shellInputs(command).map((text) => ({ text, literal: true, shell: true })) : [];
  }
  const result = [];
  const seen = new Set();
  const visit = (value, key, literal = false) => {
    if (searchTools.has(tool) && ["query", "pattern", "regexp"].includes(key)) return;
    literal ||= pathFields.has(key);
    if (typeof value === "string") result.push({ text: value, literal });
    else if (value && typeof value === "object" && !seen.has(value)) {
      seen.add(value);
      for (const [name, child] of Object.entries(value)) visit(child, name, literal);
    }
  };
  for (const [key, value] of Object.entries(args)) visit(value, key);
  return result;
}

function inputTokens({ text, literal, shell }) {
  // A real quoted path may contain spaces. An inline program or heredoc may
  // instead contain several quoted paths, so retain upstream token boundaries.
  return literal && (!shell || !/["'`\r\n()[\]{},;]/.test(text)) ? [text] : text.split(splitInputs);
}

function contextTarget(args) {
  if (args?.action !== "read") return;
  const parsed = archiveTarget(args.target);
  if (!parsed) return;
  const key = parsed.key;
  if (key === "fold:index") return key;
  const match = /^(ingress|fold|cut):(.+?)(:catalog)?$/.exec(key);
  if (match) {
    const [, kind, id, catalog] = match;
    if (!validArchiveId(kind, id) || (catalog && kind !== "fold")) return;
    return `${kind}:${id}${catalog ?? ""}`;
  }
  if (validArchiveId("ingress", key)) return "ingress:" + key;
}

// Ordinary file reuse and archive feedback share the same parsed operands.
// Programs, search patterns, output redirects and known writes never enter it.
export function collectReadTargets(tool, raw, root) {
  const args = argumentsOf(raw);
  if (!args) return [];
  if (tool === "live_compact_context") {
    const target = contextTarget(args);
    return target ? [target] : [];
  }
  if (tool === "penro_context") return args.action === "read" ? ["history.txt"] : [];
  const targets = new Set();
  for (const input of readInputs(tool, args)) {
    for (const value of inputTokens(input)) {
      if (!value || value === "-" || value.length > 4096) continue;
      if (!input.literal && !/[\\/]|\.[\p{L}\p{N}_-]+$/u.test(value)) continue;
      targets.add(normalizeReadPath(value));
    }
  }
  return [...targets];
}

function inRoot(path, root) {
  const windows = /^[A-Za-z]:|^\/\//.test(root);
  const target = windows ? path.toLowerCase() : path;
  const base = windows ? root.toLowerCase() : root;
  return target === base || target.startsWith(base + "/");
}

export function readTargets(tool, raw, root) {
  const args = argumentsOf(raw);
  if (!args) return [];
  if (contextTools.has(tool)) return collectReadTargets(tool, args, root);
  const normRoot = root ? normalizeReadPath(root).replace(/\/$/, "") : undefined;
  const ownSession = normRoot ? posix.basename(normRoot) : undefined;
  const targets = new Set();
  for (const input of readInputs(tool, args)) {
    for (const rawToken of inputTokens(input)) {
      if (!rawToken) continue;
      let full = normalizeReadPath(rawToken);
      const inside = normRoot && inRoot(full, normRoot);
      if (inside) full = ".penro/" + full.slice(normRoot.length).replace(/^\//, "");
      let offload;
      if (normRoot) {
        offload = full.match(/^(?:\.penro\/)?(tool-out\/[^/]+)$/);
        if (!offload && ownSession) {
          const prefix = `.penro/${ownSession}/`;
          if (full.startsWith(prefix)) offload = full.slice(prefix.length).match(/^(tool-out\/[^/]+)$/);
        }
      } else offload = full.match(/(?:^|\/)(tool-out\/[^/]+)$/);
      const archive = full.match(/(?:^|\/)\.penro\/(?:[^/]+\/)?(history\.txt|catalog(?:\/.*)?)$/);
      if (offload) targets.add(offload[1]);
      else if (archive) targets.add(archive[1]);
      else if (inside) targets.add("shadow:" + full.slice(".penro/".length));
      else if (/(?:^|\/)(?:compaction-spine\/shadow|spine-shadow)(?:\/|$)/i.test(full))
        targets.add("shadow:" + full);
    }
  }
  return [...targets];
}
