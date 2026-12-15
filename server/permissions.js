// What Baton's permission modes mean, and how each CLI is told.
//
// Each CLI has its own permission engine, so Baton exposes a per-CLI declarative catalog:
//   - Simple UI ("vibe coder"): 3 core modes per CLI — plan (read-only), auto (everyday work), full (unrestricted).
//   - Developer UI: exposes each CLI's verified headless modes (e.g. Codex offline sandbox, "native" CLI config)
//     along with the actual boundary type (OS sandbox / AI classifier / allow list / rules / CLI config) and flags.
//
// Core safety invariants:
//   - Unknown permission IDs are rejected explicitly instead of silently falling back to "auto".
//   - Explicit user restrictions in ~/.codex/config.toml (network_access = false, writable_roots) are respected
//     in "auto" rather than overwritten or widened.
//   - Only modes verified to work end-to-end in Baton's current headless runner are exposed.
//
// Measured on Linux (2026-11..12, claude 2.1.334, codex 0.171.0, agy 1.5.22, opencode 2.3.2):
//   claude   --permission-mode auto: classifier approves safe actions; user settings.json deny rules stay active.
//   codex    OS sandbox (workspace-write). When the user hasn't set explicit limits in config.toml, Baton enables
//            network access and adds .git + package caches as writable roots. Explicit user limits are preserved.
//   agy      --mode accept-edits + convenience command allow list merged with user ~/.gemini/antigravity-cli/settings.json.
//            NOTE: This allow list is a convenience preset, NOT a security sandbox (interpreters like node/python/env
//            can run arbitrary commands). UI labels and notes state this honestly.
//   opencode --agent build works inside the project and follows opencode.json rules; --auto approves non-denied prompts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripJsonc } from './opencode-config.js';

export const PERMS = ['plan', 'auto', 'native', 'full'];
export const PERM_UI_MODES = ['simple', 'developer'];

/**
 * Convenience allow list for Antigravity "auto" mode: read, build, test, package and git tools.
 * IMPORTANT: This is NOT a security boundary — tools such as env, xargs, find, node, python, sed and awk
 * can invoke other operations. It exists so common everyday commands run without tripping print-mode aborts.
 */
export const AGY_AUTO_COMMANDS = [
  // version control and hosting
  'git', 'gh',
  // JavaScript / TypeScript
  'node', 'npm', 'npx', 'pnpm', 'yarn', 'bun', 'bunx', 'deno', 'tsc', 'tsx', 'eslint', 'prettier', 'vitest', 'jest',
  // Python
  'python', 'python3', 'pip', 'pip3', 'uv', 'uvx', 'pytest', 'poetry', 'ruff',
  // other toolchains
  'cargo', 'rustc', 'go', 'make', 'cmake', 'java', 'javac', 'gradle', 'mvn', 'dotnet', 'ruby', 'bundle', 'php', 'composer',
  // reading and searching
  'ls', 'cat', 'head', 'tail', 'grep', 'rg', 'find', 'fd', 'wc', 'sort', 'uniq', 'diff', 'cut', 'tr', 'jq', 'file', 'stat', 'du',
  'tree', 'which', 'pwd', 'echo', 'printf', 'date', 'basename', 'dirname', 'realpath', 'env', 'test', 'true', 'false', 'xargs', 'sed', 'awk', 'tee', 'sleep',
  // files in the project
  'mkdir', 'touch', 'cp', 'mv', 'chmod', 'tar', 'unzip', 'zip',
  // network
  'curl', 'wget',
];

const expandHome = (p, home) => String(p).replace(/^~(?=$|[\\/])/, home);
const claudeHomeDir = (home = os.homedir(), env = process.env) => (env.CLAUDE_CONFIG_DIR ? path.resolve(expandHome(env.CLAUDE_CONFIG_DIR, home)) : path.join(home, '.claude'));
const codexHomeDir = (home = os.homedir(), env = process.env) => (env.CODEX_HOME ? path.resolve(expandHome(env.CODEX_HOME, home)) : path.join(home, '.codex'));
const agyHomeDir = (home = os.homedir()) => path.join(home, '.gemini', 'antigravity-cli');
const opencodeConfigDir = (home = os.homedir(), env = process.env) => path.join(env.XDG_CONFIG_HOME ? path.resolve(expandHome(env.XDG_CONFIG_HOME, home)) : path.join(home, '.config'), 'opencode');
const piAgentDir = (home = os.homedir(), env = process.env) => (env.PI_CODING_AGENT_DIR ? path.resolve(expandHome(env.PI_CODING_AGENT_DIR, home)) : path.join(home, '.pi', 'agent'));

/** The git folder(s) of the repository containing `cwd`: `.git` itself, or for a worktree its own and the shared one. */
export function gitDirsFor(cwd) {
  if (!cwd) return [];
  let dir = path.resolve(cwd);
  for (;;) {
    const dotgit = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(dotgit); } catch { /* keep walking up */ }
    if (st?.isDirectory()) return [dotgit];
    if (st?.isFile()) {
      // worktree / submodule: ".git" is a file "gitdir: <path>"; commits also write the shared git folder
      try {
        const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotgit, 'utf8'));
        if (!m) return [];
        const own = path.resolve(dir, m[1].trim());
        const dirs = [own];
        try { dirs.push(path.resolve(own, fs.readFileSync(path.join(own, 'commondir'), 'utf8').trim())); } catch { /* not a worktree */ }
        return [...new Set(dirs)];
      } catch { return []; }
    }
    const up = path.dirname(dir);
    if (up === dir) return [];
    dir = up;
  }
}

/** Package-manager caches Codex may write in "auto" when the user has not set explicit writable_roots. */
export function packageCacheDirs(home = os.homedir(), env = process.env) {
  const dirs = [
    path.join(home, '.cache'), path.join(home, '.npm'), path.join(home, '.bun', 'install', 'cache'),
    path.join(home, '.local', 'share', 'pnpm'), path.join(home, '.cargo', 'registry'), path.join(home, '.cargo', 'git'),
    path.join(home, 'go', 'pkg', 'mod'), path.join(home, 'Library', 'Caches'),
  ];
  if (env.LOCALAPPDATA) dirs.push(path.join(env.LOCALAPPDATA, 'npm-cache'), path.join(env.LOCALAPPDATA, 'pip', 'Cache'));
  if (env.npm_config_cache) dirs.push(path.resolve(env.npm_config_cache));
  return [...new Set(dirs)];
}

export const tomlString = (s) => JSON.stringify(String(s)); // a JSON string is a valid TOML basic string

const FORBIDDEN_TOML_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const nullObj = () => Object.create(null);

/**
 * Minimal, strict-enough TOML parser for Codex config.toml: supports [tables], [[arrays]],
 * quoted & dotted keys, inline tables { ... }, multi-line arrays, strings and comments.
 * Uses null-prototype objects and rejects prototype-pollution keys (__proto__/constructor/prototype).
 * Returns { ok, data } so callers can fail safe when an unknown or malformed construct appears.
 */
function parseToml(raw) {
  const s = String(raw || '');
  const n = s.length;
  let i = 0;
  let ok = true;
  const isBare = (c) => /[A-Za-z0-9_-]/.test(c);
  const hasForbidden = (parts) => !parts || parts.some((p) => FORBIDDEN_TOML_KEYS.has(p));
  const skipWs = (nl = false) => {
    while (i < n) {
      const c = s[i];
      if (c === ' ' || c === '\t' || (nl && (c === '\n' || c === '\r'))) { i++; continue; }
      if (c === '#') { while (i < n && s[i] !== '\n') i++; continue; }
      break;
    }
  };
  const readBasicString = () => {
    if (s.startsWith('"""', i)) {
      i += 3;
      if (s[i] === '\r' && s[i + 1] === '\n') i += 2;
      else if (s[i] === '\n') i++;
      let out = '';
      while (i < n && !s.startsWith('"""', i)) {
        if (s[i] === '\\' && i + 1 < n) {
          const nx = s[++i];
          if (nx === '\n' || nx === '\r') { while (i < n && (s[i] === ' ' || s[i] === '\t' || s[i] === '\r' || s[i] === '\n')) i++; continue; }
          out += ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' })[nx] ?? nx;
          i++;
        } else out += s[i++];
      }
      if (!s.startsWith('"""', i)) { ok = false; return out; }
      i += 3;
      return out;
    }
    i++; // opening "
    let out = '';
    while (i < n && s[i] !== '"' && s[i] !== '\n') {
      if (s[i] === '\\' && i + 1 < n) {
        const nx = s[++i];
        out += ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' })[nx] ?? nx;
        i++;
      } else out += s[i++];
    }
    if (s[i] !== '"') { ok = false; return out; }
    i++;
    return out;
  };
  const readLiteralString = () => {
    if (s.startsWith("'''", i)) {
      i += 3;
      if (s[i] === '\r' && s[i + 1] === '\n') i += 2;
      else if (s[i] === '\n') i++;
      const end = s.indexOf("'''", i);
      if (end < 0) { ok = false; const out = s.slice(i); i = n; return out; }
      const out = s.slice(i, end);
      i = end + 3;
      return out;
    }
    i++; // opening '
    const start = i;
    while (i < n && s[i] !== "'" && s[i] !== '\n') i++;
    const out = s.slice(start, i);
    if (s[i] !== "'") { ok = false; return out; }
    i++;
    return out;
  };
  const readKeyPart = () => {
    skipWs(false);
    if (i >= n) return null;
    if (s[i] === '"') return readBasicString();
    if (s[i] === "'") return readLiteralString();
    const start = i;
    while (i < n && isBare(s[i])) i++;
    return i > start ? s.slice(start, i) : null;
  };
  const readKeyPath = () => {
    const parts = [];
    const first = readKeyPart();
    if (first === null) return null;
    parts.push(first);
    for (;;) {
      skipWs(false);
      if (s[i] !== '.') break;
      i++;
      const part = readKeyPart();
      if (part === null) { ok = false; return null; }
      parts.push(part);
    }
    return parts;
  };
  const setPath = (obj, parts, val) => {
    if (hasForbidden(parts)) { ok = false; return; }
    let cur = obj;
    for (let k = 0; k < parts.length - 1; k++) {
      const p = parts[k];
      if (!cur[p] || typeof cur[p] !== 'object' || Array.isArray(cur[p])) cur[p] = nullObj();
      cur = cur[p];
    }
    cur[parts[parts.length - 1]] = val;
  };
  const readValue = () => {
    skipWs(false);
    if (i >= n) { ok = false; return null; }
    const c = s[i];
    if (c === '"') return readBasicString();
    if (c === "'") return readLiteralString();
    if (c === '[') {
      i++;
      const arr = [];
      for (;;) {
        skipWs(true);
        if (i >= n) { ok = false; break; }
        if (s[i] === ']') { i++; break; }
        arr.push(readValue());
        skipWs(true);
        if (s[i] === ',') { i++; continue; }
        if (s[i] === ']') { i++; break; }
        ok = false; break;
      }
      return arr;
    }
    if (c === '{') {
      i++;
      const obj = nullObj();
      for (;;) {
        skipWs(true);
        if (i >= n) { ok = false; break; }
        if (s[i] === '}') { i++; break; }
        const kp = readKeyPath();
        skipWs(false);
        if (!kp || s[i] !== '=') { ok = false; break; }
        i++;
        setPath(obj, kp, readValue());
        skipWs(true);
        if (s[i] === ',') { i++; continue; }
        if (s[i] === '}') { i++; break; }
        ok = false; break;
      }
      return obj;
    }
    const start = i;
    while (i < n && !/[\r\n,#}\]]/.test(s[i])) i++;
    const tok = s.slice(start, i).trim();
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (/^[+-]?\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?$/.test(tok)) return Number(tok.replaceAll('_', ''));
    return tok;
  };

  const root = nullObj();
  let current = root;
  while (i < n) {
    skipWs(true);
    if (i >= n) break;
    if (s[i] === '[') {
      const isArr = s[i + 1] === '[';
      i += isArr ? 2 : 1;
      const kp = readKeyPath();
      skipWs(false);
      const closed = isArr ? s.startsWith(']]', i) : s[i] === ']';
      if (!kp || !closed || hasForbidden(kp)) {
        ok = false;
        current = nullObj(); // discard keys under an invalid/forbidden header
        while (i < n && s[i] !== '\n') i++;
        continue;
      }
      i += isArr ? 2 : 1;
      let cur = root;
      for (let k = 0; k < kp.length - 1; k++) {
        const p = kp[k];
        const next = cur[p];
        if (Array.isArray(next) && next.length) cur = next[next.length - 1];
        else { if (!next || typeof next !== 'object') cur[p] = nullObj(); cur = cur[p]; }
      }
      const last = kp[kp.length - 1];
      if (isArr) {
        if (!Array.isArray(cur[last])) cur[last] = [];
        const entry = nullObj();
        cur[last].push(entry);
        current = entry;
      } else {
        if (!cur[last] || typeof cur[last] !== 'object' || Array.isArray(cur[last])) cur[last] = nullObj();
        current = cur[last];
      }
      continue;
    }
    const kp = readKeyPath();
    skipWs(false);
    if (!kp || s[i] !== '=') { ok = false; while (i < n && s[i] !== '\n') i++; continue; }
    i++;
    setPath(current, kp, readValue());
  }
  return { ok, data: root };
}

/** Extract effective sandbox settings (including active `profile` overrides) and project trust entries from Codex config.toml. */
function extractCodexSandbox(raw, home = os.homedir()) {
  const { ok, data } = parseToml(raw);
  const hasSandboxMention = /(?:sandbox_mode|sandbox_workspace_write|network_access|writable_roots|default_permissions)/.test(
    String(raw || '').replace(/#[^\n]*/g, ''),
  );
  const out = { sandboxMode: null, defaultPermissions: null, networkAccess: null, hasWritableRoots: false, writableRoots: [], unparsedSandbox: !ok && hasSandboxMention, projectTrusts: [] };
  const applyLayer = (layer) => {
    if (!layer || typeof layer !== 'object') return;
    if (typeof layer.sandbox_mode === 'string') out.sandboxMode = layer.sandbox_mode;
    if (typeof layer.default_permissions === 'string' && layer.default_permissions) out.defaultPermissions = layer.default_permissions;
    const sw = layer.sandbox_workspace_write;
    if (sw && typeof sw === 'object' && !Array.isArray(sw)) {
      if (typeof sw.network_access === 'boolean') out.networkAccess = sw.network_access;
      if (Array.isArray(sw.writable_roots)) {
        out.hasWritableRoots = true;
        out.writableRoots = sw.writable_roots.filter((x) => typeof x === 'string');
      }
    }
  };
  applyLayer(data);
  const activeProfile = typeof data.profile === 'string' && !FORBIDDEN_TOML_KEYS.has(data.profile) ? data.profile : null;
  if (activeProfile && data.profiles && typeof data.profiles[activeProfile] === 'object') {
    applyLayer(data.profiles[activeProfile]);
  }
  if (data.projects && typeof data.projects === 'object') {
    for (const [p, entry] of Object.entries(data.projects)) {
      if (entry && typeof entry === 'object' && (entry.trust_level === 'trusted' || entry.trust_level === 'untrusted')) {
        out.projectTrusts.push({ path: path.resolve(expandHome(p, home)), trusted: entry.trust_level === 'trusted' });
      }
    }
  }
  return out;
}

/** Collect all project `.codex/config.toml` files from git root down to `cwd` (outermost to innermost). */
function projectCodexConfigPaths(cwd) {
  if (!cwd) return [];
  const found = [];
  let dir = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(dir, '.codex', 'config.toml');
    if (fs.existsSync(candidate)) found.push(candidate);
    if (fs.existsSync(path.join(dir, '.git'))) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return found.reverse();
}

/** Longest-prefix match over trusted/untrusted project entries so an explicit child `untrusted` wins over a parent `trusted`. */
const isDirTrusted = (dir, projectTrusts) => {
  const abs = path.resolve(dir);
  let best = null;
  for (const entry of projectTrusts) {
    if (abs === entry.path || abs.startsWith(entry.path + path.sep)) {
      if (!best || entry.path.length > best.path.length) best = entry;
    }
  }
  return Boolean(best?.trusted);
};

/** Read explicit Codex sandbox settings from user (~/.codex/config.toml) and layered project (.codex/config.toml) files. */
export function readCodexSandboxConfig(cwd = null, { home = os.homedir(), env = process.env } = {}) {
  const userFile = path.join(codexHomeDir(home, env), 'config.toml');
  const files = [];
  const merged = { sandboxMode: null, defaultPermissions: null, networkAccess: null, hasWritableRoots: false, writableRoots: [], unparsedSandbox: false };
  let projectTrusts = [];
  try {
    const raw = fs.readFileSync(userFile, 'utf8');
    files.push(userFile);
    const parsed = extractCodexSandbox(raw, home);
    projectTrusts = parsed.projectTrusts;
    if (parsed.unparsedSandbox) merged.unparsedSandbox = true;
    if (parsed.sandboxMode !== null) merged.sandboxMode = parsed.sandboxMode;
    if (parsed.defaultPermissions !== null) merged.defaultPermissions = parsed.defaultPermissions;
    if (parsed.networkAccess !== null) merged.networkAccess = parsed.networkAccess;
    if (parsed.hasWritableRoots) {
      merged.hasWritableRoots = true;
      merged.writableRoots = parsed.writableRoots;
    }
  } catch { /* no user config.toml */ }

  for (const file of projectCodexConfigPaths(cwd)) {
    if (files.includes(file)) continue;
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { continue; }
    files.push(file);
    const parsed = extractCodexSandbox(raw, home);
    const projectDir = path.dirname(path.dirname(file));
    const trusted = isDirTrusted(projectDir, projectTrusts);
    if (parsed.unparsedSandbox) merged.unparsedSandbox = true;
    if (parsed.defaultPermissions !== null && trusted) merged.defaultPermissions = parsed.defaultPermissions;
    if (parsed.sandboxMode !== null) {
      // Untrusted project configs cannot escalate sandbox_mode to danger-full-access.
      if (trusted || parsed.sandboxMode !== 'danger-full-access') merged.sandboxMode = parsed.sandboxMode;
    }
    if (parsed.networkAccess !== null) {
      // Untrusted project configs can restrict network (false) but cannot relax user's network_access=false to true.
      if (parsed.networkAccess === false || trusted) merged.networkAccess = parsed.networkAccess;
    }
    if (parsed.hasWritableRoots) {
      if (trusted || parsed.writableRoots.length === 0) {
        merged.hasWritableRoots = true;
        merged.writableRoots = parsed.writableRoots;
      }
    }
  }
  return { ...merged, files };
}

/** Whether Codex's sandbox is completely disabled for this run (full, or native + danger-full-access). */
export function codexSandboxDisabled(perm, cwd = null, opts = {}) {
  if (perm === 'full') return true;
  if (perm === 'native') return readCodexSandboxConfig(cwd, opts).sandboxMode === 'danger-full-access';
  return false;
}

/** Whether Codex's network access is expected to be blocked by the sandbox for this run. */
export function codexNetworkBlocked(perm, cwd = null, opts = {}) {
  if (perm === 'full') return false;
  if (perm === 'plan' || perm === 'sandbox-offline') return true;
  const cfg = readCodexSandboxConfig(cwd, opts);
  if (cfg.unparsedSandbox || cfg.defaultPermissions) return cfg.networkAccess !== true;
  if (perm === 'native') return cfg.sandboxMode !== 'danger-full-access' && cfg.networkAccess !== true;
  return cfg.networkAccess === false;
}

const defaultT = (s, vars) => (vars ? s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : s);

/** Per-CLI declarative permission catalog (single source of truth for UI, runner, schedule and validation). */
export function permissionCatalog(tool, { t = defaultT } = {}) {
  if (tool === 'claude') {
    return [
      {
        id: 'plan', tier: 'plan', simple: true,
        simpleLabel: t('읽기 전용'), label: t('읽기 전용'),
        native: '--permission-mode plan', boundary: t('도구 제한'),
        desc: t('파일을 바꾸지 않고 읽기·분석·계획만 해요'),
      },
      {
        id: 'auto', tier: 'auto', simple: true,
        simpleLabel: t('자동'), label: t('자동 (AI 판단)'),
        native: '--permission-mode auto', boundary: t('AI 판단'),
        desc: t('Claude 분류기가 안전한 작업만 자동 승인해요. 사용자 settings.json의 deny 규칙은 유지돼요'),
      },
      {
        id: 'native', tier: 'native', simple: true,
        simpleLabel: t('내 CLI 설정 그대로'), label: t('내 CLI 설정 그대로'),
        native: '~/.claude/settings.json', boundary: t('CLI 설정'),
        desc: t('Baton이 덮어쓰지 않고 내 설정 파일 규칙만 써요'),
      },
      {
        id: 'full', tier: 'full', simple: true, danger: true,
        simpleLabel: t('전체 허용'), label: t('권한 검사 해제'),
        native: '--dangerously-skip-permissions', boundary: t('제한 해제'),
        desc: t('승인 확인 없이 모든 도구와 명령을 실행해요. 명시적 deny·보호 경로·관리자 정책은 여전히 확인을 요구할 수 있어요. 주의!'),
      },
    ];
  }
  if (tool === 'codex') {
    return [
      {
        id: 'plan', tier: 'plan', simple: true,
        simpleLabel: t('읽기 전용'), label: t('읽기 전용'),
        native: 'sandbox_mode="read-only"', boundary: t('OS 샌드박스'),
        desc: t('OS 샌드박스가 파일 쓰기와 네트워크를 막아 읽기·분석만 가능해요'),
      },
      {
        id: 'auto', tier: 'auto', simple: true,
        simpleLabel: t('자동'), label: t('샌드박스 + 네트워크'),
        native: 'workspace-write + network', boundary: t('OS 샌드박스'),
        desc: t('프로젝트·git·패키지 캐시에 쓰고 네트워크를 허용해요. config.toml에 직접 잠근 제한은 그대로 존중해요'),
      },
      {
        id: 'sandbox-offline', tier: 'auto', simple: false,
        simpleLabel: t('자동'), label: t('샌드박스 (네트워크 차단)'),
        native: 'workspace-write (no net)', boundary: t('OS 샌드박스'),
        desc: t('프로젝트·git·패키지 캐시에만 쓰고 외부 네트워크를 OS 샌드박스에서 차단해요'),
      },
      {
        id: 'native', tier: 'native', simple: true,
        simpleLabel: t('내 CLI 설정 그대로'), label: t('내 CLI 설정 그대로'),
        native: '~/.codex/config.toml', boundary: t('CLI 설정'),
        desc: t('Baton이 덮어쓰지 않고 내 설정 파일 규칙만 써요'),
      },
      {
        id: 'full', tier: 'full', simple: true, danger: true,
        simpleLabel: t('전체 허용'), label: t('샌드박스·승인 해제'),
        native: '--dangerously-bypass-approvals-and-sandbox', boundary: t('제한 해제'),
        desc: t('OS 샌드박스와 승인 정책을 모두 끄고 실행해요. 주의!'),
      },
    ];
  }
  if (tool === 'agy') {
    return [
      {
        id: 'plan', tier: 'plan', simple: true,
        simpleLabel: t('읽기 전용'), label: t('읽기 전용'),
        native: '--mode plan', boundary: t('도구 제한'),
        desc: t('파일을 바꾸지 않고 읽기·분석·계획만 해요'),
      },
      {
        id: 'auto', tier: 'auto', simple: true,
        simpleLabel: t('자동'), label: t('편집 + 개발 명령 (Baton 프리셋)'),
        native: 'accept-edits + allow list', boundary: t('허용 목록'),
        desc: t('파일 편집과 git·npm·node·python 등 개발 명령을 허용해요. 편의용 목록이며 OS 샌드박스는 아니에요'),
      },
      {
        id: 'native', tier: 'native', simple: true,
        simpleLabel: t('내 CLI 설정 그대로'), label: t('내 CLI 설정 그대로'),
        native: '~/.gemini/antigravity-cli/settings.json', boundary: t('CLI 설정'),
        desc: t('Baton이 덮어쓰지 않고 내 설정 파일 규칙만 써요'),
      },
      {
        id: 'full', tier: 'full', simple: true, danger: true,
        simpleLabel: t('전체 허용'), label: t('권한 검사 해제'),
        native: '--dangerously-skip-permissions', boundary: t('제한 해제'),
        desc: t('권한 확인 없이 모든 도구와 명령을 실행해요. 주의!'),
      },
    ];
  }
  if (tool === 'opencode') {
    return [
      {
        id: 'plan', tier: 'plan', simple: true,
        simpleLabel: t('읽기 전용'), label: t('검토 모드'),
        native: '--agent plan', boundary: t('에이전트 제한'),
        desc: t('일반 프로젝트 파일을 편집하지 않고 분석·검토해요'),
      },
      {
        id: 'auto', tier: 'auto', simple: true,
        simpleLabel: t('자동'), label: t('기본 (build)'),
        native: '--agent build', boundary: t('폴더·규칙'),
        desc: t('프로젝트 폴더 안에서 작업하고 사용자 opencode.json 권한 규칙을 따라요'),
      },
      {
        id: 'full', tier: 'full', simple: true, danger: true,
        simpleLabel: t('전체 허용'), label: t('승인 자동 허용'),
        native: '--agent build --auto', boundary: t('명시 거부만 유지'),
        desc: t('명시적으로 deny한 규칙 외의 모든 승인을 자동으로 통과해요. 주의!'),
      },
    ];
  }
  if (tool === 'pi') {
    return [
      {
        id: 'plan', tier: 'plan', simple: true,
        simpleLabel: t('읽기 전용'), label: t('읽기 전용'),
        native: '--tools read,grep,find,ls --no-mcp --no-extensions --no-approve', boundary: t('도구·확장 제한'),
        desc: t('읽기·검색 도구만 켜고 파일 수정·셸 실행·MCP·확장·프로젝트 로컬 설정 로드를 막아요'),
      },
      {
        id: 'auto', tier: 'auto', simple: true,
        simpleLabel: t('자동'), label: t('기본 (Pi 설정 따름)'),
        native: 'settings.json (defaultTools / trust)', boundary: t('샌드박스 없음'),
        desc: t('Pi는 내장 샌드박스나 확인 창 없이 사용자 OS 권한으로 기본 도구와 확장을 실행해요. 프로젝트 .pi/ 확장·MCP 로드 여부는 settings.json의 defaultProjectTrust와 /trust 신뢰 설정을 따라요'),
      },
      {
        id: 'full', tier: 'full', simple: true, danger: true,
        simpleLabel: t('전체 허용'), label: t('프로젝트 신뢰 허용 (--approve)'),
        native: '--approve', boundary: t('샌드박스 없음 · 프로젝트 신뢰'),
        desc: t('현재 도구 설정(defaultTools)을 유지한 채 사용자 OS 권한으로 실행하고, 이번 실행에 프로젝트 로컬 .pi/ 설정·확장·MCP도 신뢰(--approve)해요. 주의!'),
      },
    ];
  }
  return [];
}

/** Check whether `perm` is a valid permission ID for `tool`. */
export function isValidPerm(tool, perm) {
  return permissionCatalog(tool).some((o) => o.id === perm);
}

/** Normalize an optional permission value (defaulting omitted values to 'auto') and reject unknown IDs. */
export function normalizePerm(tool, perm) {
  const value = perm == null || perm === '' ? 'auto' : String(perm);
  if (!isValidPerm(tool, value)) throw new Error(`Unsupported permission mode "${value}" for ${tool}`);
  return value;
}

/** Coarse tier ('plan' | 'auto' | 'full' | 'native') for a tool permission ID. */
export function permTier(tool, perm) {
  return permissionCatalog(tool).find((o) => o.id === perm)?.tier || 'auto';
}

const shortPath = (p, home) => (p && home && p.startsWith(home) ? `~${p.slice(home.length)}` : p);

/** Read-only summary of detected user permission config for a CLI (shown in Developer settings/picker). */
export function permissionStatus(tool, { home = os.homedir(), env = process.env, t = defaultT } = {}) {
  const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  if (tool === 'claude') {
    const file = path.join(claudeHomeDir(home, env), 'settings.json');
    const j = readJson(file);
    const p = j?.permissions && typeof j.permissions === 'object' ? j.permissions : null;
    const notes = [];
    if (p?.defaultMode) notes.push(`defaultMode=${p.defaultMode}`);
    if (Array.isArray(p?.deny) && p.deny.length) notes.push(t('거부(deny) {n}개', { n: p.deny.length }));
    if (Array.isArray(p?.allow) && p.allow.length) notes.push(t('허용(allow) {n}개', { n: p.allow.length }));
    if (Array.isArray(p?.ask) && p.ask.length) notes.push(t('확인(ask) {n}개', { n: p.ask.length }));
    return {
      file: j ? shortPath(file, home) : null,
      summary: notes.length ? notes.join(' · ') : (j ? t('사용자 settings.json에 별도 권한 규칙 없음') : t('사용자 설정 파일 없음 (CLI 기본값 사용)')),
    };
  }
  if (tool === 'codex') {
    const cfg = readCodexSandboxConfig(null, { home, env });
    const rulesDir = path.join(codexHomeDir(home, env), 'rules');
    let ruleFiles = 0;
    try { ruleFiles = fs.readdirSync(rulesDir).filter((f) => f.endsWith('.rules')).length; } catch { /* none */ }
    const notes = [];
    if (cfg.defaultPermissions) notes.push(`default_permissions=${cfg.defaultPermissions}`);
    if (cfg.sandboxMode) notes.push(`sandbox_mode=${cfg.sandboxMode}`);
    if (cfg.networkAccess === false) notes.push(t('네트워크 차단 명시됨 (자동에서도 유지)'));
    else if (cfg.networkAccess === true) notes.push(t('네트워크 허용 명시됨'));
    if (cfg.hasWritableRoots) notes.push(t('쓰기 경로 {n}개 명시됨 (자동에서도 유지)', { n: cfg.writableRoots.length }));
    if (ruleFiles) notes.push(t('.rules 파일 {n}개', { n: ruleFiles }));
    return {
      file: cfg.files[0] ? shortPath(cfg.files[0], home) : null,
      summary: notes.length ? notes.join(' · ') : (cfg.files.length ? t('config.toml에 별도 샌드박스 제한 없음') : t('사용자 설정 파일 없음 (CLI 기본값 사용)')),
    };
  }
  if (tool === 'agy') {
    const file = path.join(home, '.gemini', 'antigravity-cli', 'settings.json');
    const j = readJson(file);
    const p = j?.permissions && typeof j.permissions === 'object' ? j.permissions : null;
    const notes = [];
    if (Array.isArray(p?.deny) && p.deny.length) notes.push(t('거부(deny) {n}개', { n: p.deny.length }));
    if (Array.isArray(p?.allow) && p.allow.length) notes.push(t('허용(allow) {n}개', { n: p.allow.length }));
    if (Array.isArray(p?.ask) && p.ask.length) notes.push(t('확인(ask) {n}개', { n: p.ask.length }));
    return {
      file: j ? shortPath(file, home) : null,
      summary: notes.length ? notes.join(' · ') : (j ? t('사용자 settings.json에 별도 권한 규칙 없음') : t('사용자 설정 파일 없음 (CLI 기본값 사용)')),
    };
  }
  if (tool === 'opencode') {
    const dir = opencodeConfigDir(home, env);
    const candidates = [
      path.join(dir, 'opencode.jsonc'),
      path.join(dir, 'opencode.json'),
    ];
    const found = candidates.find((f) => fs.existsSync(f)) || null;
    let hasRules = false;
    if (found) {
      try {
        const raw = fs.readFileSync(found, 'utf8');
        hasRules = /"(?:permission|permissions)"\s*:/.test(raw);
      } catch { /* ignore */ }
    }
    return {
      file: found ? shortPath(found, home) : null,
      summary: found
        ? (hasRules ? t('사용자 opencode 권한 규칙 감지됨') : t('사용자 설정 파일에 별도 권한 규칙 없음'))
        : t('사용자 설정 파일 없음 (CLI 기본값 사용)'),
    };
  }
  if (tool === 'pi') {
    const file = path.join(piAgentDir(home, env), 'settings.json');
    const j = readJson(file);
    const notes = [];
    if (Array.isArray(j?.defaultTools) && j.defaultTools.length) notes.push(`defaultTools=${j.defaultTools.join(',')}`);
    if (j?.defaultProjectTrust) notes.push(`defaultProjectTrust=${j.defaultProjectTrust}`);
    return {
      file: j ? shortPath(file, home) : null,
      summary: notes.length ? notes.join(' · ') : (j ? t('사용자 settings.json에 별도 도구·신뢰 규칙 없음') : t('사용자 설정 파일 없음 (CLI 기본값 사용)')),
    };
  }
  return { file: null, summary: '' };
}

const MAX_PERM_CONFIG_BYTES = 512 * 1024;
const SAFE_RULES_NAME = /^[A-Za-z0-9._-]+\.rules$/;

function isInsideDir(base, target) {
  const rel = path.relative(path.resolve(base), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertSafeConfigTarget(absPath, allowedDir, home, t) {
  if (!isInsideDir(allowedDir, absPath)) throw new Error(t('허용된 설정 파일 경로가 아니에요'));
  const realHome = fs.existsSync(home) ? fs.realpathSync(home) : path.resolve(home);
  const realAllowed = fs.existsSync(allowedDir) ? fs.realpathSync(allowedDir) : path.resolve(allowedDir);
  if (fs.existsSync(allowedDir) && !isInsideDir(realHome, realAllowed) && realAllowed !== path.resolve(allowedDir)) {
    throw new Error(t('홈 디렉터리 밖을 가리키는 링크는 열 수 없어요'));
  }
  let lst;
  try {
    lst = fs.lstatSync(absPath);
  } catch (e) {
    if (e?.code === 'ENOENT') return absPath;
    throw e;
  }
  if (lst.isDirectory()) throw new Error(t('디렉터리는 편집할 수 없어요'));
  if (lst.isSymbolicLink()) {
    let real;
    try {
      real = fs.realpathSync(absPath);
    } catch (e) {
      if (e?.code !== 'ENOENT') throw e;
      const linkTarget = path.resolve(path.dirname(absPath), fs.readlinkSync(absPath));
      if (!isInsideDir(realAllowed, linkTarget) && !isInsideDir(realHome, linkTarget)) {
        throw new Error(t('홈 디렉터리 밖을 가리키는 링크는 열 수 없어요'));
      }
      return linkTarget;
    }
    if (!isInsideDir(realAllowed, real) && !isInsideDir(realHome, real)) {
      throw new Error(t('홈 디렉터리 밖을 가리키는 링크는 열 수 없어요'));
    }
    return real;
  }
  return absPath;
}

/** Strict allowlist of editable user permission config files for a CLI. */
export function cliPermConfigFiles(tool, { home = os.homedir(), env = process.env } = {}) {
  const mk = (id, name, absPath, allowedDir, format) => {
    let exists = false;
    try { exists = fs.statSync(absPath).isFile(); } catch { /* missing */ }
    return { id, name, absPath, allowedDir, displayPath: shortPath(absPath, home), format, exists };
  };
  if (tool === 'claude') {
    const dir = claudeHomeDir(home, env);
    return { files: [mk('settings.json', 'settings.json', path.join(dir, 'settings.json'), dir, 'json')], rulesDir: null };
  }
  if (tool === 'codex') {
    const dir = codexHomeDir(home, env);
    const rulesDir = path.join(dir, 'rules');
    const files = [mk('config.toml', 'config.toml', path.join(dir, 'config.toml'), dir, 'toml')];
    try {
      const names = fs.readdirSync(rulesDir).filter((f) => SAFE_RULES_NAME.test(f)).sort();
      for (const f of names) {
        const full = path.join(rulesDir, f);
        try {
          if (fs.statSync(full).isFile()) files.push(mk(`rules/${f}`, `rules/${f}`, full, rulesDir, 'rules'));
        } catch { /* skip unreadable */ }
      }
    } catch { /* no rules dir */ }
    return { files, rulesDir: shortPath(rulesDir, home) };
  }
  if (tool === 'agy') {
    const dir = agyHomeDir(home);
    return { files: [mk('settings.json', 'settings.json', path.join(dir, 'settings.json'), dir, 'json')], rulesDir: null };
  }
  if (tool === 'opencode') {
    const dir = opencodeConfigDir(home, env);
    const jsonc = path.join(dir, 'opencode.jsonc');
    const json = path.join(dir, 'opencode.json');
    const useJsonc = fs.existsSync(jsonc);
    const target = useJsonc ? jsonc : json;
    const name = useJsonc ? 'opencode.jsonc' : 'opencode.json';
    return { files: [mk(name, name, target, dir, useJsonc ? 'jsonc' : 'json')], rulesDir: null };
  }
  if (tool === 'pi') {
    const dir = piAgentDir(home, env);
    return { files: [mk('settings.json', 'settings.json', path.join(dir, 'settings.json'), dir, 'json')], rulesDir: null };
  }
  return null;
}

/** Public summary of a CLI's config files for `/api/state`. */
export function cliPermConfigMeta(tool, opts = {}) {
  const res = cliPermConfigFiles(tool, opts);
  if (!res) return null;
  const primary = res.files[0];
  return {
    primaryPath: primary?.displayPath || '',
    exists: Boolean(primary?.exists),
    extraCount: Math.max(0, res.files.length - 1),
    rulesDir: res.rulesDir,
    files: res.files.map(({ id, name, displayPath, format, exists }) => ({ id, name, displayPath, format, exists })),
  };
}

/** Read one allowlisted permission config file for a CLI. */
export function readCliPermConfig(tool, fileId = '', { home = os.homedir(), env = process.env, t = defaultT } = {}) {
  const res = cliPermConfigFiles(tool, { home, env });
  if (!res) throw new Error(t('지원하지 않는 도구예요'));
  const target = fileId ? res.files.find((f) => f.id === fileId) : res.files[0];
  if (!target) throw new Error(t('설정 파일을 찾을 수 없어요'));
  assertSafeConfigTarget(target.absPath, target.allowedDir, home, t);
  let content = '';
  let exists = false;
  try {
    const st = fs.statSync(target.absPath);
    if (st.size > MAX_PERM_CONFIG_BYTES) throw new Error(t('설정 파일이 너무 커서 여기서 열 수 없어요'));
    content = fs.readFileSync(target.absPath, 'utf8');
    exists = true;
  } catch (e) {
    if (e?.code !== 'ENOENT') throw e;
  }
  return {
    tool,
    file: { id: target.id, name: target.name, displayPath: target.displayPath, format: target.format, exists, content },
    files: res.files.map(({ id, name, displayPath, format, exists: ex }) => ({ id, name, displayPath, format, exists: ex })),
    rulesDir: res.rulesDir,
  };
}

function validatePermConfigContent(format, content, t) {
  const trimmed = content.trim();
  if (format === 'json') {
    if (!trimmed) throw new Error(t('JSON 내용이 비어 있어요. 최소 `{}` 형태로 입력해 주세요'));
    let parsed;
    try { parsed = JSON.parse(content); } catch (e) { throw new Error(t('JSON 문법 오류: {msg}', { msg: e.message })); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(t('JSON 최상위는 객체({ ... })여야 해요'));
    }
  } else if (format === 'jsonc') {
    if (!trimmed) throw new Error(t('JSON 내용이 비어 있어요. 최소 `{}` 형태로 입력해 주세요'));
    let parsed;
    try { parsed = JSON.parse(stripJsonc(content)); } catch (e) { throw new Error(t('JSON 문법 오류: {msg}', { msg: e.message })); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(t('JSON 최상위는 객체({ ... })여야 해요'));
    }
  } else if (format === 'toml') {
    if (trimmed && !parseToml(content).ok) {
      throw new Error(t('TOML 문법을 확인해 주세요 (닫히지 않은 따옴표·괄호나 잘못된 헤더가 있어요)'));
    }
  }
}

/** Validate, back up (.bak), and atomically save an allowlisted CLI permission config file. */
export function writeCliPermConfig(tool, fileId, content, { home = os.homedir(), env = process.env, t = defaultT } = {}) {
  if (typeof content !== 'string') throw new Error(t('내용이 올바르지 않아요'));
  if (Buffer.byteLength(content, 'utf8') > MAX_PERM_CONFIG_BYTES) throw new Error(t('설정 파일이 너무 커서 저장할 수 없어요'));
  const res = cliPermConfigFiles(tool, { home, env });
  if (!res) throw new Error(t('지원하지 않는 도구예요'));
  const target = fileId ? res.files.find((f) => f.id === fileId) : res.files[0];
  if (!target) throw new Error(t('허용된 설정 파일이 아니에요'));
  const writePath = assertSafeConfigTarget(target.absPath, target.allowedDir, home, t);
  validatePermConfigContent(target.format, content, t);

  fs.mkdirSync(path.dirname(writePath), { recursive: true });
  let backedUp = false;
  try {
    if (fs.existsSync(writePath)) {
      fs.copyFileSync(writePath, `${writePath}.bak`);
      backedUp = true;
    }
  } catch { /* best-effort backup */ }

  const tmp = `${writePath}.baton.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, writePath);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
  return {
    ok: true,
    tool,
    file: { id: target.id, name: target.name, displayPath: target.displayPath, format: target.format, exists: true },
    backedUp,
    status: permissionStatus(tool, { home, env, t }),
    config: cliPermConfigMeta(tool, { home, env }),
  };
}

/** Full per-CLI permission catalog + detected config status for `/api/state`. */
export function permissionCatalogs(opts = {}) {
  const out = {};
  for (const tool of ['claude', 'codex', 'agy', 'opencode', 'pi']) {
    out[tool] = {
      options: permissionCatalog(tool, opts),
      status: permissionStatus(tool, opts),
      config: cliPermConfigMeta(tool, opts),
    };
  }
  return out;
}

/** Codex `-c` overrides for a permission level. Respects explicit user restrictions in config.toml. */
export function codexPermArgs(perm, cwd, opts = {}) {
  const mode = normalizePerm('codex', perm);
  if (mode === 'full') return ['--dangerously-bypass-approvals-and-sandbox'];
  if (mode === 'plan') return ['-c', 'sandbox_mode="read-only"'];
  if (mode === 'native') return [];
  const cfg = readCodexSandboxConfig(cwd, opts);
  // If the user explicitly configured a Codex permission profile (`default_permissions`), don't replace it with
  // legacy `-c sandbox_mode="workspace-write"` overrides in `auto` (which would drop the profile and re-enable network).
  if (mode === 'auto' && cfg.defaultPermissions) return [];
  const args = ['-c', 'sandbox_mode="workspace-write"'];
  if (mode === 'sandbox-offline') {
    args.push('-c', 'sandbox_workspace_write.network_access=false');
  } else if (!cfg.unparsedSandbox && cfg.networkAccess !== false) {
    args.push('-c', 'sandbox_workspace_write.network_access=true');
  }
  // Fail safe when config.toml has unparsed sandbox keys, or when the user explicitly locked writable_roots = [].
  // When the user added extra paths (e.g. writable_roots = ["/data"]), merge them with .git + package caches so git commit keeps working.
  const lockedEmptyRoots = cfg.hasWritableRoots && cfg.writableRoots.length === 0;
  if (!cfg.unparsedSandbox && !lockedEmptyRoots) {
    const roots = [...new Set([...(cfg.hasWritableRoots ? cfg.writableRoots : []), ...gitDirsFor(cwd), ...packageCacheDirs(opts.home, opts.env)])];
    args.push('-c', `sandbox_workspace_write.writable_roots=[${roots.map(tomlString).join(',')}]`);
  }
  return args;
}

/** The user's own Antigravity permission rules, so Baton's session settings add to them instead of replacing them. */
function agyUserPermissions(home = os.homedir()) {
  try {
    const p = JSON.parse(fs.readFileSync(path.join(home, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'))?.permissions;
    return p && typeof p === 'object' ? p : {};
  } catch { return {}; }
}

/** Antigravity arguments for a permission level. */
export function agyPermArgs(perm, { home = os.homedir() } = {}) {
  const mode = normalizePerm('agy', perm);
  if (mode === 'plan') return ['--mode', 'plan'];
  if (mode === 'full') return ['--dangerously-skip-permissions'];
  if (mode === 'native') return [];
  // `auto` mode isn't offered on every account, so use accept-edits + convenience command allow list
  // merged with user settings.json (preserving user allow/deny/ask rules).
  const user = agyUserPermissions(home);
  const list = (x) => (Array.isArray(x) ? x.filter((r) => typeof r === 'string') : []);
  const permissions = {
    allow: [...new Set([...list(user.allow), ...AGY_AUTO_COMMANDS.map((c) => `command(${c})`)])],
    deny: list(user.deny),
    ask: list(user.ask),
  };
  return ['--mode', 'accept-edits', '--settings', JSON.stringify({ permissions })];
}

/** OpenCode arguments for a permission level. */
export function opencodePermArgs(perm) {
  const mode = normalizePerm('opencode', perm);
  if (mode === 'plan') return ['--agent', 'plan'];
  if (mode === 'full') return ['--agent', 'build', '--auto'];
  return ['--agent', 'build'];
}

/** Pi arguments for a permission level. */
export function piPermArgs(perm) {
  const mode = normalizePerm('pi', perm);
  if (mode === 'plan') return ['--tools', 'read,grep,find,ls', '--no-mcp', '--no-extensions', '--no-approve'];
  if (mode === 'full') return ['--approve'];
  return [];
}

/** Claude Code arguments for a permission level. */
export function claudePermArgs(perm) {
  const mode = normalizePerm('claude', perm);
  if (mode === 'plan') return ['--permission-mode', 'plan'];
  if (mode === 'full') return ['--dangerously-skip-permissions'];
  if (mode === 'native') return [];
  return ['--permission-mode', 'auto'];
}

// Codex reports a sandbox refusal as an ordinary failed command, never as a denial.
// Distinguish filesystem/sandbox denials (valid in any non-full mode) from network-resolution errors
// (only a sandbox block when the run actually has network disabled, avoiding Wi-Fi/DNS false positives).
const CODEX_FS_SANDBOX_BLOCK = /read-only file system|operation not permitted|sandbox(?:ed)? (?:denied|blocked)/i;
const CODEX_NET_SANDBOX_BLOCK = /could not resolve host|temporary failure in name resolution|getaddrinfo (?:eai_again|enotfound)|network is unreachable/i;

function unwrapShellCommand(raw) {
  let cmd = String(raw || '').trim();
  const m = /^(?:\S*[\\/])?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/.exec(cmd)
    || /^(?:\S*[\\/])?(?:pwsh|powershell)(?:\.exe)?\s+(?:-\S+\s+)*-Command\s+(['"]?)([\s\S]*)\1$/i.exec(cmd);
  if (m) cmd = m[2];
  return cmd.trim();
}

/** Detailed Codex sandbox refusal ({ label, tool, summary, reason }), or null if not a sandbox block. */
export function codexSandboxBlockDetail(item, { networkBlocked = false } = {}) {
  if (!item || item.type !== 'command_execution' || !item.exit_code) return null;
  const out = String(item.aggregated_output || '');
  const fsHit = CODEX_FS_SANDBOX_BLOCK.test(out);
  const netHit = !fsHit && networkBlocked && CODEX_NET_SANDBOX_BLOCK.test(out);
  if (!fsHit && !netHit) return null;
  // "/bin/bash -lc 'git commit -m x'" -> "git commit"
  const cmd = unwrapShellCommand(item.command);
  const words = cmd.split(/\s+/).filter((w) => w && !/^-/.test(w)).slice(0, 2);
  const label = words.length ? `shell: ${words.join(' ')}` : 'shell';
  const matchRe = fsHit ? CODEX_FS_SANDBOX_BLOCK : CODEX_NET_SANDBOX_BLOCK;
  const matchedLine = out.split(/\r?\n/).map((l) => l.trim()).find((l) => matchRe.test(l)) || '';
  return {
    label,
    tool: 'shell',
    summary: cmd.slice(0, 180),
    reason: matchedLine.slice(0, 200),
  };
}

/** For a failed Codex command: the label to report as blocked, or null if the sandbox wasn't the cause. */
export function codexSandboxBlock(item, opts = {}) {
  return codexSandboxBlockDetail(item, opts)?.label || null;
}

// OpenCode permission-engine refusals vs. ordinary command stderr ("bash: ./x: Permission denied", SSH, OS EACCES/Errno 13).
const OPENCODE_OS_OR_REMOTE_PERM = /\b(?:EACCES|EPERM)\b|\[Errno 13\]|\bErrno 13\b|\bPermissionError\s*:|os error 13|permission denied\s*\((?:publickey|password|keyboard-interactive|gssapi)/i;
const OPENCODE_SHELL_PERM_LINE = /^[^\r\n:]{1,120}:[^\r\n]*:\s*permission denied\b/im;
const OPENCODE_EXPLICIT_PERM_REFUSAL = /\bcannot ask the user for permission\b|\b(?:rejected by (?:the )?user|user rejected permission|permission(?:s)?\s+(?:rejected|blocked)|(?:permission|tool|action|command)\s+(?:was\s+)?denied by (?:user|permission|policy|rule))\b|permission(?:s)?\s+denied\s*:\s*(?:external_directory|doom_loop)\b|^\s*(?:error:\s*)?(?:external_directory|doom_loop)\b/i;
const OPENCODE_LEADING_PERM_DENIED = /^\s*(?:error:\s*)?permission(?:s)?\s+denied\b/i;

/** Whether an OpenCode tool error text reflects OpenCode's own permission refusal (not OS/SSH stderr). */
export function isOpenCodePermissionError(errText) {
  const s = String(errText || '').trim();
  if (!s) return false;
  if (OPENCODE_OS_OR_REMOTE_PERM.test(s)) return false;
  if (OPENCODE_EXPLICIT_PERM_REFUSAL.test(s)) return true;
  if (OPENCODE_SHELL_PERM_LINE.test(s)) return false;
  return OPENCODE_LEADING_PERM_DENIED.test(s);
}
