// The parent owns one fresh temporary installation and removes it after its child exits.
// The child must prove that its entry point, HOME and cwd belong to that invocation.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { unavailableCliPath } from './lib-check-clis.mjs';

const MARKER = '.baton-test-home';
const real = (p) => fs.realpathSync.native(p);
const same = (a, b) => path.relative(a, b) === '';
const within = (child, parent) => {
  const rel = path.relative(parent, child);
  return !!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
};

function checkLocation(home, tmp) {
  const user = os.userInfo().homedir;
  if (!user || !path.isAbsolute(user)) throw new Error('cannot identify the OS account home');
  // A build account may have a passwd entry without a home directory.
  const account = fs.existsSync(user) ? real(user) : path.resolve(user);
  if (!within(home, tmp) || same(home, account) || within(account, home)) throw new Error('unsafe test HOME');
}

// runDir is the directory just allocated with mkdtemp by the launcher. Never mark an existing HOME.
export function createTestEnv(runDir, scriptUrl) {
  const run = real(runDir);
  if (!within(run, real(os.tmpdir()))) throw new Error('test run must be under the temporary directory');
  const home = path.join(run, 'home');
  checkLocation(home, run);
  fs.mkdirSync(home);
  const id = randomUUID();
  const entry = path.basename(fileURLToPath(scriptUrl));
  fs.writeFileSync(path.join(home, MARKER), JSON.stringify({ id, run, entry, parent: process.pid }), { flag: 'wx', mode: 0o600 });

  // In particular, never inherit Git's repository/index selection, MCP callback files, credentials,
  // npm configuration, or CLI storage paths. Preserve only platform and browser-test prerequisites.
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(SystemRoot|SystemDrive|windir|ComSpec|COMPUTERNAME|OS|USERNAME|USERDOMAIN|ALLUSERSPROFILE|PATHEXT|ProgramFiles(?:\(x86\))?|ProgramW6432|ProgramData|PROCESSOR_ARCHITECTURE|LANG|LC_\w+|TZ|BATON_PLAYWRIGHT|BATON_BROWSER|PLAYWRIGHT_BROWSERS_PATH)$/i.test(key)) env[key] = value;
  }
  const appdata = path.join(home, 'AppData', 'Roaming');
  const local = path.join(home, 'AppData', 'Local');
  if (process.platform === 'win32') {
    // NetTCPIP/CIM needs the Windows machine identity and the system PowerShell modules.
    // Keep the account's profile paths private even when the test runs from a Git hook.
    const psModules = [
      process.env.SystemRoot && path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'Modules'),
      process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'WindowsPowerShell', 'Modules'),
    ].filter(Boolean);
    if (psModules.length) env.PSModulePath = psModules.join(path.delimiter);
    env.HOMEDRIVE = path.parse(home).root.slice(0, -1);
    env.HOMEPATH = home.slice(env.HOMEDRIVE.length);
    for (const dir of [path.join(appdata, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), local, path.join(home, 'Desktop')]) fs.mkdirSync(dir, { recursive: true });
  }
  return {
    ...env, HOME: home, USERPROFILE: home, APPDATA: appdata, LOCALAPPDATA: local,
    TMPDIR: run, TMP: run, TEMP: run, PATH: unavailableCliPath(run, undefined, process.env.PATH),
    BATON_NO_SHELL_ENV: '1', BATON_TEST_RUN: id, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: run,
  };
}

function verifyRun(scriptUrl) {
  const run = real(os.tmpdir());
  const home = real(os.homedir());
  checkLocation(home, run);
  const app = path.dirname(path.dirname(fileURLToPath(scriptUrl)));
  if (!same(home, path.join(run, 'home')) || !same(real(app), path.join(run, 'app')) || !same(real(process.cwd()), real(app))) {
    throw new Error('entry point, cwd and HOME must belong to the same temporary installation');
  }
  const marker = path.join(home, MARKER);
  if (!fs.lstatSync(marker).isFile()) throw new Error('invalid test HOME marker');
  const { id, run: markedRun, entry, parent } = JSON.parse(fs.readFileSync(marker, 'utf8'));
  if (markedRun !== run || !id || id !== process.env.BATON_TEST_RUN || parent !== process.ppid || entry !== path.basename(fileURLToPath(scriptUrl))) {
    throw new Error('test HOME belongs to another invocation');
  }
  return home;
}

export function assertIsolated(scriptUrl) {
  try { return verifyRun(scriptUrl); }
  catch (error) { throw new Error(`REFUSED: ${path.basename(fileURLToPath(scriptUrl))} requires an isolated test run: ${error.message}`); }
}

export function selfIsolate(scriptUrl, { timeout = 180000 } = {}) {
  if (process.argv[2] === '--baton-test-child') {
    process.argv.splice(2, 1);
    return assertIsolated(scriptUrl);
  }
  const script = fileURLToPath(scriptUrl);
  const root = path.dirname(path.dirname(script));
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-iso-'));
  let status;
  try {
    const app = path.join(run, 'app');
    fs.mkdirSync(app);
    for (const dir of ['server', 'public', 'scripts']) fs.cpSync(path.join(root, dir), path.join(app, dir), { recursive: true });
    fs.copyFileSync(path.join(root, 'package.json'), path.join(app, 'package.json'));
    if (fs.existsSync(path.join(root, 'node_modules'))) fs.symlinkSync(real(path.join(root, 'node_modules')), path.join(app, 'node_modules'), 'junction');
    const result = spawnSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', path.basename(script)), '--baton-test-child', ...process.argv.slice(2)], {
      cwd: app, env: createTestEnv(run, scriptUrl), stdio: 'inherit', timeout,
    });
    if (result.error) throw result.error;
    status = result.status ?? 1;
  } finally { fs.rmSync(run, { recursive: true, force: true, maxRetries: 5 }); }
  process.exit(status);
}

function realNearestParent(dir) {
  let cur = dir;
  const tail = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (parent === cur) return dir;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  return path.join(real(cur), ...tail);
}

export function rmInTestHome(target, scriptUrl) {
  const home = assertIsolated(scriptUrl);
  if (!path.isAbsolute(target) || target.split(path.sep === '/' ? '/' : /[\\/]/).includes('..')) {
    throw new Error(`refusing ambiguous delete path: ${target}`);
  }
  const absolute = path.resolve(target);
  const parent = path.dirname(absolute);
  const parentExists = fs.existsSync(parent);
  const resolved = path.join(parentExists ? real(parent) : realNearestParent(parent), path.basename(absolute));
  if (!within(resolved, home)) throw new Error(`refusing to delete outside the test HOME: ${target}`);
  if (!parentExists) return;
  fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5 });
}
