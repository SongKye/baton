// Regression: OpenCode has no per-session registry, so Baton reads "still working" from opencode.db (OpenCode 2:
// session_v2.time_busy after the last time_idle) and pairs it with a running `opencode` process in that folder.
// Covers a one-shot `opencode run` (background), the TUI (terminal), an abandoned run, and a run inside OpenCode's
// background service (no process of its own), and (#190) never Baton's own processes or the leftovers of its runs. Runs the real modules in a throwaway copy with a fake HOME.
import assert from 'node:assert/strict';
import { assertIsolated, createTestEnv } from './lib-test-home.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const child = process.argv[2] === '--child';
const tmp = child ? null : await fs.mkdtemp(path.join(os.tmpdir(), 'baton-opencode-live-'));
try {
  if (!child) {
    const app = path.join(tmp, 'app');
    await fs.mkdir(path.join(app, 'public'), { recursive: true });
    for (const d of ['server', 'scripts', path.join('public', 'locales')]) await fs.cp(path.join(repo, d), path.join(app, d), { recursive: true });
    await fs.copyFile(path.join(repo, 'package.json'), path.join(app, 'package.json'));
    await fs.symlink(path.join(repo, 'node_modules'), path.join(app, 'node_modules'), 'junction').catch(() => {});
    const env = createTestEnv(tmp, import.meta.url);
    const home = env.HOME;
    execFileSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'opencode-live-check.mjs'), '--child'], {
      stdio: 'inherit', cwd: app,
      env: { ...env, XDG_DATA_HOME: path.join(home, 'data'), PATH: path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin', CHECK_TMP: tmp },
    });
  } else {
    assertIsolated(import.meta.url);
    const { opencodeFixture } = await import('./lib-opencode-fixture.mjs');
    const base = path.join(process.env.XDG_DATA_HOME, 'opencode');
    await fs.mkdir(base, { recursive: true });
    const now = Date.now();
    const f = opencodeFixture(path.join(base, 'opencode.db'));
    const dirs = {};
    // id -> [directory name, { busy, idle, updated } ms ago (null idle = never idle yet), archived]
    const cases = {
      run_working: ['d_run', { busy: 90_000, idle: null, updated: 90_000 }],          // process: `opencode run`
      tui_working: ['d_tui', { busy: 90_000, idle: 200_000, updated: 90_000 }],       // process: the TUI; an earlier turn finished
      abandoned: ['d_gone', { busy: 90_000, idle: null, updated: 90_000 }],           // killed hard: nothing is left to finish it
      service_run: ['d_srv', { busy: 5_000, idle: null, updated: 5_000 }],            // inside the background service, db just touched
      finished: ['d_done', { busy: 9_000, idle: 3_000, updated: 3_000 }],
      failed: ['d_err', { busy: 9_000, idle: 3_000, updated: 3_000 }],
      archived: ['d_arch', { busy: 9_000, idle: null, updated: 3_000 }, true],
      stale: ['d_old', { busy: 13 * 3600_000, idle: null, updated: 13 * 3600_000 }], // older than the 12 h window
      // #190: Baton's own `opencode run --standalone` starts a `serve --stdio` child that isn't Baton's direct child
      helper_only: ['d_helper', { busy: 90_000, idle: null, updated: 90_000 }],      // only an `opencode serve` in the folder
      baton_run: ['d_srv', { busy: 5_000, idle: null, updated: 5_000 }],             // Baton's own run alongside a service run
      pinned: ['d_elsewhere', { busy: 90_000, idle: null, updated: 90_000 }],         // continued by `opencode -s pinned` from d_pin
      pin_neighbor: ['d_pin', { busy: 90_000, idle: null, updated: 90_000 }],         // same folder as that TUI, another session
      leftover: ['d_left', { busy: 5_000, idle: null, updated: 5_000 }],              // Baton's run was killed before its idle entry
      after_baton: ['d_after', { busy: 5_000, idle: null, updated: 5_000 }],          // busy again after Baton's run had ended
      late: ['d_late', { busy: 90_000, idle: null, updated: 90_000 }],                // a terminal picks it up inside the cache window
      baton_new: ['d_srv', { busy: -3_000, idle: null, updated: -3_000 }],            // the new session a pending Baton run started there
    };
    for (const [id, [dn, t, archived]] of Object.entries(cases)) {
      const dir = path.join(process.env.CHECK_TMP, dn);
      await fs.mkdir(dir, { recursive: true });
      dirs[id] = dir;
      f.session(id, { directory: dir, title: id, t: { created: now - 14 * 3600_000, busy: now - t.busy, idle: t.idle == null ? null : now - t.idle, updated: now - t.updated, archived: archived ? now : null } });
      f.entry(id, 'user', { text: id }, now - t.busy);
    }
    // a normal project folder, finished: a person's session
    f.session('human', { directory: '/home/dev/project', title: 'human' });
    f.entry('human', 'user', { text: 'hi' });
    // a literal /tmp folder (the rule is on the path text; os.tmpdir() is not /tmp on macOS or Windows)
    f.session('scratch', { directory: '/tmp/scratch', title: 'scratch' });
    f.entry('scratch', 'user', { text: 'hi' });
    f.close();

    const { opencodeInflight, listOpencode } = await import('../server/sources/opencode.js');
    const inflight = opencodeInflight();
    const rows = new Map((await listOpencode()).map((r) => [r.id, r]));
    assert.equal(rows.get('human').automated, false, 'a session in a project folder is not automated');
    assert.equal(rows.get('scratch').automated, true, 'a session run from /tmp is tagged automated, like Claude / Codex / Antigravity');
    assert.deepEqual([...inflight.keys()].sort(), ['abandoned', 'after_baton', 'baton_new', 'baton_run', 'helper_only', 'late', 'leftover', 'pin_neighbor', 'pinned', 'run_working', 'service_run', 'tui_working'], 'only runs still in progress count');

    const { liveSessions, opencodeCommand } = await import('../server/live.js');
    assert.deepEqual(opencodeCommand(['--log-level', 'error', 'serve', '--stdio']), { kind: 'helper', session: null });
    assert.deepEqual(opencodeCommand(['--log-level=error', '--standalone', 'run', '-s=pinned']), { kind: 'run', session: 'pinned' });
    assert.deepEqual(opencodeCommand(['--server', 'http://localhost:4096', '--session=pinned']), { kind: 'tui', session: 'pinned' });
    assert.deepEqual(opencodeCommand(['-s', 'pinned', '--prompt', '--session=prompt-text']), { kind: 'tui', session: 'pinned' });
    assert.deepEqual(opencodeCommand(['run', '--', '--session=prompt-text']), { kind: 'run', session: null });

    if (process.platform !== 'linux') { console.log('PASS: OpenCode in-progress run detection (process matching is Linux-only)'); process.exit(0); }

    // Fake `opencode` processes: bash under that name (node renames its main thread, bash keeps comm = "opencode"),
    // started in the session's folder; `opencode run` makes bash run the file ./run, so the argument is the subcommand.
    // "Outside" ones are double-forked so they don't descend from this process, which stands in for Baton.
    const fake = path.join(process.env.CHECK_TMP, 'opencode');
    await fs.symlink('/bin/bash', fake);
    process.env.PATH = `${process.env.CHECK_TMP}${path.delimiter}${process.env.PATH}`; // Baton's startRun finds the fake too
    const outside = [];
    const inside = [];
    const script = async (dir, sub) => fs.writeFile(path.join(dir, sub), 'sleep 20\n');
    const startOutside = async (dir, args) => {
      await script(dir, args[0]);
      const sh = spawn('/bin/sh', ['-c', 'cd "$1" && shift && "$@" >/dev/null 2>&1 & echo $!', 'sh', dir, fake, ...args], { stdio: ['ignore', 'pipe', 'ignore'] });
      let out = '';
      sh.stdout.on('data', (c) => { out += c; });
      await new Promise((r) => sh.on('close', r));
      const pid = Number(out.trim());
      outside.push(pid);
      return pid;
    };
    const runPid = await startOutside(dirs.run_working, ['run']);
    await startOutside(dirs.tui_working, ['tui']);
    await startOutside(dirs.helper_only, ['serve', '--stdio', '--port', '0']);
    const pinPid = await startOutside(dirs.pin_neighbor, ['tui', '-s', 'pinned']);
    await script(dirs.service_run, 'run');
    inside.push(spawn(fake, ['run', '--session', 'baton_run'], { cwd: dirs.baton_run, stdio: 'ignore' }));
    inside.push(spawn(fake, ['run', '--format', 'json'], { cwd: dirs.service_run, stdio: 'ignore' })); // a Baton run whose session ID is not known yet
    await new Promise((r) => setTimeout(r, 600));
    let failure = null;
    let pendingRun = null;
    let stopPending = () => {};
    try {
      const { rememberRunSpan, bus, startRun, stopRun } = await import('../server/runner.js');
      // a real Baton run starting a new session in d_srv: OpenCode hasn't reported the session id yet
      pendingRun = startRun({ tool: 'opencode', cwd: dirs.service_run, prompt: 'hi' });
      await new Promise((r) => setTimeout(r, 300));
      stopPending = () => stopRun(pendingRun.id);
      rememberRunSpan('opencode:leftover', now - 20_000, now - 1_000);   // its busy (5 s ago) falls inside this run
      rememberRunSpan('opencode:after_baton', now - 60_000, now - 30_000); // ended before the session went busy again
      rememberRunSpan('opencode:pinned', now - 120_000, now - 60_000);   // overlapping busy, but a live external TUI explicitly claims the session
      const live = await liveSessions(new Map());
      const st = (id) => live.get(`opencode:${id}`);
      assert.equal(st('run_working')?.status, 'busy', '`opencode run` is working');
      assert.equal(st('run_working').background, true, '...and was started by something else: background');
      assert.equal(st('run_working').pid, runPid);
      assert.equal(st('tui_working')?.status, 'busy');
      assert.equal(st('tui_working').background, false, 'a terminal UI is not a background run');
      assert.equal(st('abandoned'), undefined, 'a run with no process and a quiet db is not live');
      assert.deepEqual(st('service_run'), { pid: 0, status: 'busy', background: true }, 'another Baton run in the same folder does not hide a service run');
      assert.equal(pendingRun.sessionId, null, 'the Baton run is still waiting for its session id');
      assert.equal(st('baton_new'), undefined, 'a session that went busy after a pending Baton run started there is that run, not a background run');
      for (const id of ['finished', 'failed', 'archived', 'stale']) assert.equal(st(id), undefined, `${id} is not working`);
      assert.equal(st('helper_only'), undefined, 'an `opencode serve` helper is not someone working in a terminal');
      assert.equal(st('baton_run'), undefined, "Baton's own run (and its children) is never shown as a terminal or background run");
      assert.equal(st('pinned')?.pid, pinPid, 'a TUI continuing a session by id belongs to that session, wherever it runs');
      assert.equal(st('pinned').background, false);
      assert.equal(st('pin_neighbor'), undefined, 'a TUI pinned to another session does not claim its folder neighbours');
      assert.equal(st('leftover'), undefined, "a busy left by Baton's own killed run is not a background run");
      assert.equal(st('after_baton')?.background, true, 'busy again after Baton finished: judged as usual');

      // the cache (4 s) must not outlive a Baton run that ends inside it
      assert.equal(st('late'), undefined);
      await startOutside(dirs.late, ['tui']);
      assert.equal((await liveSessions(new Map())).get('opencode:late'), undefined, 'still the cached scan');
      bus.emit('run_end', {});
      assert.equal((await liveSessions(new Map())).get('opencode:late')?.status, 'busy', 'a run ending clears the cached scan');
    } catch (e) { failure = e; } finally {
      stopPending();
      for (const pid of outside) try { process.kill(pid); } catch { /* gone */ }
      for (const p of inside) p.kill();
    }
    if (failure) { console.error(failure); process.exit(1); } // runner.js keeps timers alive: don't wait for the event loop
    console.log('PASS: OpenCode working state from opencode.db + running process (run / TUI / abandoned / background service / Baton-owned helpers / session pins / leftovers / cache)');
    process.exit(0);
  }
} finally {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
