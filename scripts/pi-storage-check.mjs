// Regression: Pi coding-agent sessions (tree JSONL, v1 linear, branch resolution, cycle guard,
// U+2028/U+2029 framing, toolCall/toolResult pairing, bashExecution, trash/restore/purge).
// Runs in a throwaway copy with a fake HOME.
import assert from 'node:assert/strict';
import { assertIsolated, createTestEnv } from './lib-test-home.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const child = process.argv[2] === '--child';
const tmp = child ? null : await fs.mkdtemp(path.join(os.tmpdir(), 'baton-pi-storage-'));
try {
  if (!child) {
    const app = path.join(tmp, 'app');
    await fs.mkdir(path.join(app, 'public'), { recursive: true });
    for (const d of ['server', 'scripts', path.join('public', 'locales')]) await fs.cp(path.join(repo, d), path.join(app, d), { recursive: true });
    await fs.copyFile(path.join(repo, 'package.json'), path.join(app, 'package.json'));
    await fs.symlink(path.join(repo, 'node_modules'), path.join(app, 'node_modules'), 'junction').catch(() => {});
    const env = createTestEnv(tmp, import.meta.url);
    execFileSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'pi-storage-check.mjs'), '--child'], {
      stdio: 'inherit', cwd: app,
      env: { ...env, PI_CODING_AGENT_DIR: path.join(env.HOME, '.pi', 'agent') },
    });
  } else {
    assertIsolated(import.meta.url);
    const home = os.homedir();
    const sessionsDir = path.join(home, '.pi', 'agent', 'sessions', '--proj--');
    await fs.mkdir(sessionsDir, { recursive: true });
    const proj = path.join(home, 'workspace', 'demo');

    const writeJsonl = async (name, records) => {
      const p = path.join(sessionsDir, name);
      await fs.writeFile(p, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      return p;
    };

    // 1) v3 tree-structured session with branching (abandoned branch must be excluded),
    //    toolCall + toolResult pairing, bashExecution, compaction, U+2028/U+2029, image attachment, session_info title.
    const t0 = Date.parse('2026-12-15T10:00:00.000Z');
    const branchedFile = await writeJsonl('2026-12-15T10-00-00-000Z_pi-tree-1.jsonl', [
      { type: 'session', version: 3, id: 'pi-tree-1', timestamp: '2026-12-15T10:00:00.000Z', cwd: proj },
      { type: 'message', id: 'sys0', parentId: null, timestamp: '2026-12-15T10:00:00.100Z', message: { role: 'system', content: '', sections: { cwd: proj }, timestamp: t0 + 100 } },
      {
        type: 'message', id: 'u1', parentId: 'sys0', timestamp: '2026-12-15T10:00:01.000Z',
        message: {
          role: 'user', timestamp: t0 + 1000,
          content: [
            { type: 'text', text: 'Inspect layout\u2028line two\u2029line three<file name="/tmp/a.png"></file>\n' },
            { type: 'image', mimeType: 'image/png', data: 'AAAA' },
          ],
        },
      },
      // Abandoned branch (a_old -> u_old): not on the active leaf path
      { type: 'message', id: 'a_old', parentId: 'u1', timestamp: '2026-12-15T10:00:02.000Z', message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', content: [{ type: 'text', text: 'ABANDONED REPLY' }], stopReason: 'stop', timestamp: t0 + 2000 } },
      { type: 'message', id: 'u_old', parentId: 'a_old', timestamp: '2026-12-15T10:00:03.000Z', message: { role: 'user', content: 'ABANDONED FOLLOWUP', timestamp: t0 + 3000 } },
      // Active branch forked from u1
      { type: 'compaction', id: 'cmp1', parentId: 'u1', timestamp: '2026-12-15T10:00:04.000Z', summary: 'Compacted', firstKeptEntryId: 'u1', tokensBefore: 50000 },
      {
        type: 'message', id: 'a1', parentId: 'cmp1', timestamp: '2026-12-15T10:00:05.000Z',
        message: {
          role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', stopReason: 'toolUse', timestamp: t0 + 5000,
          content: [
            { type: 'thinking', thinking: 'Let me read README.md' },
            { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'README.md' } },
          ],
        },
      },
      {
        type: 'message', id: 'tr1', parentId: 'a1', timestamp: '2026-12-15T10:00:06.000Z',
        message: { role: 'toolResult', toolCallId: 'tc1', toolName: 'read', content: [{ type: 'text', text: '# Demo' }], isError: false, timestamp: t0 + 6000 },
      },
      {
        type: 'message', id: 'b1', parentId: 'tr1', timestamp: '2026-12-15T10:00:07.000Z',
        message: { role: 'bashExecution', command: 'npm test', output: 'all pass', exitCode: 0, cancelled: false, truncated: false, timestamp: t0 + 7000 },
      },
      {
        type: 'message', id: 'a2', parentId: 'b1', timestamp: '2026-12-15T10:00:08.000Z',
        message: { role: 'assistant', provider: 'anthropic', model: 'claude-sonnet-4-5', stopReason: 'length', timestamp: t0 + 8000, content: [{ type: 'text', text: 'Active branch answer' }] },
      },
      // Bookkeeping entry after conversation: updates title and `updated`, must NOT advance `progress`
      { type: 'session_info', id: 'si1', parentId: 'a2', timestamp: '2026-12-15T10:05:00.000Z', name: 'Renamed Pi Session' },
    ]);

    // 2) v1 linear session (no id/parentId)
    await writeJsonl('2026-12-15T09-00-00-000Z_pi-v1.jsonl', [
      { type: 'session', version: 1, id: 'pi-v1', timestamp: '2026-12-15T09:00:00.000Z', cwd: proj },
      { type: 'message', timestamp: '2026-12-15T09:00:01.000Z', message: { role: 'user', content: 'Legacy v1 prompt', timestamp: t0 - 3600_000 } },
      { type: 'message', timestamp: '2026-12-15T09:00:02.000Z', message: { role: 'assistant', provider: 'openai', model: 'gpt-5.4', content: [{ type: 'text', text: 'Legacy v1 reply' }], stopReason: 'stop', timestamp: t0 - 3599_000 } },
    ]);

    // 3) Empty header-only session (must be excluded)
    await writeJsonl('2026-12-15T08-00-00-000Z_pi-empty.jsonl', [
      { type: 'session', version: 3, id: 'pi-empty', timestamp: '2026-12-15T08:00:00.000Z', cwd: proj },
    ]);

    // 4) Temp-dir session (automated=true unless in baton_pi_ids)
    const tmpDir = path.join(os.tmpdir(), 'pi-auto-test');
    await writeJsonl('2026-12-15T08-30-00-000Z_pi-tmp.jsonl', [
      { type: 'session', version: 3, id: 'pi-tmp', timestamp: '2026-12-15T08:30:00.000Z', cwd: tmpDir },
      { type: 'message', id: 't1', parentId: null, timestamp: '2026-12-15T08:30:01.000Z', message: { role: 'user', content: 'Scratch run', timestamp: t0 - 1800_000 } },
    ]);

    const { listPi, readPi, buildPiBranch, encodePiCwd, rememberPiSessionDir, movePiSessionFile } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'sources', 'pi.js')));
    const { trashSession, restoreSession, emptyTrash, trashedKeys } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'trash.js')));
    const { moveSession, TERMINAL_MOVE } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'move.js')));
    const { setKV } = await import(pathToFileURL(path.join(process.cwd(), 'server', 'store.js')));

    // Cycle safety check
    const cyclic = buildPiBranch([
      { type: 'message', id: 'x', parentId: 'y' },
      { type: 'message', id: 'y', parentId: 'x' },
    ]);
    assert.equal(cyclic.length, 2, 'cyclic parentId pointers must terminate safely');

    const list = await listPi();
    const byId = new Map(list.map((s) => [s.id, s]));
    assert.equal(byId.has('pi-empty'), false, 'header-only empty session must be omitted');
    assert.equal(byId.has('pi-tree-1'), true);
    assert.equal(byId.has('pi-v1'), true);
    assert.equal(byId.get('pi-tmp')?.automated, true, 'tmp-folder session is automated');

    // Once Baton records the session id, automated drops to false on next list
    setKV('baton_pi_ids', ['pi-tmp']);
    const list2 = await listPi();
    assert.equal(list2.find((s) => s.id === 'pi-tmp')?.automated, false, 'Baton-owned session clears automated flag');

    const tree = byId.get('pi-tree-1');
    assert.equal(tree.tool, 'pi');
    assert.equal(tree.title, 'Renamed Pi Session');
    assert.equal(tree.model, 'anthropic/claude-sonnet-4-5');
    assert.equal(tree.lastReply, 'Active branch answer');
    assert.equal(tree.progress, t0 + 8000, 'progress must reflect newest user/assistant message, not session_info');
    assert(tree.updated > tree.progress, 'updated reflects session_info timestamp');
    assert(!tree.firstPrompt.includes('<file name='), 'empty image placeholder tags stripped from prompt preview');

    const msgs = await readPi(branchedFile);
    const fullText = JSON.stringify(msgs);
    assert(!fullText.includes('ABANDONED'), 'abandoned branch messages must not appear in transcript');
    assert.equal(msgs[0].role, 'user');
    assert.equal(msgs[0].images, 1);
    assert(msgs[0].text.includes('line two') && msgs[0].text.includes('line three'), 'U+2028/U+2029 preserved inside JSON string');
    assert(msgs.some((m) => m.role === 'system' && /압축|compact/i.test(m.text)));
    assert(msgs.some((m) => m.role === 'thinking' && m.text.includes('README.md')));
    const readTool = msgs.find((m) => m.role === 'tool' && m.tool.name === 'read');
    assert.equal(readTool?.tool.output, '# Demo');
    assert.equal(readTool?.tool.error, false);
    const bashTool = msgs.find((m) => m.role === 'tool' && m.tool.name === 'bash');
    assert.equal(bashTool?.tool.output, 'all pass');
    assert(msgs.some((m) => m.role === 'assistant' && m.text === 'Active branch answer'));
    assert(msgs.some((m) => m.role === 'system' && /잘렸|truncat/i.test(m.text)), 'stopReason=length must show truncation note in transcript');

    // Custom sessionDir in global ~/.pi/agent/settings.json and project .pi/settings.json are indexed dynamically
    const customGlobalDir = path.join(home, 'custom-pi-sessions');
    await fs.mkdir(customGlobalDir, { recursive: true });
    await fs.writeFile(path.join(home, '.pi', 'agent', 'settings.json'), JSON.stringify({ sessionDir: '~/custom-pi-sessions' }));
    const customFile = path.join(customGlobalDir, '2026-12-15T11-00-00-000Z_pi-custom-dir.jsonl');
    await fs.writeFile(customFile, [
      { type: 'session', version: 3, id: 'pi-custom-dir', timestamp: '2026-12-15T11:00:00.000Z', cwd: proj },
      { type: 'message', id: 'c1', parentId: null, timestamp: '2026-12-15T11:00:01.000Z', message: { role: 'user', content: 'Custom sessionDir prompt', timestamp: t0 + 10000 } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');

    const proj2 = path.join(home, 'workspace', 'proj-local-sdir');
    const projLocalDir = path.join(proj2, '.local-pi-sessions');
    await fs.mkdir(path.join(proj2, '.pi'), { recursive: true });
    await fs.mkdir(projLocalDir, { recursive: true });
    await fs.writeFile(path.join(proj2, '.pi', 'settings.json'), JSON.stringify({ sessionDir: '.local-pi-sessions' }));
    await fs.writeFile(path.join(projLocalDir, '2026-12-15T11-05-00-000Z_pi-proj-dir.jsonl'), [
      { type: 'session', version: 3, id: 'pi-proj-dir', timestamp: '2026-12-15T11:05:00.000Z', cwd: proj2 },
      { type: 'message', id: 'p1', parentId: null, timestamp: '2026-12-15T11:05:01.000Z', message: { role: 'user', content: 'Project sessionDir prompt', timestamp: t0 + 12000 } },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n');
    rememberPiSessionDir(proj2);

    const listWithCustom = await listPi();
    assert(listWithCustom.some((s) => s.id === 'pi-custom-dir'), 'global settings.json sessionDir must appear in listPi()');
    assert(listWithCustom.some((s) => s.id === 'pi-proj-dir'), 'project .pi/settings.json sessionDir must appear in listPi()');

    // Moving a Pi session in custom sessionDir rewrites line 1 header.cwd in place
    assert.equal(TERMINAL_MOVE.has('pi'), true);
    const movedTarget = path.join(home, 'workspace', 'moved-target');
    await fs.mkdir(movedTarget, { recursive: true });
    await fs.mkdir(proj, { recursive: true });
    const customMoveRes = await moveSession({ tool: 'pi', id: 'pi-custom-dir', cwd: movedTarget });
    assert.equal(customMoveRes.terminal, 'moved');
    const customHeaderAfter = JSON.parse((await fs.readFile(customFile, 'utf8')).split('\n')[0]);
    assert.equal(customHeaderAfter.cwd, movedTarget, 'custom sessionDir move updates header.cwd in place');

    // Remove global sessionDir and test default per-cwd directory relocation (movePiSessionFile)
    await fs.unlink(path.join(home, '.pi', 'agent', 'settings.json'));
    const v1Session = list.find((s) => s.id === 'pi-v1');
    const movedDest = await movePiSessionFile(v1Session, movedTarget);
    assert(movedDest && movedDest.includes(encodePiCwd(movedTarget)), `default move relocates into encoded target dir: ${movedDest}`);
    await assert.rejects(fs.access(v1Session.file), 'old default-dir file removed after move');
    const movedHeader = JSON.parse((await fs.readFile(movedDest, 'utf8')).split('\n')[0]);
    assert.equal(movedHeader.cwd, movedTarget, 'moved session header.cwd matches target folder');

    // Trash -> restore -> trash -> purge lifecycle
    const key = `pi:${tree.id}`;
    await trashSession({ ...tree, key });
    assert.equal(trashedKeys().has(key), true);
    await assert.rejects(fs.access(branchedFile), 'trashed file must be moved out of sessions dir');
    await restoreSession(key);
    assert.equal(trashedKeys().has(key), false);
    await fs.access(branchedFile);
    await trashSession({ ...tree, key });
    assert.equal(await emptyTrash(), 1);
    assert.equal(trashedKeys().has(key), false);

    console.log('PASS: Pi sessions (v3 tree branch, v1 linear, cycle guard, U+2028/U+2029, tools, bashExecution, trash/restore/purge)');
    process.exit(0);
  }
} finally {
  if (tmp) await fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 });
}
