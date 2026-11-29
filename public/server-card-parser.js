// Pure parser & safety classifier for `baton-server` proposal blocks in AI replies.
// Shared between the browser (public/app.js) and Node (server/servers.js, tests).

const MAX_CMD_LEN = 400;

const BLOCKED_PATTERNS = [
  { code: 'sudo', re: /(?:^|[;&|]\s*|\s)sudo(?:\s|$)/i },
  { code: 'pipe_shell', re: /\|\s*(?:ba|z|da|a)?sh(?:\s|$)/i },
  { code: 'pipe_shell', re: /\|\s*(?:pwsh|powershell|cmd(?:\.exe)?)(?:\s|$)/i },
  { code: 'subshell', re: /\$\(|`/ },
  { code: 'eval', re: /(?:^|[;&|]\s*)eval(?:\s|$)/i },
  { code: 'destructive', re: /(?:^|[;&|]\s*)rm\s+-[^\s]*r/i },
  { code: 'destructive', re: /(?:^|[;&|]\s*)(?:mkfs|dd\s+if=)/i },
];

const WARN_PATTERNS = [
  { code: 'all_interfaces', re: /\b0\.0\.0\.0\b|--host(?:\s*=\s*|\s+)0\.0\.0\.0|(?:^|\s)--host(?:\s|$)(?!\s*(?:127\.0\.0\.1|localhost\b))/i },
];

/**
 * Classify a proposed dev-server command for safety.
 * Returns { ok: boolean, blockedReason: string | null, warnings: string[] }.
 */
export function classifyServerCommand(cmd) {
  const s = String(cmd || '').trim();
  if (!s) return { ok: false, blockedReason: 'empty', warnings: [] };
  if (/[\r\n\0]/.test(s)) return { ok: false, blockedReason: 'multiline', warnings: [] };
  if (s.length > MAX_CMD_LEN) return { ok: false, blockedReason: 'too_long', warnings: [] };
  for (const { code, re } of BLOCKED_PATTERNS) {
    if (re.test(s)) return { ok: false, blockedReason: code, warnings: [] };
  }
  const warnings = [];
  for (const { code, re } of WARN_PATTERNS) {
    if (re.test(s) && !warnings.includes(code)) warnings.push(code);
  }
  return { ok: true, blockedReason: null, warnings };
}

/**
 * Parse the JSON content inside a ```baton-server``` fenced code block.
 * Returns { ok: true, proposal, safety } or { ok: false, error, raw }.
 */
export function parseServerProposal(rawText) {
  const raw = String(rawText || '').trim();
  if (!raw) return { ok: false, error: 'empty', raw };
  let obj;
  try {
    obj = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'invalid_json', raw };
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, error: 'not_object', raw };
  }
  const cmd = typeof obj.cmd === 'string' ? obj.cmd.trim() : '';
  const port = Number(obj.port);
  if (!cmd) return { ok: false, error: 'missing_cmd', raw };
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    return { ok: false, error: 'invalid_port', raw };
  }
  const cwdRaw = typeof obj.cwd === 'string' && obj.cwd.trim() ? obj.cwd.trim() : '.';
  if (cwdRaw.includes('\0') || /[\r\n]/.test(cwdRaw)) {
    return { ok: false, error: 'invalid_cwd', raw };
  }
  const kind = obj.kind === 'api' ? 'api' : 'web';
  const note = typeof obj.note === 'string' ? obj.note.trim().slice(0, 80)
    : typeof obj.name === 'string' ? obj.name.trim().slice(0, 80) : '';
  const safety = classifyServerCommand(cmd);
  return {
    ok: true,
    proposal: { cwd: cwdRaw, cmd, port, kind, note },
    safety,
  };
}

/**
 * Extract script name if cmd is a standard package-manager script invocation
 * (e.g. "npm run dev", "npm start", "pnpm dev", "yarn dev", "bun run dev").
 */
export function extractPackageScriptName(cmd) {
  const s = String(cmd || '').trim();
  const m = s.match(/^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?([a-zA-Z0-9:._-]+)(?:\s+--\s+.*|\s*)$/);
  if (!m) return null;
  const name = m[1];
  // Ignore non-script subcommands like "npm install", "npm exec", "pnpm dlx"
  if (['install', 'i', 'add', 'remove', 'rm', 'exec', 'dlx', 'create', 'init', 'ci', 'npx'].includes(name)) return null;
  return name;
}
