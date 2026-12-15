// Spawns Claude / Codex / Antigravity / OpenCode CLIs headlessly and normalizes their streaming output
// into a small event vocabulary the UI understands:
//   {t:'session', id}            session id became known (new sessions)
//   {t:'text', text}             assistant text delta
//   {t:'text_end'}               assistant text block finished
//   {t:'thinking'}               model is reasoning
//   {t:'tool', name, summary}    tool call started
//   {t:'tool_done', error}       tool call finished
//   {t:'mcp', servers}           MCP servers the CLI loaded for this run ([{name, status}], Claude only)
//   {t:'ask', ...}               agent asked the user a question
//   {t:'ask_done', ...}          question answered or skipped
//   {t:'approval', ...}          agent requested permission to run a tool (Claude Code can_use_tool)
//   {t:'approval_done', ...}     permission request allowed or denied
//   {t:'done', ok, error, result, cost, usage, durationMs}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { spawnCli, IS_WIN } from './platform.js';
import { binFor, TOOL_IDS } from './tools.js';
import { tr } from './i18n.js';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import { summarizeTool } from './sources/common.js';
import { agyArtifactsInArgs, agyArtifactBlock } from './sources/agy.js';
import { rememberPiSessionDir } from './sources/pi.js';
import { getKV, setKV, patchSessionMeta, sessionTitle } from './store.js';
import { codexDefaultFallback } from './providers.js';
import { clip, ONESHOT_DIR, ROOT } from './util.js';
import { noteMcpStatus, isServer } from './mcp.js';
import { stripJsonc } from './opencode-config.js';
import { createRunEvents } from './run-events.js';
import { claudePermArgs, codexPermArgs, agyPermArgs, opencodePermArgs, piPermArgs, codexSandboxBlockDetail, codexNetworkBlocked, codexSandboxDisabled, isOpenCodePermissionError, normalizePerm, tomlString } from './permissions.js';
import { normalizeAskQuestions } from './mcp-ask.js';
import { assertWorkspaceUsable } from './worktrees.js';
import { runBeforeRunHooks, emitExtensionEvent } from './extensions.js';

const runs = new Map();         // runId -> run
const activeByKey = new Map();  // "<tool>:<sessionId>" -> runId
const runByAskToken = new Map(); // per-run 192-bit bearer token -> run
const MCP_ASK_SCRIPT = path.join(ROOT, 'server', 'mcp-ask.js');
const MCP_ASK_TOOLS = new Set(['codex', 'opencode']);
let askEndpointUrl = null;
/** Enable per-run MCP `ask_user` injection pointing at Baton's local HTTP server. */
export function setAskEndpoint(url) { askEndpointUrl = url || null; }
export const bus = new EventEmitter(); // 'run_end' (run)
bus.setMaxListeners(100);

export const childPids = new Set();

// When Baton's own runs of each session started and ended. A run killed hard (Stop escalating to SIGKILL, OOM) never
// writes OpenCode's idle entry, so its session stays "busy" in opencode.db; this tells live.js that busy was ours.
const runSpans = new Map(); // "<tool>:<id>" -> { startedAt, endedAt }
export function batonRunSpan(key) { return runSpans.get(key) || null; }
export function rememberRunSpan(key, startedAt, endedAt) {
  runSpans.delete(key);
  runSpans.set(key, { startedAt, endedAt });
  if (runSpans.size > 500) runSpans.delete(runSpans.keys().next().value); // oldest first
}

/** Test hook (scripts/compat-smoke.mjs): sees every raw JSON event a CLI streams, before parsing. */
export const rawTap = { fn: null };

/** Environment for child CLIs: drop variables that would make a nested CLI think it's inside another session. */
export function childEnv(extra = {}) {
  const env = { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1', ...extra };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_CODE_') || k === 'CLAUDE_PID' || k === 'CLAUDE_EFFORT'
      || k.startsWith('CODEX_THREAD') || k === 'CODEX_SANDBOX' || k === 'OPENCODE'
      || k === 'PI_CODING_AGENT' || k === 'PI_SESSION_ID' || k === 'PI_SESSION_FILE' || k === 'PI_PROVIDER' || k === 'PI_MODEL' || k === 'PI_REASONING_LEVEL'
      || (k === 'AI_AGENT' && env[k] === 'pi')) delete env[k];
  }
  return env;
}

export function getRun(id) { return runs.get(id) || null; }
/** Baton runs of `tool` starting a new session whose id hasn't arrived yet: [{ cwd, startedAt }]. */
export function pendingNewRuns(tool) {
  return [...runs.values()].filter((r) => r.tool === tool && r.status === 'running' && !r.sessionId && r.cwd)
    .map((r) => ({ cwd: r.cwd, startedAt: r.startedAt }));
}
export function activeRunFor(key) {
  const id = activeByKey.get(key);
  const r = id && runs.get(id);
  return r && r.status === 'running' ? r : null;
}
export function listRuns() {
  return [...runs.values()].map(publicRun).sort((a, b) => b.startedAt - a.startedAt);
}
/** A run's session name, read live so a rename made while it runs shows up in the pill and the alerts. */
export function runTitle(r) {
  return r.sessionId ? sessionTitle(`${r.tool}:${r.sessionId}`, r.title) : r.title;
}
export function publicRun(r) {
  const waitingAsk = Boolean(r.pendingAsk?.input?.questions?.length || r.deferredAsk?.questions?.length);
  const waitingApproval = Boolean(r.pendingApprovals?.size);
  return {
    id: r.id, tool: r.tool, sessionId: r.sessionId, cwd: r.cwd, status: r.status, startedAt: r.startedAt,
    endedAt: r.endedAt, prompt: clip(r.prompt, 200), model: r.model, perm: r.perm, error: r.error, title: runTitle(r),
    waiting: waitingAsk || waitingApproval,
    waitingKind: waitingAsk ? 'question' : waitingApproval ? 'approval' : null,
  };
}

function rememberBatonSession(tool, id) {
  if (!id) return;
  const k = `baton_${tool}_ids`;
  const ids = new Set(getKV(k, []) || []);
  if (!ids.has(id)) { ids.add(id); setKV(k, [...ids].slice(-2000)); }
}

// ---------- command builders ----------
function claudeCmd({ sessionId, model, effort, perm, prompt, images }) {
  // stream-json in + `--permission-prompt-tool stdio` = the Agent SDK control protocol. That is what makes
  // Claude Code offer AskUserQuestion in headless mode: the question arrives as a control_request and the
  // answer goes back on stdin (stdin stays open until the result, see startRun).
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio'];
  const content = [{ type: 'text', text: prompt }];
  for (const im of images || []) content.push({ type: 'image', source: { type: 'base64', media_type: im.mime, data: fs.readFileSync(im.path).toString('base64') } });
  const stdin = JSON.stringify({ type: 'control_request', request_id: 'baton-init', request: { subtype: 'initialize' } }) + '\n'
    + JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
  if (sessionId) args.push('--resume', sessionId);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  args.push(...claudePermArgs(perm));
  return { bin: 'claude', args, stdin, keepOpen: true };
}

function codexCmd({ sessionId, model, effort, perm, prompt, images, cwd, askMcp }) {
  const args = ['exec'];
  if (sessionId) args.push('resume');
  for (const im of images || []) args.push(`--image=${im.path}`);
  args.push('--json', '--skip-git-repo-check');
  model ||= codexDefaultFallback(); // config.toml's model isn't offered on this ChatGPT account
  if (model) args.push('-m', model);
  if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
  if (askMcp) {
    args.push(
      '-c', `mcp_servers.baton_ask.command=${tomlString(process.execPath)}`,
      '-c', `mcp_servers.baton_ask.args=[${tomlString(askMcp.script)}]`,
      '-c', `mcp_servers.baton_ask.env={BATON_ASK_URL=${tomlString(askMcp.url)},BATON_ASK_TOKEN=${tomlString(askMcp.token)}}`,
      '-c', 'mcp_servers.baton_ask.default_tools_approval_mode="approve"',
      '-c', 'mcp_servers.baton_ask.startup_timeout_sec=10',
      '-c', 'mcp_servers.baton_ask.tool_timeout_sec=15',
    );
  }
  args.push(...codexPermArgs(perm, cwd)); // auto: workspace sandbox + network, git folder and package caches
  if (sessionId) args.push(sessionId);
  args.push('-');
  return { bin: 'codex', args, stdin: prompt };
}

function agyCmd({ sessionId, model, effort, perm, prompt, images, cwd }) {
  // agy print mode only accepts text, so images are saved inside the workspace and referenced by path
  if (images?.length) {
    const rel = images.map((im) => `- ${path.relative(cwd, im.path)}`).join('\n');
    // fixed marker (readAgy strips it back out of the transcript) — not translated on purpose
    prompt = `${prompt}\n\n[Baton 첨부 이미지 ${images.length}장 — read_file 도구로 열어서 확인하세요 / open these image files with read_file]\n${rel}`;
  }
  const args = [`-p=${prompt}`, '--output-format', 'stream-json'];
  if (sessionId) args.push('--conversation', sessionId);
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  args.push(...agyPermArgs(perm)); // auto: accept-edits + allow rules for common dev programs (see permissions.js)
  return { bin: 'agy', args, stdin: null };
}

/** OpenCode 2's --model value: "provider/model#variant", where the variant is the model's reasoning level. */
export const opencodeModelArg = (model, effort) => (model && effort ? `${model}#${effort}` : model);

// --standalone: each run gets a private OpenCode server that ends with it. Without it the first run starts
// OpenCode's shared background service, which would then live inside Baton's own service (stopped with every
// Baton restart, taking the user's terminal sessions with it) and outlive every run.
const OPENCODE_RUN = ['run', '--format', 'json', '--standalone'];

// OpenCode 1 rejects the flags above by printing its yargs usage ("opencode run [message..]") and exiting 1.
const OPENCODE_V1_USAGE = /^opencode run \[message\.\.\]/m;

// A run that stopped on the CLI's usage/rate limit. Wording drifts between CLI versions, e.g. Claude Code
// went from "5-hour limit reached ∙ resets 3pm" to "You've hit your 5-hour limit · resets 1:20pm (Asia/Seoul)",
// so allow a few words between "hit/reached your" and "limit".
const LIMIT_ERROR = /rate.?limit|usage limit|limit (?:reached|exceeded)|(?:hit|reached) your (?:[\w-]+ ){0,3}limits?\b|\b(?:5-hour|weekly|daily|session) limit\b|quota|exceeded your|exhausted your|resource.?exhausted|out of (?:credits|tokens)|\b429\b|too many requests|resets? (?:at|in)\b/i;
export function isLimitError(text) { return LIMIT_ERROR.test(String(text || '')); }
const opencodeV1Error = () => tr('OpenCode 1은 더 이상 지원하지 않아요. 설정 → 시작하기에서 OpenCode를 업데이트해주세요');

const isPlainObj = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v));

/**
 * Merge Baton's per-run `baton_ask` MCP server into any pre-existing OPENCODE_CONFIG_CONTENT (JSON/JSONC).
 * Returns null if `existingRaw` is non-empty and cannot be safely parsed, so user config is never wiped.
 */
export function opencodeAskConfig(askMcp, existingRaw = process.env.OPENCODE_CONFIG_CONTENT) {
  let base = {};
  const trimmed = typeof existingRaw === 'string' ? existingRaw.trim() : '';
  if (trimmed) {
    try {
      const parsed = JSON.parse(stripJsonc(trimmed));
      if (!isPlainObj(parsed)) return null;
      base = parsed;
    } catch {
      return null;
    }
  }
  const mcpBase = isPlainObj(base.mcp) ? base.mcp : {};
  const hasV2Servers = isPlainObj(mcpBase.servers) && !isServer(mcpBase.servers);
  const mcpRest = {};
  const legacyServers = {};
  for (const [k, v] of Object.entries(mcpBase)) {
    if (k === 'servers' && hasV2Servers) continue;
    if (isServer(v)) legacyServers[k] = v;
    else mcpRest[k] = v;
  }
  const serversBase = hasV2Servers ? mcpBase.servers : {};
  const permPatch = Array.isArray(base.permissions)
    ? { permissions: [...base.permissions, { action: 'baton_ask_*', resource: '*', effect: 'allow' }] }
    : {
        permission: typeof base.permission === 'string'
          ? { '*': base.permission, 'baton_ask_*': 'allow' }
          : { ...(isPlainObj(base.permission) ? base.permission : {}), 'baton_ask_*': 'allow' },
      };
  return JSON.stringify({
    ...base,
    ...permPatch,
    mcp: {
      ...mcpRest,
      servers: {
        ...legacyServers,
        ...serversBase,
        baton_ask: {
          type: 'local',
          command: [process.execPath, askMcp.script],
          environment: { BATON_ASK_FILE: askMcp.tokenFile },
        },
      },
    },
  });
}

function opencodeCmd({ sessionId, model, effort, perm, prompt, images, askMcp }) {
  // `opencode run` reads the message from stdin when it isn't a TTY; --format json emits one JSON event per line
  const args = [...OPENCODE_RUN];
  if (sessionId) args.push('--session', sessionId);
  if (model) args.push('--model', opencodeModelArg(model, effort));
  args.push(...opencodePermArgs(perm));
  for (const im of images || []) args.push('--file', im.path);
  const env = askMcp?.configContent ? { OPENCODE_CONFIG_CONTENT: askMcp.configContent } : null;
  return { bin: 'opencode', args, stdin: prompt, env };
}

function piCmd({ sessionId, model, effort, perm, prompt, images }) {
  // `pi --mode json` reads piped stdin as the initial prompt and combines any `@file` args (images) into it
  const args = ['--mode', 'json'];
  if (sessionId) args.push('--session', sessionId);
  if (model) args.push('--model', model);
  if (effort) args.push('--thinking', effort);
  args.push(...piPermArgs(perm));
  if (images?.length) {
    args.push('--');
    for (const im of images) args.push(`@${im.path}`);
  }
  return { bin: 'pi', args, stdin: prompt };
}

const cleanOneLine = (s, max = 200) => clip(String(s || '').replace(/\s+/g, ' ').trim(), max);
function toolSummaryFromInput(tool, input) {
  if (!input) return '';
  if (typeof input === 'object' && !Array.isArray(input) && !Object.keys(input).length) return '';
  const s = summarizeTool(tool, input);
  return s === '{}' ? '' : s;
}
function normalizeDeniedDetails(list) {
  const out = [];
  const seen = new Set();
  for (const d of list || []) {
    if (!d || typeof d !== 'object') continue;
    const tool = cleanOneLine(d.tool || d.name || 'tool', 80) || 'tool';
    const summary = cleanOneLine(d.summary || '', 180);
    const reason = cleanOneLine(d.reason || '', 200);
    const k = `${tool}\0${summary}\0${reason}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ tool, ...(summary ? { summary } : {}), ...(reason ? { reason } : {}) });
    if (out.length >= 8) break;
  }
  return out;
}

function isAllowPermissionSuggestion(s) {
  if (!isPlainObj(s) || typeof s.type !== 'string') return false;
  if (s.type === 'addRules' || s.type === 'replaceRules') {
    if (s.behavior && s.behavior !== 'allow') return false;
    return Array.isArray(s.rules) && s.rules.some((r) => isPlainObj(r) && typeof r.toolName === 'string' && r.toolName.trim());
  }
  if (s.type === 'addDirectories') {
    return Array.isArray(s.directories) && s.directories.some((d) => typeof d === 'string' && d.trim());
  }
  if (s.type === 'setMode') {
    return typeof s.mode === 'string' && s.mode.trim().length > 0;
  }
  return false;
}

export function describePermissionSuggestion(s) {
  const destination = typeof s.destination === 'string' ? s.destination : '';
  if (s.type === 'addRules' || s.type === 'replaceRules') {
    const rules = (s.rules || [])
      .filter((r) => isPlainObj(r) && typeof r.toolName === 'string' && r.toolName.trim())
      .map((r) => {
        const name = r.toolName.trim();
        const content = typeof r.ruleContent === 'string' && r.ruleContent.length ? r.ruleContent : '';
        return content ? `${name}(${content})` : name;
      });
    return { type: s.type, destination, rules };
  }
  if (s.type === 'addDirectories') {
    const directories = (s.directories || [])
      .filter((d) => typeof d === 'string' && d.trim());
    return { type: s.type, destination, directories };
  }
  if (s.type === 'setMode') {
    return { type: s.type, destination, mode: typeof s.mode === 'string' ? s.mode.trim() : '' };
  }
  return { type: String(s.type || ''), destination };
}

function sanitizePermissionUpdate(s, { destinationOverride = null } = {}) {
  const dest = destinationOverride || (typeof s.destination === 'string' && s.destination ? s.destination : 'session');
  if (s.type === 'addRules' || s.type === 'replaceRules') {
    const rules = (s.rules || [])
      .filter((r) => isPlainObj(r) && typeof r.toolName === 'string' && r.toolName.trim())
      .map((r) => {
        const entry = { toolName: r.toolName.trim() };
        if (typeof r.ruleContent === 'string' && r.ruleContent.length) entry.ruleContent = r.ruleContent;
        return entry;
      });
    if (!rules.length) return null;
    return { type: s.type, rules, behavior: s.behavior || 'allow', destination: dest };
  }
  if (s.type === 'addDirectories') {
    const directories = (s.directories || []).filter((d) => typeof d === 'string' && d.trim());
    if (!directories.length) return null;
    return { type: 'addDirectories', directories, destination: dest };
  }
  if (s.type === 'setMode') {
    const mode = typeof s.mode === 'string' ? s.mode.trim() : '';
    if (!mode) return null;
    return { type: 'setMode', mode, destination: dest };
  }
  return null;
}

const PERSISTENT_DESTINATIONS = new Set(['localSettings', 'projectSettings', 'userSettings']);

export function buildUpdatedPermissions(rawSuggestions, scope, { destination = null, suppressAlwaysAllow = false } = {}) {
  if (scope !== 'session' && scope !== 'always') return null;
  if (!Array.isArray(rawSuggestions) || !rawSuggestions.length) return null;
  const eligible = rawSuggestions.filter(isAllowPermissionSuggestion);
  if (!eligible.length) return null;
  if (scope === 'session') {
    const out = eligible.map((s) => sanitizePermissionUpdate(s, { destinationOverride: 'session' })).filter(Boolean);
    return out.length ? out : null;
  }
  if (suppressAlwaysAllow) return null;
  const persistent = eligible.filter((s) => PERSISTENT_DESTINATIONS.has(s.destination));
  if (!persistent.length) return null;
  const dests = [...new Set(persistent.map((s) => s.destination))];
  const targetDest = destination || (dests.length === 1 ? dests[0] : null);
  if (!targetDest || !dests.includes(targetDest)) return null;
  const out = persistent
    .filter((s) => s.destination === targetDest)
    .map((s) => sanitizePermissionUpdate(s))
    .filter(Boolean);
  return out.length ? out : null;
}

function clipApprovalValue(v, state = { truncated: false }, depth = 0) {
  if (v == null || typeof v === 'boolean' || typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (v.length > 4000) { state.truncated = true; return `${v.slice(0, 4000)}…`; }
    return v;
  }
  if (depth >= 4) { state.truncated = true; return '[…]'; }
  if (Array.isArray(v)) {
    if (v.length > 30) state.truncated = true;
    return v.slice(0, 30).map((x) => clipApprovalValue(x, state, depth + 1));
  }
  if (typeof v === 'object') {
    const entries = Object.entries(v);
    if (entries.length > 40) state.truncated = true;
    const out = {};
    for (const [k, val] of entries.slice(0, 40)) {
      out[k] = clipApprovalValue(val, state, depth + 1);
    }
    return out;
  }
  return String(v);
}

// ---------- stream parsers ----------
function claudeParser(run) {
  const toolIdx = new Map();
  const handledApprovalIds = new Set();
  const handledApprovalsFallback = [];
  run._markApprovalHandled = (pending) => {
    if (!pending) return;
    if (pending.toolUseId) handledApprovalIds.add(pending.toolUseId);
    else handledApprovalsFallback.push({ tool: pending.tool, summary: pending.summary || '' });
  };
  const consumeHandledDenial = (dId, tool, summary) => {
    if (dId && handledApprovalIds.has(dId)) return true;
    const idx = handledApprovalsFallback.findIndex((x) => x.tool === tool && (!summary || !x.summary || x.summary === summary));
    if (idx >= 0) {
      handledApprovalsFallback.splice(idx, 1);
      return true;
    }
    return false;
  };
  return (e) => {
    if (e.type === 'system' && e.subtype === 'init') {
      run.structuredAsk = true;
      if (e.session_id) run.setSession(e.session_id);
      if (e.model) run.model = run.model || e.model;
      if (Array.isArray(e.mcp_servers)) {
        // which MCP servers this run actually loaded, and whether each one connected
        run.mcp = e.mcp_servers.map((x) => ({ name: x.name, status: x.status }));
        noteMcpStatus('claude', run.cwd, run.mcp);
        if (run.mcp.length) run.emit({ t: 'mcp', servers: run.mcp });
      }
    } else if (e.type === 'stream_event') {
      const ev = e.event || {};
      if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') run.emit({ t: 'text', text: ev.delta.text });
      else if (ev.type === 'content_block_start' && ev.content_block?.type === 'thinking') run.emit({ t: 'thinking' });
      else if (ev.type === 'content_block_stop') run.emit({ t: 'text_end' });
    } else if (e.type === 'assistant') {
      for (const p of e.message?.content || []) {
        if (p.type === 'tool_use') {
          toolIdx.set(p.id, true);
          run.emit({ t: 'tool', name: p.name, summary: summarizeTool(p.name, p.input) });
        }
      }
    } else if (e.type === 'user') {
      for (const p of e.message?.content || []) {
        if (p.type === 'tool_result') run.emit({ t: 'tool_done', error: Boolean(p.is_error) });
      }
    } else if (e.type === 'control_request') {
      const r = e.request || {};
      if (r.subtype === 'can_use_tool' && r.tool_name === 'AskUserQuestion' && Array.isArray(r.input?.questions)) {
        // the agent asks the user to choose — show it in the chat and wait for the answer (answerRun)
        run.pendingAsk = { requestId: e.request_id, input: r.input, at: Date.now() };
        run.emit({ t: 'ask', requestId: e.request_id, questions: r.input.questions.map((q) => ({
          question: String(q.question || ''), header: q.header || '', multiSelect: Boolean(q.multiSelect),
          options: (q.options || []).map((o) => ({ label: String(o.label || ''), description: o.description || '' })),
        })) });
        bus.emit('run_ask', run);
      } else if (r.subtype === 'can_use_tool') {
        // Live tool approval card: pause this tool call until the user allows or denies it (respondApproval).
        const tool = cleanOneLine(r.tool_name || 'tool', 80) || 'tool';
        const displayName = cleanOneLine(r.display_name || r.title || '', 120);
        const rawInput = isPlainObj(r.input) ? r.input : {};
        const summary = toolSummaryFromInput(tool, rawInput);
        const description = cleanOneLine(r.description || (typeof rawInput.description === 'string' ? rawInput.description : ''), 240);
        const reason = cleanOneLine(r.decision_reason || '', 240);
        const blockedPath = cleanOneLine(r.blocked_path || '', 260);
        const rawSuggestions = Array.isArray(r.permission_suggestions)
          ? r.permission_suggestions.filter(isAllowPermissionSuggestion)
          : [];
        const suppressAlwaysAllow = Boolean(r.suppress_always_allow_rule);
        const suggestions = rawSuggestions.map(describePermissionSuggestion);
        const persistentDests = suppressAlwaysAllow
          ? []
          : [...new Set(rawSuggestions.filter((s) => PERSISTENT_DESTINATIONS.has(s.destination)).map((s) => s.destination))];
        const alwaysOptions = persistentDests.map((dest) => ({
          destination: dest,
          suggestions: rawSuggestions.filter((s) => s.destination === dest).map(describePermissionSuggestion),
        }));
        const clipState = { truncated: false };
        const clippedInput = clipApprovalValue(rawInput, clipState);
        const inputTruncated = clipState.truncated;
        const approval = {
          requestId: e.request_id,
          tool,
          displayName,
          summary,
          description,
          reason,
          blockedPath,
          input: rawInput,
          inputTruncated,
          fullInputViewed: !inputTruncated,
          toolUseId: typeof r.tool_use_id === 'string' ? r.tool_use_id : '',
          rawSuggestions,
          suppressAlwaysAllow,
          suggestions,
          alwaysOptions,
          perm: run.perm,
          at: Date.now(),
        };
        run.pendingApprovals.set(e.request_id, approval);
        run.emit({
          t: 'approval',
          requestId: e.request_id,
          tool,
          ...(displayName && displayName !== tool ? { displayName } : {}),
          summary,
          ...(description ? { description } : {}),
          ...(reason ? { reason } : {}),
          ...(blockedPath ? { blockedPath } : {}),
          input: clippedInput,
          ...(inputTruncated ? { inputTruncated: true } : {}),
          ...(suppressAlwaysAllow ? { suppressAlwaysAllow: true } : {}),
          suggestions,
          alwaysOptions,
          perm: run.perm,
          at: approval.at,
        });
        bus.emit('run_approval', run, approval);
      } else run.control(null, e.request_id, 'unsupported control request');
    } else if (e.type === 'control_cancel_request') {
      const cancelId = typeof e.request_id === 'string' ? e.request_id
        : typeof e.request?.request_id === 'string' ? e.request.request_id : '';
      if (cancelId && run.pendingApprovals.has(cancelId)) {
        run.pendingApprovals.delete(cancelId);
        run.emit({ t: 'approval_done', requestId: cancelId, behavior: 'canceled' });
      } else if (cancelId && run.pendingAsk?.requestId === cancelId) {
        run.pendingAsk = null;
        run.emit({ t: 'ask_done', requestId: cancelId, answers: null, canceled: true });
      }
    } else if (e.type === 'result') {
      if (e.session_id) run.setSession(e.session_id);
      const rawDenials = Array.isArray(e.permission_denials) ? e.permission_denials : [];
      const pendingList = [...run.pendingApprovals.values()];
      const usedPending = new Set();
      const details = [];
      for (const d of rawDenials) {
        const tool = d.tool_name || d.name || 'tool';
        let summary = toolSummaryFromInput(tool, d.tool_input ?? d.input);
        let reason = cleanOneLine(d.reason || d.message || '', 200);
        const dId = d.tool_use_id || '';
        // Skip denials the user already interactively resolved via a live approval card.
        if (consumeHandledDenial(dId, tool, summary)) continue;
        let idx = -1;
        if (dId) {
          idx = pendingList.findIndex((c, i) => !usedPending.has(i) && c.toolUseId === dId);
        } else {
          idx = pendingList.findIndex((c, i) => !usedPending.has(i) && !c.toolUseId && c.tool === tool && (!summary || !c.summary || c.summary === summary));
          if (idx < 0) idx = pendingList.findIndex((c, i) => !usedPending.has(i) && c.tool === tool && (!summary || !c.summary || c.summary === summary));
        }
        if (idx >= 0) {
          usedPending.add(idx);
          if (!summary) summary = pendingList[idx].summary;
          if (!reason) reason = pendingList[idx].reason || pendingList[idx].blockedPath;
        }
        details.push({ tool, summary, reason });
      }
      run.result = {
        ok: !e.is_error, result: e.result, cost: e.total_cost_usd, usage: e.usage, error: e.is_error ? (e.result || e.subtype) : null,
        denied: details.map((d) => d.tool),
        deniedDetails: details,
      };
      run.closeInput?.();
    }
  };
}

function codexParser(run) {
  const blocked = []; // commands the sandbox stopped (Codex reports them as plain failures)
  const blockedDetails = [];
  const sandboxOff = codexSandboxDisabled(run.perm, run.cwd);
  const networkBlocked = codexNetworkBlocked(run.perm, run.cwd);
  return (e) => {
    const it = e.item || {};
    if (e.type === 'thread.started' && e.thread_id) run.setSession(e.thread_id);
    else if (e.type === 'item.started') {
      if (it.type === 'command_execution') run.emit({ t: 'tool', name: 'shell', summary: clip(it.command, 160) });
      else if (it.type === 'mcp_tool_call') run.emit({ t: 'tool', name: `${it.server || 'mcp'}.${it.tool || ''}`, summary: '' });
      else if (it.type === 'web_search') run.emit({ t: 'tool', name: 'web_search', summary: it.query || '' });
      else if (it.type === 'reasoning') run.emit({ t: 'thinking' });
    } else if (e.type === 'item.completed') {
      if (it.type === 'agent_message' && it.text) { run.emit({ t: 'text', text: it.text }); run.emit({ t: 'text_end' }); run.lastText = it.text; }
      else if (it.type === 'reasoning') run.emit({ t: 'thinking' });
      else if (it.type === 'command_execution') {
        run.emit({ t: 'tool_done', error: it.exit_code ? it.exit_code !== 0 : false });
        const b = !sandboxOff && codexSandboxBlockDetail(it, { networkBlocked });
        if (b) {
          blocked.push(b.label);
          blockedDetails.push({ tool: b.tool, summary: b.summary, reason: b.reason });
        }
      }
      else if (it.type === 'file_change') {
        const files = (it.changes || []).map((c) => `${c.kind || ''} ${c.path || ''}`.trim()).join(', ');
        run.emit({ t: 'tool', name: 'edit', summary: clip(files, 160) });
        run.emit({ t: 'tool_done', error: it.status === 'failed' });
      } else if (it.type === 'mcp_tool_call' || it.type === 'web_search') run.emit({ t: 'tool_done', error: it.status === 'failed' });
      else if (it.type === 'todo_list') run.emit({ t: 'tool', name: 'todo', summary: (it.items || []).map((x) => (x.completed ? '☑' : '☐') + ' ' + x.text).join(' · ') });
    } else if (e.type === 'turn.completed') {
      run.result = { ok: true, result: run.lastText, usage: e.usage, denied: blocked, deniedDetails: blockedDetails };
    } else if (e.type === 'turn.failed') {
      run.result = { ok: false, error: e.error?.message || 'turn failed', denied: blocked, deniedDetails: blockedDetails };
    } else if (e.type === 'error') {
      run.result = { ok: false, error: e.message || 'error', denied: blocked, deniedDetails: blockedDetails };
    }
  };
}

function agyParser(run) {
  const seen = new Set();
  const artifacts = new Set(); // plan/artifact files written this turn: shown inline once the turn ends
  return (e) => {
    if (e.event === 'init' && e.conversation_id) {
      run.setSession(e.conversation_id);
      if (e.init?.model) run.model = run.model || e.init.model;
    } else if (e.event === 'step_update') {
      const s = e.step_update || {};
      if (s.step_type === 'agent_response') {
        if (s.text_delta) run.emit({ t: 'text', text: s.text_delta });
        if (s.thinking_delta) run.emit({ t: 'thinking' });
        if (s.state === 'DONE') run.emit({ t: 'text_end' });
      } else if (s.step_type && s.step_type !== 'user_input' && !/system_message|ephemeral|checkpoint/.test(s.tool_name || s.step_type)) {
        const k = s.step_index;
        if (!seen.has(k)) {
          seen.add(k);
          const name = s.tool_name || s.tool_info?.name || s.step_type;
          run.emit({ t: 'tool', name, summary: summarizeTool(name, s.tool_info?.parameters || {}) });
        }
        if (s.state === 'DONE' || s.state === 'ERROR' || s.state === 'CANCELED') run.emit({ t: 'tool_done', error: s.state !== 'DONE' });
        if (s.state === 'DONE') for (const a of agyArtifactsInArgs(s.tool_info?.parameters)) artifacts.add(a);
      }
    } else if (e.event === 'result') {
      const r = e.result || {};
      if (r.conversation_id) run.setSession(r.conversation_id);
      for (const a of artifacts) { const text = agyArtifactBlock(a); if (text) { run.emit({ t: 'text', text }); run.emit({ t: 'text_end' }); } }
      artifacts.clear();
      const rawDenied = Array.isArray(r.denied_actions) ? r.denied_actions : [];
      const deniedDetails = rawDenied.map((d) => {
        const tool = d.display_name || d.action || 'tool';
        const summary = toolSummaryFromInput(d.action || d.display_name, d.parameters ?? d.args ?? d.input)
          || (typeof d.command === 'string' ? d.command : '')
          || (typeof d.target === 'string' ? d.target : '');
        const reason = cleanOneLine(d.reason || d.message || '', 200);
        return { tool, summary, reason };
      });
      run.result = {
        ok: r.status === 'SUCCESS', result: r.response, usage: r.usage, error: r.status === 'SUCCESS' ? null : (r.error || r.status),
        denied: deniedDetails.map((d) => d.tool),
        deniedDetails,
      };
    }
  };
}

function opencodeParser(run) {
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0 };
  const denied = [];
  const deniedDetails = [];
  return (e) => {
    if (e.sessionID) run.setSession(e.sessionID);
    const p = e.part || {};
    if (e.type === 'text' && p.text) { run.emit({ t: 'text', text: p.text }); run.emit({ t: 'text_end' }); run.lastText = p.text; }
    else if (e.type === 'reasoning') run.emit({ t: 'thinking' });
    else if (e.type === 'tool_use' || e.type === 'tool') {
      const st = p.state || {};
      const toolName = p.tool || 'tool';
      const toolSummary = toolSummaryFromInput(toolName, st.input) || st.title || '';
      run.emit({ t: 'tool', name: toolName, summary: toolSummary });
      if (st.status === 'completed' || st.status === 'error') {
        run.emit({ t: 'tool_done', error: st.status === 'error' });
        if (st.status === 'error') {
          const errText = String(st.error || st.output || '');
          if (isOpenCodePermissionError(errText)) {
            denied.push(toolName);
            deniedDetails.push({ tool: toolName, summary: toolSummary, reason: cleanOneLine(errText, 200) });
          }
        }
      }
    } else if (e.type === 'step_finish' && p.tokens) {
      usage.input_tokens += p.tokens.input || 0;
      usage.output_tokens += (p.tokens.output || 0) + (p.tokens.reasoning || 0);
      usage.cache_read_tokens += p.tokens.cache?.read || 0;
      run.result = { ok: true, result: run.lastText, usage, cost: p.cost, denied, deniedDetails };
    } else if (e.type === 'error') {
      const err = e.error || {};
      const msg = err.data?.message || err.message || err.name || 'error';
      run.result = { ok: false, error: msg, denied, deniedDetails };
    }
  };
}

function piParser(run) {
  const usage = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  let cost = 0;
  let hasCost = false;
  let curText = '';
  let streamedInMsg = false;
  let lastError = null;
  const piModel = (m) => {
    if (!m?.model) return null;
    return m.provider && !String(m.model).includes('/') ? `${m.provider}/${m.model}` : m.model;
  };
  const blocksText = (content) => (Array.isArray(content)
    ? content.filter((b) => b?.type === 'text' && b.text).map((b) => b.text).join('')
    : typeof content === 'string' ? content : '');
  return (e) => {
    if (e.type === 'session' && e.id) {
      run.setSession(e.id);
      return;
    }
    if (e.type === 'message_start' && e.message?.role === 'assistant') {
      curText = '';
      streamedInMsg = false;
      const m = piModel(e.message);
      if (m && !run.model) run.model = m;
      return;
    }
    if (e.type === 'message_update') {
      const ae = e.assistantMessageEvent || {};
      if (ae.type === 'text_delta' && ae.delta) {
        streamedInMsg = true;
        curText += ae.delta;
        run.lastText = curText;
        run.emit({ t: 'text', text: ae.delta });
      } else if (ae.type === 'text_end') {
        run.emit({ t: 'text_end' });
      } else if (ae.type === 'thinking_start' || ae.type === 'thinking_delta') {
        run.emit({ t: 'thinking' });
      } else if (ae.type === 'error') {
        lastError = ae.error?.errorMessage || ae.reason || 'error';
      }
      return;
    }
    if (e.type === 'tool_execution_start') {
      const name = e.toolName || 'tool';
      run.emit({ t: 'tool', ...(e.toolCallId ? { id: e.toolCallId } : {}), name, summary: toolSummaryFromInput(name, e.args) });
      return;
    }
    if (e.type === 'tool_execution_end') {
      run.emit({ t: 'tool_done', ...(e.toolCallId ? { id: e.toolCallId } : {}), error: Boolean(e.isError) });
      return;
    }
    if (e.type === 'message_end' && e.message?.role === 'assistant') {
      const m = e.message;
      const model = piModel(m);
      if (model && !run.model) run.model = model;
      if (m.usage) {
        usage.input_tokens += m.usage.input || 0;
        usage.output_tokens += m.usage.output || 0;
        usage.cache_read_tokens += m.usage.cacheRead || 0;
        usage.cache_write_tokens += m.usage.cacheWrite || 0;
        if (typeof m.usage.cost?.total === 'number') { cost += m.usage.cost.total; hasCost = true; }
      }
      const text = blocksText(m.content);
      if (text) {
        if (!streamedInMsg) { run.emit({ t: 'text', text }); run.emit({ t: 'text_end' }); }
        run.lastText = text;
      }
      curText = '';
      streamedInMsg = false;
      if (m.stopReason === 'error' || m.stopReason === 'aborted') {
        lastError = m.errorMessage || (m.stopReason === 'aborted' ? 'aborted' : 'error');
        run.result = { ok: false, error: lastError, result: run.lastText, usage, cost: hasCost ? cost : null };
      } else if (m.stopReason === 'length') {
        lastError = tr('출력 토큰 한도에 도달해 응답이 중간에 잘렸어요. 이어서 작성해 달라고 요청해 보세요');
        run.result = { ok: false, error: lastError, result: run.lastText, usage, cost: hasCost ? cost : null };
      } else {
        lastError = null;
        if (run.result?.ok === false) run.result = null; // cleared after a successful retry
      }
      return;
    }
    if (e.type === 'auto_retry_end') {
      if (e.success) { lastError = null; if (run.result?.ok === false) run.result = null; }
      else {
        lastError = e.finalError || lastError || 'retry failed';
        run.result = { ok: false, error: lastError, usage, cost: hasCost ? cost : null };
      }
      return;
    }
    if (e.type === 'agent_end') {
      if (e.willRetry) return;
      const msgs = Array.isArray(e.messages) ? e.messages : [];
      const lastAsst = [...msgs].reverse().find((m) => m?.role === 'assistant');
      if (lastAsst && (lastAsst.stopReason === 'error' || lastAsst.stopReason === 'aborted')) {
        lastError = lastAsst.errorMessage || lastError || lastAsst.stopReason;
        run.result = { ok: false, error: lastError, result: run.lastText, usage, cost: hasCost ? cost : null };
      } else if (lastAsst && lastAsst.stopReason === 'length') {
        lastError = lastError || tr('출력 토큰 한도에 도달해 응답이 중간에 잘렸어요. 이어서 작성해 달라고 요청해 보세요');
        run.result = { ok: false, error: lastError, result: run.lastText, usage, cost: hasCost ? cost : null };
      } else if (lastError) {
        run.result = { ok: false, error: lastError, result: run.lastText, usage, cost: hasCost ? cost : null };
      } else {
        const finalText = run.lastText || (lastAsst ? blocksText(lastAsst.content) : '');
        run.result = { ok: true, result: finalText, usage, cost: hasCost ? cost : null };
      }
      return;
    }
    if (e.type === 'agent_settled') {
      if (e.aborted) run.result = { ok: false, error: lastError || 'aborted', usage, cost: hasCost ? cost : null };
      else if (lastError) run.result = { ok: false, error: lastError, usage, cost: hasCost ? cost : null };
      else if (!run.result) run.result = { ok: true, result: run.lastText, usage, cost: hasCost ? cost : null };
      return;
    }
    if (e.type === 'error') {
      lastError = e.error?.message || e.message || 'error';
      run.result = { ok: false, error: lastError, usage, cost: hasCost ? cost : null };
    }
  };
}

const BUILDERS = { claude: claudeCmd, codex: codexCmd, agy: agyCmd, opencode: opencodeCmd, pi: piCmd };
const PARSERS = { claude: claudeParser, codex: codexParser, agy: agyParser, opencode: opencodeParser, pi: piParser };

// ---------- run lifecycle ----------
export function startRun({ tool, sessionId, cwd, prompt, wirePrompt = null, model, effort, perm, title, images, initialEvents = null, extraEnv = null, user = null }) {
  if (!TOOL_IDS.includes(tool)) throw new Error('unknown tool');
  if (!prompt || !prompt.trim()) throw new Error('empty prompt');
  if (!binFor(tool)) throw new Error(tr('{name}가 설치되어 있지 않아요. 설정 → 시작하기에서 설치할 수 있어요', { name: tool }));
  const validPerm = normalizePerm(tool, perm);
  if (cwd) {
    assertWorkspaceUsable(cwd);
    if (tool === 'pi') rememberPiSessionDir(cwd);
  }
  if (sessionId) {
    const existing = activeRunFor(`${tool}:${sessionId}`);
    if (existing) throw Object.assign(new Error(tr('이 세션은 이미 응답 중이에요')), { code: 'BUSY', runId: existing.id });
  }
  const runId = crypto.randomUUID();
  // In "native" mode, don't inject Baton's MCP auto-approval overrides — respect the user's own CLI policy completely.
  let askToken = validPerm !== 'native' && askEndpointUrl && MCP_ASK_TOOLS.has(tool) ? crypto.randomBytes(24).toString('hex') : null;
  let askTokenFile = null;
  let askMcp = askToken ? { script: MCP_ASK_SCRIPT, url: askEndpointUrl, token: askToken } : null;
  if (askMcp && tool === 'opencode') {
    const tokenFile = path.join(os.tmpdir(), `baton-ask-${runId}.json`);
    const configContent = opencodeAskConfig({ script: MCP_ASK_SCRIPT, tokenFile });
    if (configContent) {
      fs.writeFileSync(tokenFile, JSON.stringify({ url: askEndpointUrl, token: askToken }), { mode: 0o600 });
      askTokenFile = tokenFile;
      askMcp = { ...askMcp, tokenFile, configContent };
    } else {
      askToken = null;
      askMcp = null;
    }
  }
  const opts = { sessionId, model, effort, perm: validPerm, prompt: wirePrompt || prompt, images, cwd, askMcp };
  let cmd;
  try {
    cmd = BUILDERS[tool](opts);
  } catch (e) {
    if (askTokenFile) fs.unlink(askTokenFile, () => {});
    throw e;
  }
  const eventLog = createRunEvents();

  const run = {
    id: runId, tool, sessionId: sessionId || null, cwd, prompt, model: model || null, reqModel: model || null, effort: effort || null, images: images?.length || 0, perm: validPerm,
    title: title || null, status: 'running', startedAt: Date.now(), endedAt: null, events: eventLog.events, eventLog, result: null, error: null,
    stderr: '', listeners: new Set(), child: null, lastText: '', askToken, askTokenFile, askMcp: Boolean(askMcp), structuredAsk: false, deferredAsk: null, pendingApprovals: new Map(), user: user || null,
  };
  if (askToken) runByAskToken.set(askToken, run);
  run.emit = (ev) => {
    eventLog.append(ev);
    for (const l of run.listeners) { try { l(ev); } catch { /* ignore */ } }
  };
  if (Array.isArray(initialEvents)) {
    for (const ev of initialEvents) if (ev) run.emit(ev);
  }
  run.setSession = (id) => {
    if (!id || run.sessionId === id) return;
    const isNew = !run.sessionId;
    run.sessionId = id;
    activeByKey.set(`${tool}:${id}`, run.id);
    if (isNew) rememberBatonSession(tool, id);
    run.emit({ t: 'session', id });
  };

  const parse = PARSERS[tool](run);
  let spawnBin = binFor(tool) || cmd.bin;
  let spawnArgs = cmd.args;
  let spawnEnv = childEnv({ BATON_RUN: run.id, ...(cmd.env || {}), ...(extraEnv || {}) });
  try {
    const hooked = runBeforeRunHooks({ tool, sessionId: run.sessionId, cwd, prompt, model: run.model, effort: run.effort, perm: validPerm, user: run.user, bin: spawnBin, args: spawnArgs, env: spawnEnv });
    spawnBin = hooked.bin;
    spawnArgs = hooked.args;
    spawnEnv = hooked.env;
  } catch (e) {
    if (askToken) runByAskToken.delete(askToken);
    if (askTokenFile) fs.unlink(askTokenFile, () => {});
    throw e;
  }
  const child = spawnCli(spawnBin, spawnArgs, {
    cwd,
    detached: !IS_WIN, // its shell/tool descendants share a process group for Stop
    env: spawnEnv,
    stdio: [cmd.stdin != null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  });
  run.child = child;
  if (child.pid) childPids.add(child.pid);
  if (cmd.stdin != null) {
    child.stdin.on('error', () => {});
    if (cmd.keepOpen) {
      child.stdin.write(cmd.stdin);
      run.closeInput = () => { try { child.stdin.end(); } catch { /* closed */ } };
    } else child.stdin.end(cmd.stdin);
  }
  // reply to a control_request (Claude Code control protocol)
  run.control = (response, requestId, error) => {
    if (!child.stdin.writable) return false;
    const msg = error ? { type: 'control_response', response: { subtype: 'error', request_id: requestId, error } }
      : { type: 'control_response', response: { subtype: 'success', request_id: requestId, response } };
    child.stdin.write(JSON.stringify(msg) + '\n');
    return true;
  };

  let buf = '';
  const parseLine = (line) => {
    line = line.trim();
    if (!line || line[0] !== '{') return;
    let ev;
    try { ev = JSON.parse(line); } catch { return; }
    if (rawTap.fn) try { rawTap.fn(tool, ev); } catch { /* observer only */ }
    try { parse(ev); } catch { /* malformed event */ }
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      parseLine(line);
    }
  });
  child.stderr.setEncoding('utf8');
  let stderrHead = '';
  child.stderr.on('data', (c) => { if (stderrHead.length < 400) stderrHead += c; run.stderr = (run.stderr + c).slice(-8000); });

  const finish = (code, signal, spawnErr) => {
    if (run.status !== 'running') return;
    if (buf.trim()) { parseLine(buf); buf = ''; }
    if (child.pid) childPids.delete(child.pid);
    if (run.pendingAsk) run.pendingAsk = null;
    run.pendingApprovals.clear();
    run.endedAt = Date.now();
    const res = run.result || {};
    let ok = res.ok === true && code === 0;
    let error = res.error || null;
    if (spawnErr) { ok = false; error = tr('{bin} 실행 실패: {msg}', { bin: cmd.bin, msg: spawnErr.message }); }
    else if (run.stopped) { ok = false; error = tr('사용자가 중지했어요'); }
    else if (!ok && tool === 'opencode' && OPENCODE_V1_USAGE.test(stderrHead)) error = opencodeV1Error();
    else if (!ok && !error) error = clip(run.stderr.trim().split('\n').slice(-6).join('\n'), 1200) || (code === 0 && res.ok == null ? 'CLI exited without a completion event' : tr('종료 코드 {code}', { code: code ?? signal }));
    run.status = ok ? 'done' : 'error';
    run.error = error;
    // ran into the CLI's usage/rate limit? the UI offers to hand the session to another CLI
    run.limited = !ok && isLimitError(`${error || ''} ${run.stderr.slice(-2000)}`);
    if (!spawnErr && run.sessionId && run.result !== null) {
      try { patchSessionMeta(`${tool}:${run.sessionId}`, { last_perm: validPerm }); } catch { /* ignore */ }
    }
    const denied = [...new Set(res.denied || [])];
    const deniedDetails = normalizeDeniedDetails(res.deniedDetails || []);
    run.denied = denied;
    run.deniedDetails = deniedDetails;
    run.emit({ t: 'done', ok, error, denied, deniedDetails, perm: validPerm, limited: run.limited, hasMcpAsk: Boolean(run.deferredAsk), result: res.result ? clip(res.result, 4000) : null, cost: res.cost ?? null, usage: res.usage ?? null, durationMs: run.endedAt - run.startedAt });
    if (run.askToken) runByAskToken.delete(run.askToken);
    if (run.askTokenFile) fs.unlink(run.askTokenFile, () => {});
    if (run.sessionId) {
      activeByKey.delete(`${tool}:${run.sessionId}`);
      rememberRunSpan(`${tool}:${run.sessionId}`, run.startedAt, run.endedAt);
    }
    bus.emit('run_end', run);
    emitExtensionEvent('run_end', { run: publicRun(run), user: run.user, result: run.result, cwd: run.cwd });
    setTimeout(() => { run.listeners.clear(); runs.delete(run.id); eventLog.dispose(); }, 45 * 60 * 1000).unref();
  };
  child.on('error', (err) => finish(null, null, err));
  child.on('close', (code, signal) => finish(code, signal));

  runs.set(run.id, run);
  if (run.sessionId) activeByKey.set(`${tool}:${run.sessionId}`, run.id);
  emitExtensionEvent('run_start', { run: publicRun(run), user: run.user, cwd: run.cwd });
  return run;
}

/** The user's answer to an AskUserQuestion: answers = { [question]: "label" | "a, b" | "free text" }; null = skip. */
export function answerRun(id, requestId, answers) {
  const run = runs.get(id);
  const ask = run?.pendingAsk;
  if (!run || run.status !== 'running' || !ask || ask.requestId !== requestId) return false;
  run.pendingAsk = null;
  const ok = answers && Object.keys(answers).length
    ? run.control({ behavior: 'allow', updatedInput: { ...ask.input, answers } }, requestId)
    : run.control({ behavior: 'deny', message: 'The user skipped this question. Continue with your best judgment and say what you assumed.' }, requestId);
  run.emit({ t: 'ask_done', requestId, answers: answers || null });
  return ok;
}

/** Return the full unclipped tool input for a pending approval and mark it viewed. */
export function getPendingApprovalInput(id, requestId) {
  const run = runs.get(id);
  const pending = run?.pendingApprovals?.get(requestId);
  if (!run || run.status !== 'running' || !pending) return null;
  pending.fullInputViewed = true;
  return { requestId: pending.requestId, tool: pending.tool, input: pending.input };
}

/**
 * The user's response to a live Claude Code `can_use_tool` permission request (detailed result).
 * decision = { behavior: 'allow' | 'deny', scope?: 'once' | 'session' | 'always', destination?: string, reason?: string }.
 */
export function respondApprovalResult(id, requestId, decision = {}) {
  const run = runs.get(id);
  const pending = run?.pendingApprovals?.get(requestId);
  if (!run || run.status !== 'running' || !pending || !run.child?.stdin?.writable) {
    return { ok: false, status: 409, code: 'NOT_PENDING', error: tr('이미 처리했거나 끝난 승인 요청이에요') };
  }
  const behavior = decision?.behavior === 'allow' ? 'allow' : decision?.behavior === 'deny' ? 'deny' : null;
  if (!behavior) {
    return { ok: false, status: 400, code: 'INVALID_BEHAVIOR', error: tr('허용 또는 거절을 선택해주세요') };
  }

  let resolvedScope = null;
  let resolvedDestination = null;
  let updatedPermissions = null;
  let resolvedReason = '';
  if (behavior === 'allow') {
    if (pending.inputTruncated && !pending.fullInputViewed) {
      return { ok: false, status: 409, code: 'FULL_INPUT_REQUIRED', error: tr('전체 입력 내용을 먼저 확인한 뒤 허용해 주세요') };
    }
    const scope = decision.scope == null ? 'once' : decision.scope;
    if (!['once', 'session', 'always'].includes(scope)) {
      return { ok: false, status: 400, code: 'INVALID_SCOPE', error: tr('선택한 허용 범위를 적용할 수 없어요') };
    }
    if (scope === 'always') {
      if (pending.suppressAlwaysAllow) {
        return { ok: false, status: 400, code: 'ALWAYS_ALLOW_SUPPRESSED', error: tr('이 요청은 항상 허용할 수 없어요') };
      }
      const reqDest = typeof decision.destination === 'string' && decision.destination ? decision.destination : null;
      updatedPermissions = buildUpdatedPermissions(pending.rawSuggestions, 'always', {
        destination: reqDest,
        suppressAlwaysAllow: pending.suppressAlwaysAllow,
      });
      if (!updatedPermissions) {
        return { ok: false, status: 400, code: 'INVALID_SCOPE', error: tr('선택한 허용 범위를 적용할 수 없어요') };
      }
      resolvedDestination = updatedPermissions[0]?.destination || reqDest || null;
    } else if (scope === 'session') {
      updatedPermissions = buildUpdatedPermissions(pending.rawSuggestions, 'session');
      if (!updatedPermissions) {
        return { ok: false, status: 400, code: 'INVALID_SCOPE', error: tr('선택한 허용 범위를 적용할 수 없어요') };
      }
    }
    resolvedScope = scope;
  }

  run.pendingApprovals.delete(requestId);

  let ok = false;
  if (behavior === 'allow') {
    const payload = {
      behavior: 'allow',
      updatedInput: pending.input,
      ...(updatedPermissions ? { updatedPermissions } : {}),
    };
    ok = run.control(payload, requestId);
    run._markApprovalHandled?.(pending, 'allow');
  } else {
    resolvedReason = cleanOneLine(decision.reason || '', 400);
    const message = resolvedReason
      ? `The user denied this tool request with reason: ${resolvedReason}`
      : 'The user denied this tool request. Do not retry the same action without asking; explain or choose an alternative.';
    ok = run.control({ behavior: 'deny', message }, requestId);
    run._markApprovalHandled?.(pending, 'deny');
  }
  run.emit({
    t: 'approval_done',
    requestId,
    behavior,
    ...(resolvedScope ? { scope: resolvedScope } : {}),
    ...(resolvedDestination ? { destination: resolvedDestination } : {}),
    ...(resolvedReason ? { reason: resolvedReason } : {}),
  });
  return ok
    ? { ok: true }
    : { ok: false, status: 409, code: 'WRITE_FAILED', error: tr('이미 처리했거나 끝난 승인 요청이에요') };
}

/** Boolean wrapper around respondApprovalResult. */
export function respondApproval(id, requestId, decision = {}) {
  return respondApprovalResult(id, requestId, decision).ok;
}

/** Mark a running session as having successfully loaded Baton's MCP `ask_user` tool (called on `tools/list`). */
export function markMcpAskReady(token) {
  if (!token || typeof token !== 'string') return { ok: false, status: 401, error: 'missing token' };
  const run = runByAskToken.get(token);
  if (!run || run.status !== 'running') return { ok: false, status: 401, error: 'unknown or finished run' };
  run.structuredAsk = true;
  return { ok: true };
}

/** Receive structured questions from Baton's non-blocking stdio MCP `ask_user` server. */
export function submitMcpAsk(token, rawQuestions) {
  if (!token || typeof token !== 'string') return { ok: false, status: 401, error: 'missing token' };
  const run = runByAskToken.get(token);
  if (!run || run.status !== 'running') return { ok: false, status: 401, error: 'unknown or finished run' };
  run.structuredAsk = true;
  if (run.deferredAsk) return { ok: false, status: 409, error: 'questions were already sent in this turn; end your turn and wait for the user reply' };
  const questions = normalizeAskQuestions(rawQuestions);
  if (!questions) return { ok: false, status: 400, error: 'invalid questions' };
  const requestId = crypto.randomUUID();
  run.deferredAsk = { requestId, questions, at: Date.now() };
  run.emit({ t: 'ask', mode: 'turn', requestId, questions });
  bus.emit('run_ask', run);
  return { ok: true, requestId, runId: run.id };
}

export function stopRun(id) {
  const run = runs.get(id);
  if (!run || run.status !== 'running' || !run.child) return false;
  run.stopped = true;
  if (IS_WIN && run.child.pid) { // kill the whole tree (cmd.exe shim -> node -> tools)
    spawn('taskkill', ['/pid', String(run.child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    return true;
  }
  const killGroup = (signal) => { try { process.kill(-run.child.pid, signal); } catch { /* already exited */ } };
  killGroup('SIGINT');
  setTimeout(() => killGroup('SIGTERM'), 4000).unref();
  setTimeout(() => killGroup('SIGKILL'), 10000).unref();
  return true;
}

// Runs live in their own process group (detached), so they no longer receive the terminal's
// Ctrl+C or launchd's group kill along with Baton. End them whenever Baton exits; process.kill
// is synchronous, so this works inside an 'exit' handler. Windows children are not detached.
process.once('exit', () => {
  for (const run of runs.values()) {
    if (run.askTokenFile) { try { fs.unlinkSync(run.askTokenFile); } catch { /* already unlinked */ } }
    if (!IS_WIN && run.status === 'running' && run.child?.pid) { try { process.kill(-run.child.pid, 'SIGTERM'); } catch { /* already exited */ } }
  }
});

/**
 * The session a one-shot call left behind in the CLI's own storage, read from its JSON output
 * (OpenCode: `sessionID` on every event; Antigravity: `conversation_id`). Claude and Codex
 * don't save one-shot sessions. Returns null when none is found.
 */
export function oneShotSessionId(tool, out) {
  if (!['opencode', 'agy'].includes(tool)) return null;
  for (const line of String(out).split('\n')) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    const id = e?.sessionID || e?.conversation_id || e?.part?.sessionID;
    if (typeof id === 'string' && id) return id;
  }
  return null;
}

/**
 * One-shot, non-persisted completion (project briefs, skill drafts, connection checks). Resolves to the final text.
 * Always runs in Baton's own one-shot folder, outside every project: OpenCode / Antigravity keep these
 * calls as real sessions (no "don't save" flag), so the session is also hidden, and the indexer drops anything
 * recorded in that folder as a safety net.
 */
export function oneShot({ tool, model, effort, prompt, timeoutMs = 180000, signal = null, failLabel = '' }) {
  const cwd = ONESHOT_DIR;
  try { fs.mkdirSync(cwd, { recursive: true }); } catch { /* spawn reports it */ }
  return new Promise((resolve, reject) => {
    let bin, args, stdin = true;
    if (tool === 'opencode') {
      bin = 'opencode';
      args = [...OPENCODE_RUN, '--archived', '--agent', 'plan']; // archived: kept out of OpenCode's own session lists
      if (model) args.push('--model', opencodeModelArg(model, effort));
    } else if (tool === 'codex') {
      bin = 'codex';
      args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '-c', 'sandbox_mode="read-only"'];
      model ||= codexDefaultFallback();
      if (model) args.push('-m', model);
      if (effort) args.push('-c', `model_reasoning_effort="${effort}"`);
      args.push('-');
    } else if (tool === 'agy') {
      bin = 'agy';
      args = ['-p', prompt, '--output-format', 'json', '--mode', 'plan'];
      if (model) args.push('--model', model);
      if (effort) args.push('--effort', effort);
      stdin = false;
    } else if (tool === 'pi') {
      bin = 'pi';
      args = ['--mode', 'json', '--no-session', '--no-tools', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-approve'];
      if (model) args.push('--model', model);
      if (effort) args.push('--thinking', effort);
    } else {
      bin = 'claude';
      args = ['-p', '--output-format', 'json', '--no-session-persistence', '--permission-mode', 'plan', '--tools', ''];
      if (model) args.push('--model', model);
      if (effort) args.push('--effort', effort);
    }
    const child = spawnCli(binFor(tool) || bin, args, { cwd, env: childEnv(), stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    if (child.pid) childPids.add(child.pid);
    let out = '', err = '', errHead = '';
    const timer = setTimeout(() => child.kill('SIGTERM'), timeoutMs);
    signal?.addEventListener('abort', () => child.kill('SIGTERM'), { once: true });
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { if (errHead.length < 400) errHead += c; err = (err + c).slice(-4000); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (child.pid) childPids.delete(child.pid);
      const sid = oneShotSessionId(tool, out); // before the failure checks: a failed call can still leave a session
      if (sid) { try { patchSessionMeta(`${tool}:${sid}`, { hidden: true }); } catch { /* the folder rule still hides it */ } }
      if (signal?.aborted) return reject(new Error(tr('취소했어요')));
      if (code !== 0 && tool === 'opencode' && OPENCODE_V1_USAGE.test(errHead)) return reject(new Error(opencodeV1Error()));
      if (code !== 0) return reject(new Error(`${failLabel || tr('요약 생성 실패')} (code ${code}): ${clip(err || out, 400)}`));
      try {
        if (tool === 'opencode') {
          const texts = [];
          let failed = false;
          for (const line of out.split('\n')) {
            try { const e = JSON.parse(line); if (e.type === 'error') failed = true; if (e.type === 'text' && e.part?.text) texts.push(e.part.text); } catch { /* skip */ }
          }
          if (texts.length && !failed) return resolve(texts.join('\n'));
        } else if (tool === 'codex') {
          let text = '';
          let completed = false, failed = false;
          for (const line of out.split('\n')) {
            try { const e = JSON.parse(line); if (e.type === 'turn.completed') completed = true; if (e.type === 'turn.failed' || e.type === 'error') failed = true; if (e.type === 'item.completed' && e.item?.type === 'agent_message') text = e.item.text; } catch { /* skip */ }
          }
          if (text && completed && !failed) return resolve(text);
        } else if (tool === 'pi') {
          let text = '';
          let settled = false, failed = false, truncated = false;
          for (const line of out.split('\n')) {
            try {
              const e = JSON.parse(line);
              if (e.type === 'message_end' && e.message?.role === 'assistant') {
                if (e.message.stopReason === 'error' || e.message.stopReason === 'aborted') { failed = true; truncated = false; }
                else if (e.message.stopReason === 'length') { failed = true; truncated = true; }
                else {
                  failed = false; truncated = false;
                  const t = Array.isArray(e.message.content) ? e.message.content.filter((b) => b?.type === 'text' && b.text).map((b) => b.text).join('') : '';
                  if (t) text = t;
                }
              }
              if (e.type === 'agent_end' && !e.willRetry) {
                settled = true;
                const lastAsst = Array.isArray(e.messages) ? [...e.messages].reverse().find((m) => m?.role === 'assistant') : null;
                if (lastAsst?.stopReason === 'length') { failed = true; truncated = true; }
                else if (lastAsst?.stopReason === 'error' || lastAsst?.stopReason === 'aborted') failed = true;
              }
              if (e.type === 'agent_settled') { settled = true; if (e.aborted) failed = true; }
              if (e.type === 'error' || (e.type === 'auto_retry_end' && e.success === false)) failed = true;
            } catch { /* skip */ }
          }
          if (truncated) return reject(new Error(`${failLabel || tr('요약 생성 실패')}: ${tr('출력 토큰 한도에 도달해 응답이 중간에 잘렸어요')}`));
          if (text && settled && !failed) return resolve(text);
        } else {
          const j = JSON.parse(out.trim().split('\n').filter(Boolean).pop());
          const text = j.result?.response ?? j.result ?? j.response;
          if (!j.is_error && !j.error && (!j.result?.status || j.result.status === 'SUCCESS') && typeof text === 'string' && text) return resolve(text);
        }
      } catch { /* fallthrough */ }
      if (signal?.aborted) return reject(new Error(tr('취소했어요')));
      reject(new Error(`${failLabel || tr('요약 생성 실패')} (code ${code}): ${clip(err || out, 400)}`));
    });
    if (stdin) { child.stdin.on('error', () => {}); child.stdin.end(prompt); }
  });
}
