// Safety rails for offline checks that create, change or delete files under HOME.
//
// Incident (2026-12-02): worktree-check.mjs decided it was "already isolated" because its code lived under
// os.tmpdir() (a PR checked out to /tmp/pr-XXXX). It then ran against the real HOME, and its cleanup
// `rmSync(~/workspace, { recursive: true })` deleted every project in the user's workspace.
//
// Rules enforced here:
// - Never infer isolation from where the code lives or from an env flag alone. A HOME counts as a test HOME only
//   when it is under os.tmpdir(), is not the user's real home (or one of its parents), and carries a marker file
//   that only these scripts write into a folder they just created.
// - Scripts that touch HOME or data/baton.db re-run themselves inside a throwaway copy unless both HOME is a test
//   HOME and the app copy itself is under os.tmpdir().
// - Recursive deletes of fixture folders go through rmInTestHome(), which refuses anything outside the test HOME.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const TEST_HOME_MARKER = '.baton-test-home';
const WIN = process.platform === 'win32';

const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };
const norm = (p) => (WIN ? p.toLowerCase() : p);
// true when `child` is strictly inside `parent` (both already resolved)
const within = (child, parent) => {
  const rel = path.relative(norm(parent), norm(child));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const same = (a, b) => norm(a) === norm(b);

// The account's real home from the OS user database (getpwuid / Windows profile API). Unlike os.homedir(),
// this ignores HOME/USERPROFILE, so a test cannot fake it.
export function realUserHome() {
  try { return real(os.userInfo().homedir); } catch { return null; }
}

// Why `home` is not a safe test HOME, or '' when it is.
export function testHomeProblem(home = os.homedir()) {
  if (!home) return 'HOME is empty';
  const h = real(home);
  if (!h) return `HOME does not exist: ${home}`;
  const tmp = real(os.tmpdir());
  if (!tmp || !within(h, tmp)) return `HOME is not inside the temp folder (${os.tmpdir()}): ${h}`;
  const user = realUserHome();
  if (user && (same(h, user) || within(user, h))) return `HOME is the real user home or contains it: ${h}`;
  if (!fs.existsSync(path.join(h, TEST_HOME_MARKER))) return `HOME has no ${TEST_HOME_MARKER} marker: ${h}`;
  return '';
}
export const isTestHome = (home = os.homedir()) => !testHomeProblem(home);

// Mark a folder this script just created as a disposable test HOME.
export function markTestHome(home) {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, TEST_HOME_MARKER), 'Disposable HOME created by a Baton offline check. Safe to delete.\n');
}

// True when this process runs from a throwaway app copy with a test HOME (scripts/check.mjs or selfIsolate()).
export function isIsolated(scriptUrl) {
  const root = real(path.resolve(path.dirname(fileURLToPath(scriptUrl)), '..'));
  const tmp = real(os.tmpdir());
  return isTestHome() && !!root && !!tmp && within(root, tmp);
}

// Stop the process unless it runs in an isolated copy. Call right before touching HOME or data/.
export function assertIsolated(scriptUrl) {
  if (isIsolated(scriptUrl)) return;
  const why = testHomeProblem() || `app copy is not inside the temp folder: ${fileURLToPath(scriptUrl)}`;
  console.error(`REFUSED: ${path.basename(fileURLToPath(scriptUrl))} must run in an isolated copy (${why}). Run it directly with node, or through npm test.`);
  process.exit(2);
}

// Re-run the calling script in a throwaway copy of the app with a marked test HOME, then exit with its status.
// Returns only when the process is already isolated. `dirs` are copied from the repo root next to scripts/.
export function selfIsolate(scriptUrl, { dirs = ['server', 'public'], timeout = 120000, extraEnv = {} } = {}) {
  if (isIsolated(scriptUrl)) return;
  const script = fileURLToPath(scriptUrl);
  const root = path.resolve(path.dirname(script), '..');
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), `baton-iso-${path.basename(script, '.mjs')}-`));
  let status = 1;
  try {
    const app = path.join(iso, 'app'), home = path.join(iso, 'home');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    markTestHome(home);
    for (const dir of dirs) fs.cpSync(path.join(root, dir), path.join(app, dir), { recursive: true });
    for (const f of fs.readdirSync(path.dirname(script))) {
      if (/^lib-.*\.m?js$/.test(f) || f === path.basename(script)) fs.copyFileSync(path.join(path.dirname(script), f), path.join(app, 'scripts', f));
    }
    fs.copyFileSync(path.join(root, 'package.json'), path.join(app, 'package.json'));
    if (fs.existsSync(path.join(root, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(app, 'node_modules'), 'junction');
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'), BATON_NO_SHELL_ENV: '1', ...extraEnv };
    for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'GH_TOKEN', 'GITHUB_TOKEN', 'BATON_PORT', 'BATON_HOST']) delete env[key];
    const r = spawnSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', path.basename(script)), ...process.argv.slice(2)], { cwd: app, env, stdio: 'inherit', timeout });
    if (r.error) console.error(r.error.message);
    status = r.status ?? 1;
  } finally {
    fs.rmSync(iso, { recursive: true, force: true });
  }
  process.exit(status);
}

// Recursive delete that only works on a path strictly inside the current test HOME.
export function rmInTestHome(target) {
  const why = testHomeProblem();
  if (why) throw new Error(`refusing to delete ${target}: ${why}`);
  const home = real(os.homedir());
  const parent = real(path.dirname(path.resolve(target)));
  const resolved = parent ? path.join(parent, path.basename(target)) : null;
  if (!resolved || !within(resolved, home)) throw new Error(`refusing to delete ${target}: not inside the test HOME ${home}`);
  fs.rmSync(resolved, { recursive: true, force: true });
}
