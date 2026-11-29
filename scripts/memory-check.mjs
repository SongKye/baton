// Offline checks for server/memory.js: L0/L1/L2 lifecycle, monotonic seq & revocation deltas,
// Korean+English Smart Recall, secret redaction, 4k inline budget, cleanPrompt, reference logs, and opt-outs.
// Also covers #140 tiers: feedback-first injection, archive without revocation, code-held size limits,
// state aging by linked issue, the per-extraction add cap, and Dream running early past the size limit.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Run on its own (`node scripts/memory-check.mjs`), this would write fixture projects into the real
// data/baton.db and fake transcripts into the real ~/.claude. Re-run inside a throwaway copy instead.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.BATON_MEM_TEST_ISOLATED !== '1' && !ROOT.startsWith(os.tmpdir())) {
  const iso = fs.mkdtempSync(path.join(os.tmpdir(), 'baton-mem-iso-'));
  let status = 1;
  try {
    const app = path.join(iso, 'app'), home = path.join(iso, 'home');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.mkdirSync(home);
    for (const dir of ['server', 'public']) fs.cpSync(path.join(ROOT, dir), path.join(app, dir), { recursive: true });
    fs.copyFileSync(fileURLToPath(import.meta.url), path.join(app, 'scripts', 'memory-check.mjs'));
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(app, 'package.json'));
    fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(app, 'node_modules'), 'junction');
    const env = { ...process.env, HOME: home, USERPROFILE: home, BATON_NO_SHELL_ENV: '1', BATON_MEM_TEST_ISOLATED: '1' };
    for (const key of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'GH_TOKEN', 'GITHUB_TOKEN']) delete env[key];
    const r = spawnSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'memory-check.mjs')], { cwd: app, env, stdio: 'inherit', timeout: 120000 });
    status = r.status ?? 1;
  } finally {
    fs.rmSync(iso, { recursive: true, force: true });
  }
  process.exit(status);
}

const { HOME, cleanPrompt } = await import('../server/util.js');
const { db, patchProjectMeta, updateSettings } = await import('../server/store.js');
const { buildHandoffNote } = await import('../server/handoff.js');
const { forceRefresh } = await import('../server/indexer.js');
const {
  memoryProject,
  isMemoryEnabled,
  redactSecrets,
  isWorthExtracting,
  parseMemoryJson,
  clipItemText,
  applyMemoryOps,
  recordTurn,
  withMemory,
  listMemory,
  addMemoryItem,
  deleteMemoryItem,
  runDream,
  saveSessionToMemory,
  flushAllMemory,
  configureMemory,
  recallRelevant,
  enforceMemoryLimits,
  updateMemoryItem,
} = await import('../server/memory.js');

const tmpBase = fs.mkdtempSync(path.join(HOME, 'baton-mem-test-'));
const proj1 = path.join(tmpBase, 'app-one');
const proj2 = path.join(tmpBase, 'app-two');
const proj3 = path.join(tmpBase, 'app-three');
const proj4 = path.join(tmpBase, 'app-four');
for (const p of [proj1, proj2, proj3, proj4]) fs.mkdirSync(path.join(p, '.git'), { recursive: true });
const DAY = 86_400_000;
const age = (id, days) => db.prepare('UPDATE project_memory SET updated = ? WHERE id = ?').run(Date.now() - days * DAY, id);
const row = (id) => db.prepare('SELECT * FROM project_memory WHERE id = ?').get(id);

try {
  // Verify real projectRoot rejects literal /tmp throwaways
  assert.equal(memoryProject('/tmp/throwaway-run'), null, '/tmp must be excluded by default');
  // Inside check.mjs, HOME itself lives under os.tmpdir(); map test projects explicitly while keeping HOME/workspace checks real.
  configureMemory({
    projectRootFn: (abs) => {
      if (abs === proj1 || abs.startsWith(proj1 + path.sep)) return proj1;
      if (abs === proj2 || abs.startsWith(proj2 + path.sep)) return proj2;
      if (abs === proj3 || abs.startsWith(proj3 + path.sep)) return proj3;
      if (abs === proj4 || abs.startsWith(proj4 + path.sep)) return proj4;
      if (abs === HOME || abs === path.join(HOME, 'workspace')) return abs;
      return null;
    },
  });

  // 1. Project eligibility & exclusions
  assert.equal(memoryProject(HOME), null, 'HOME must be excluded');
  assert.equal(memoryProject(path.join(HOME, 'workspace')), null, '~/workspace container must be excluded');
  assert.equal(memoryProject(path.join(proj1, '.claude', 'worktrees', 'wt1')), null, 'agent worktrees must be excluded');
  assert.equal(memoryProject(proj1), proj1, 'real project root must be accepted');
  assert.equal(isMemoryEnabled(proj1), true, 'enabled by default');

  // 2. Secret redaction
  const redacted = redactSecrets('key sk-ant-api03-1234567890abcdef1234567890 gh ghp_1234567890abcdefghij1234567890 Bearer eyJhbGciOiJIUzI1NiJ9.abcdef1234567890 API_KEY=mySecretPassword99');
  assert.ok(!redacted.includes('sk-ant-api03'), 'Anthropic key redacted');
  assert.ok(!redacted.includes('ghp_1234567890'), 'GitHub token redacted');
  assert.ok(!redacted.includes('eyJhbGciOiJIUzI1NiJ9'), 'Bearer token redacted');
  assert.ok(!redacted.includes('mySecretPassword99'), 'API_KEY assignment redacted');

  // 3. 0-token pre-filter & malformed JSON handling
  assert.equal(isWorthExtracting([{ userText: '응 고마워', reply: '네!', files: [], qaPairs: [] }]), false, 'trivial ack skipped');
  assert.equal(isWorthExtracting([{ userText: '로그인은 JWT로 하자', reply: '알겠습니다.', files: [], qaPairs: [] }]), true, 'decision signal passes');
  assert.equal(isWorthExtracting([{ userText: '수정해줘', reply: '완료', files: ['server/auth.js'], qaPairs: [] }]), false, 'bare file edit with no explanation skipped');
  assert.equal(isWorthExtracting([{ userText: '로그인 화면 손봐줘', reply: '세션 만료 처리를 고쳤습니다. '.repeat(30), files: ['server/auth.js'], qaPairs: [] }]), true, 'file edit with a real explanation passes');
  assert.equal(isWorthExtracting([{ userText: 'support 페이지 report 버튼 prefix 정리', reply: '변경하고 해결했습니다.', files: [], qaPairs: [] }]), false, 'support/report/prefix are not port/fix signals');
  assert.equal(isWorthExtracting([{ userText: 'author 필드 정리해줘', reply: '완료', files: [], qaPairs: [] }]), false, 'author is not an auth signal');
  assert.equal(isWorthExtracting([{ userText: 'authentication 흐름 정리', reply: '완료', files: [], qaPairs: [] }]), true, 'authentication still counts');
  for (const verb of ['PR 머지하자', '테스트하자', '확인하자', '진행하자']) {
    assert.equal(isWorthExtracting([{ userText: verb, reply: '네', files: [], qaPairs: [] }]), false, `"${verb}" alone is not a decision`);
  }
  assert.equal(isWorthExtracting([{ userText: '이대로 하자', reply: '네', files: [], qaPairs: [] }]), true, 'standalone "하자" still counts');
  assert.equal(isWorthExtracting([{ userText: '왜 안 돼?', reply: 'root cause는 캐시 키 충돌입니다.', files: [], qaPairs: [] }]), true, 'lesson in the reply passes');
  assert.equal(isWorthExtracting([{ userText: '골라줘', reply: '완료', files: [], qaPairs: ['Q: Auth? -> A: JWT'] }]), true, 'AskUserQuestion answer passes');
  assert.equal(parseMemoryJson('not valid json at all'), null, 'broken JSON ignored');
  const longItem = `${'가'.repeat(150)}로 결정했다. ${'나'.repeat(150)} 때문이다. ${'다'.repeat(150)}`;
  const parsedLong = parseMemoryJson(JSON.stringify({ add: [{ kind: 'decision', text: longItem }] })).add[0].text;
  assert.ok(parsedLong.endsWith('때문이다.'), 'over-long item is cut at a sentence end, not mid-word');
  assert.ok(parsedLong.length <= 400, 'item stays within the hard limit');
  const mid = `${'a'.repeat(330)} 까지 이어지는 설명`;
  assert.equal(parseMemoryJson(JSON.stringify({ add: [{ kind: 'gotcha', text: mid }] })).add[0].text, mid, '330-char item is no longer cut at 260');
  assert.ok(clipItemText('x'.repeat(500)).endsWith('…') && clipItemText('x'.repeat(500)).length === 400, 'no sentence end -> hard clip with ellipsis');
  const atBoundary = clipItemText(`${'a'.repeat(386)}server/memory.js is used for storage`);
  assert.ok(atBoundary.endsWith('…') && !atBoundary.endsWith('memory.'), 'a "." inside a file name at the limit is not a sentence end');
  const listed1 = clipItemText(`${'가'.repeat(250)} 이유는 다음과 같다. 1. ${'나'.repeat(200)}`);
  assert.ok(listed1.endsWith('같다.'), 'a "1." list marker is not a sentence end');
  const secretAtEdge = parseMemoryJson(JSON.stringify({ add: [{ kind: 'gotcha', text: `${'a'.repeat(380)} ghp_1234567890abcdefghij1234567890` }] })).add[0].text;
  assert.ok(!secretAtEdge.includes('ghp_'), 'a token at the length limit is redacted, not half-kept');
  assert.deepEqual(parseMemoryJson('Sure:\n{"add":[{"kind":"convention","text":"Use tabs","tags":["style","tabs"]}],"update":[],"remove":[]}').add[0].kind, 'feedback', 'kind alias normalized');

  // 4. L0 instant bridge + AskUserQuestion capture BEFORE L1 runs
  configureMemory({
    debounceMs: 60_000,
    oneShotFn: async () => JSON.stringify({
      add: [{ kind: 'decision', text: '로그인 인증은 세션 쿠키 대신 JWT 토큰 사용', tags: 'auth jwt 로그인 인증' }],
      update: [],
      remove: [],
    }),
  });

  recordTurn({
    tool: 'claude',
    sessionId: 'claude-sess-1',
    cwd: proj1,
    status: 'done',
    prompt: '인증 방식 결정하자',
    events: [
      { t: 'ask', requestId: 'q1', questions: [{ question: '인증 방식은?' }] },
      { t: 'ask_done', requestId: 'q1', answers: { '인증 방식은?': 'JWT' } },
      { t: 'tool', name: 'Edit', summary: 'server/auth.js' },
      { t: 'text', text: 'JWT 인증 구조로 결정했고 server/auth.js에 반영했습니다.' },
      { t: 'done', ok: true, result: 'JWT 인증 구조로 결정했고 server/auth.js에 반영했습니다.' },
    ],
  });

  // Immediately open a fresh Codex session (<1s after Claude finished, before L1 debounce fires)
  const immediate = await withMemory({ tool: 'codex', sessionId: null, cwd: proj1, prompt: '로그인 어떻게 하기로 했지?' });
  assert.ok(immediate.wirePrompt.startsWith('로그인 어떻게 하기로 했지?\n\n<baton-memory>'), 'trailing <baton-memory> preserves user prompt prefix');
  assert.ok(immediate.wirePrompt.includes('JWT'), 'L0 instant bridge carries AskUserQuestion/reply details immediately');
  assert.ok(immediate.wirePrompt.includes('server/auth.js'), 'L0 carries touched file');
  assert.ok(immediate.memoryEvent && immediate.memoryEvent.from.includes('claude'), 'memory event reports source CLI');

  // 5. Flush L1 extraction -> DB + .baton/memory.md mirror
  await flushAllMemory();
  const listed = listMemory(proj1);
  assert.equal(listed.items.length, 1, 'L1 extracted 1 item');
  assert.equal(listed.items[0].kind, 'decision');
  assert.ok(fs.existsSync(path.join(proj1, '.baton', '.gitignore')), '.baton/.gitignore created');
  assert.ok(fs.existsSync(path.join(proj1, '.baton', 'memory.md')), '.baton/memory.md mirrored');
  assert.ok(fs.existsSync(path.join(proj1, '.baton', 'memory', 'decisions.md')), 'topic file mirrored');

  // 6. Delta sync, self-exclusion, zero-token no-op, and revocation (removed=1) delta
  const codexTurn1 = await withMemory({ tool: 'codex', sessionId: 'codex-s1', cwd: proj1, prompt: '작업 시작할게' });
  assert.ok(codexTurn1.wirePrompt.includes('JWT'), 'first turn sees extracted decision');
  codexTurn1.markSeen('codex-s1');

  const codexTurn2Noop = await withMemory({ tool: 'codex', sessionId: 'codex-s1', cwd: proj1, prompt: '다음 파일 보자' });
  assert.equal(codexTurn2Noop.wirePrompt, '다음 파일 보자', 'no changes -> 0 extra tokens');
  assert.equal(codexTurn2Noop.memoryEvent, null);

  // Self-turn must NOT echo back to same session
  let selfExtractCalls = 0;
  configureMemory({ oneShotFn: async () => { selfExtractCalls++; return JSON.stringify({ add: [{ kind: 'state', text: 'Codex own work', tags: 'self' }], update: [], remove: [] }); } });
  recordTurn({
    tool: 'codex', sessionId: 'codex-s1', cwd: proj1, status: 'done',
    prompt: '진행 중 상태 저장 테스트, 앞으로 a.js 구조는 유지',
    events: [{ t: 'tool', name: 'Edit', summary: 'a.js' }, { t: 'text', text: '작업 완료했습니다.' }],
  });
  await flushAllMemory();
  assert.equal(selfExtractCalls, 1, 'self turn actually went through L1 extraction');
  assert.ok(listMemory(proj1).items.some((m) => m.text === 'Codex own work'), 'self turn item was stored');
  const codexTurn3Self = await withMemory({ tool: 'codex', sessionId: 'codex-s1', cwd: proj1, prompt: '계속 진행해' });
  assert.equal(codexTurn3Self.memoryEvent, null, 'own session changes are excluded from delta');

  // Revoke the JWT item -> continuing Codex session MUST receive revocation delta!
  const jwtId = listed.items[0].id;
  await deleteMemoryItem(proj1, jwtId);
  const codexTurn4Revoked = await withMemory({ tool: 'codex', sessionId: 'codex-s1', cwd: proj1, prompt: '인증 이어서 하자' });
  assert.ok(codexTurn4Revoked.wirePrompt.includes('No longer applies / revoked'), 'continuing session notified of revoked memory');
  assert.ok(codexTurn4Revoked.wirePrompt.includes('JWT'), 'revoked item text included');
  codexTurn4Revoked.markSeen('codex-s1');

  // 7. Project move resets mem_seen scope
  await addMemoryItem(proj2, { kind: 'decision', text: 'Project two uses PostgreSQL', pinned: true });
  const movedTurn = await withMemory({ tool: 'codex', sessionId: 'codex-s1', cwd: proj2, prompt: 'DB 뭐 쓰지?' });
  assert.ok(movedTurn.wirePrompt.includes('Project two uses PostgreSQL'), 'moved session receives new project full memory');

  // 8. 4k inline budget + Korean 2-char stem & 2-char acronym Smart Recall
  const oldTarget = await addMemoryItem(proj1, {
    kind: 'gotcha',
    text: '결제 웹훅 검증은 raw body 필요, 포트는 5173 유지, DB는 SQLite 사용',
    tags: '결제 웹훅 포트 DB sqlite stripe',
    pinned: false,
  });
  // Push oldTarget out of top core slice with 28 long filler items
  for (let i = 0; i < 28; i++) {
    await addMemoryItem(proj1, {
      kind: 'decision',
      text: `Filler architectural note number ${i}: keep module boundaries clean and deterministic across builds (${'x'.repeat(110)})`,
      tags: `filler${i}`,
      pinned: false,
    });
  }
  const recallCheck = recallRelevant(proj1, '결제 포트 DB 문제 고쳐줘');
  assert.ok(recallCheck.memories.some((m) => m.id === oldTarget.id), 'Smart Recall matches 2-char Korean stems (결제/포트) and 2-char acronym (DB)');

  const bigTurn = await withMemory({ tool: 'agy', sessionId: null, cwd: proj1, prompt: '결제 포트 DB 점검해줘' });
  const memBlock = bigTurn.wirePrompt.slice(bigTurn.wirePrompt.indexOf('<baton-memory>'));
  assert.ok(memBlock.length <= 4000, `inline block must stay <= 4000 chars (got ${memBlock.length})`);
  assert.ok(memBlock.includes('raw body'), 'Smart Recall surfaces pushed-out relevant older memory inside 4k cap');

  // 9. L2 Auto-Dream consolidation + pinned protection
  const pinnedItem = await addMemoryItem(proj1, { kind: 'feedback', text: '한국어 UI는 항상 해요체를 사용한다', pinned: true });
  const autoDup = await addMemoryItem(proj1, { kind: 'state', text: '임시 완료된 상태', pinned: false });
  configureMemory({
    oneShotFn: async () => JSON.stringify({
      update: [{ id: pinnedItem.id, text: 'MALICIOUS OVERWRITE ATTEMPT' }],
      remove: [pinnedItem.id, autoDup.id],
      add: [],
    }),
  });
  const dreamRes = await runDream(proj1);
  assert.equal(dreamRes.ok, true);
  const afterDream = listMemory(proj1);
  const survivingPin = afterDream.items.find((x) => x.id === pinnedItem.id);
  assert.ok(survivingPin, 'pinned item must survive Dream consolidation');
  assert.equal(survivingPin.text, '한국어 UI는 항상 해요체를 사용한다', 'pinned item text must not be altered by Dream');
  assert.ok(!afterDream.items.some((x) => x.id === autoDup.id), 'non-pinned item removed by Dream');
  assert.ok(afterDream.stats.lastDreamAt > 0, 'lastDreamAt recorded');

  // 10. cleanPrompt (paired + truncated preview fallback) & buildHandoffNote reference mode
  assert.equal(cleanPrompt('사용자 요청\n\n<baton-memory>\nShared project memory\n</baton-memory>'), '사용자 요청');
  assert.equal(cleanPrompt('사용자 요청\n\n<baton-memory>\ntruncated agy preview without closing tag'), '사용자 요청');
  const refNote = await buildHandoffNote(
    { tool: 'claude', id: 'abcdef123456', title: 'Auth work', cwd: proj1, project: proj1, updated: Date.now() },
    [{ role: 'user', text: 'Auth check' }, { role: 'assistant', text: 'Checked auth.' }],
    { budget: 4000, mode: 'reference' },
  );
  assert.ok(refNote.includes('Session log (reference only)'), 'reference mode has neutral header');
  assert.ok(!refNote.includes('You are taking over'), 'reference mode omits takeover directive');

  // Two more items so the manual save below pushes proj1 past the 30-item hard cap
  for (const i of [28, 29]) await addMemoryItem(proj1, { kind: 'decision', text: `Filler architectural note number ${i}: ${'y'.repeat(60)}`, tags: `filler${i}` });

  // 11. Manual session-level save from chat ⋯ menu (AI summarizes conversation automatically)
  const slug = proj1.replace(/[^a-zA-Z0-9]/g, '-');
  const claudeDir = path.join(HOME, '.claude', 'projects', slug);
  fs.mkdirSync(claudeDir, { recursive: true });
  const manualSid = 'manual-save-sess';
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(claudeDir, `${manualSid}.jsonl`), [
    JSON.stringify({ type: 'user', cwd: proj1, timestamp: ts, isSidechain: false, message: { role: 'user', content: '캐시는 Redis 말고 인메모리 LRU로 가자' } }),
    JSON.stringify({ type: 'assistant', cwd: proj1, timestamp: ts, isSidechain: false, message: { role: 'assistant', content: [{ type: 'text', text: '네, 인메모리 LRU 캐시로 구현하겠습니다.' }] } }),
  ].join('\n') + '\n');
  await forceRefresh();
  configureMemory({
    oneShotFn: async ({ prompt }) => {
      assert.ok(prompt.includes('인메모리 LRU'), 'session transcript passed to AI extractor');
      return JSON.stringify({ add: [{ kind: 'decision', text: '캐시는 Redis 대신 인메모리 LRU 사용', tags: 'cache lru redis 캐시' }], update: [], remove: [] });
    },
  });
  const savedManual = await saveSessionToMemory('claude', manualSid);
  assert.equal(savedManual.ok, true);
  assert.equal(savedManual.changed, 1);
  assert.ok(listMemory(proj1).items.some((x) => x.text.includes('인메모리 LRU')), 'manual session save stored extracted memory');
  const afterSave = listMemory(proj1);
  assert.ok(afterSave.items.filter((x) => !x.pinned && x.kind !== 'state').length <= 30, 'manual save also holds the hard cap');
  assert.ok(afterSave.archived.length >= 1, 'manual save archived the overflow');

  // 12. Project-level OFF & Global OFF
  patchProjectMeta(proj1, { memory_off: 1 });
  assert.equal(isMemoryEnabled(proj1), false);
  await assert.rejects(() => saveSessionToMemory('claude', manualSid), { code: 'DISABLED' }, 'manual save respects project memory_off');
  const offProj = await withMemory({ tool: 'codex', sessionId: null, cwd: proj1, prompt: '안녕하세요' });
  assert.equal(offProj.wirePrompt, '안녕하세요');
  assert.equal(offProj.memoryEvent, null);

  patchProjectMeta(proj1, { memory_off: 0 });
  updateSettings({ sharedMemory: false });
  assert.equal(isMemoryEnabled(proj1), false);
  const offGlobal = await withMemory({ tool: 'codex', sessionId: null, cwd: proj1, prompt: '안녕하세요' });
  assert.equal(offGlobal.wirePrompt, '안녕하세요');
  assert.equal(offGlobal.memoryEvent, null);
  updateSettings({ sharedMemory: true });

  // 13. Tiers & limits (#140)
  // 13a. User feedback is injected ahead of 29 newer decisions
  const fb = await addMemoryItem(proj3, { kind: 'feedback', text: 'UI에는 이모지 대신 SVG 라인 아이콘을 쓴다', tags: 'emoji icon ui' });
  age(fb.id, 3);
  const refund = await addMemoryItem(proj3, { kind: 'decision', text: '결제 환불은 웹훅 재시도 큐로 처리한다', tags: '결제 환불 웹훅 재시도' });
  age(refund.id, 60);
  const fillers = [];
  for (let i = 0; i < 29; i++) {
    fillers.push(await addMemoryItem(proj3, { kind: 'decision', text: `Module boundary note ${i}: keep builds deterministic (${'z'.repeat(120)})`, tags: `boundary${i}` }));
  }
  const t1 = await withMemory({ tool: 'codex', sessionId: 'codex-t1', cwd: proj3, prompt: '버튼 하나 추가해줘' });
  const t1Block = t1.wirePrompt.slice(t1.wirePrompt.indexOf('<baton-memory>'));
  assert.ok(t1Block.length <= 4000, `inline block stays <= 4000 chars (got ${t1Block.length})`);
  assert.ok(t1Block.includes('SVG 라인 아이콘'), 'older user feedback is injected despite 29 newer decisions');
  assert.ok(t1Block.indexOf('User preferences & conventions') < t1Block.indexOf('Decisions & gotchas'), 'feedback comes before decisions');
  t1.markSeen('codex-t1');

  // 13b. The code holds the hard cap: 30 decisions + 1 feedback -> the lowest-value decision is archived
  assert.equal(await enforceMemoryLimits(proj3), 1, 'one item over the cap archived');
  assert.equal(row(refund.id).tier, 'archived', 'the oldest decision goes first');
  assert.equal(row(fb.id).tier, 'active', 'feedback outranks decisions');
  assert.equal(row(refund.id).removed, 0, 'archiving does not delete');

  // 13c. Archived: no "revoked" delta, hidden from the mirror and default injection, recalled on a strong match
  const t2 = await withMemory({ tool: 'codex', sessionId: 'codex-t1', cwd: proj3, prompt: '다음 진행해' });
  assert.equal(t2.memoryEvent, null, 'archiving sends nothing to a running session');
  const mirror = fs.readFileSync(path.join(proj3, '.baton', 'memory.md'), 'utf8');
  assert.ok(!mirror.includes('웹훅 재시도 큐') && mirror.includes('Archived: 1'), 'mirror lists only active items plus the archived count');
  const fresh = await withMemory({ tool: 'agy', sessionId: null, cwd: proj3, prompt: '안녕' });
  assert.ok(!fresh.wirePrompt.includes('웹훅 재시도 큐'), 'archived item is not injected by default');
  const recalledArchived = await withMemory({ tool: 'agy', sessionId: null, cwd: proj3, prompt: '결제 환불 웹훅 재시도 다시 보자' });
  assert.ok(recalledArchived.wirePrompt.includes('웹훅 재시도 큐'), 'archived item is recalled on a strong match');
  const listed3 = listMemory(proj3);
  assert.ok(!listed3.items.some((x) => x.id === refund.id) && listed3.archived.some((x) => x.id === refund.id), 'list separates archived items');

  // 13d. Restoring announces the item again; archiving it by hand stays silent
  await updateMemoryItem(proj3, refund.id, { archived: false });
  assert.equal(row(refund.id).tier, 'active', 'restored');
  const t3 = await withMemory({ tool: 'codex', sessionId: 'codex-t1', cwd: proj3, prompt: '계속' });
  assert.ok(t3.wirePrompt.includes('New / updated') && t3.wirePrompt.includes('웹훅 재시도 큐'), 'restored item reaches the running session');
  t3.markSeen('codex-t1');
  await updateMemoryItem(proj3, refund.id, { archived: true });
  const t4 = await withMemory({ tool: 'codex', sessionId: 'codex-t1', cwd: proj3, prompt: '계속' });
  assert.equal(t4.memoryEvent, null, 'manual archive is not a revocation');

  // 13e. State: linked open issue keeps it, closed issue retires it, otherwise 14 days without updates
  configureMemory({ issueStateFn: async (_p, n) => (n === 501 ? 'open' : n === 502 ? 'closed' : null) });
  const sOld = await addMemoryItem(proj3, { kind: 'state', text: '배포 스크립트 정리 중' });
  const sOpen = await addMemoryItem(proj3, { kind: 'state', text: '#501 사용자 결정 대기: 폴더 위치' });
  const sClosed = await addMemoryItem(proj3, { kind: 'state', text: '#502 리뷰 반영 중' });
  const sNew = await addMemoryItem(proj3, { kind: 'state', text: '로그 화면 다듬는 중' });
  age(sOld.id, 20); age(sOpen.id, 20);
  await enforceMemoryLimits(proj3);
  assert.equal(row(sOld.id).tier, 'archived', 'stale state without an issue archived after 14 days');
  assert.equal(row(sOpen.id).tier, 'active', 'state linked to an open issue kept past 14 days');
  assert.equal(row(sClosed.id).tier, 'archived', 'state linked to a closed issue archived right away');
  assert.equal(row(sNew.id).tier, 'active', 'fresh state kept');
  for (let i = 0; i < 5; i++) await addMemoryItem(proj3, { kind: 'state', text: `작업 ${i} 진행 중` });
  await enforceMemoryLimits(proj3);
  assert.ok(listMemory(proj3).items.filter((x) => x.kind === 'state').length <= 5, 'at most 5 active state items');
  configureMemory({ issueStateFn: async () => null });

  // 13f. Extraction keeps at most 2 adds; over the size limit Dream runs early (30 min, not 6h), once
  db.prepare('UPDATE project_memory_state SET last_dream_at = ?, extractions_since_dream = 0 WHERE project = ?').run(Date.now() - 40 * 60_000, proj3);
  let extractCalls = 0, dreamCalls = 0, dreamPrompt = '', limitHints = 0;
  configureMemory({
    oneShotFn: async ({ prompt }) => {
      if (prompt.includes('memory consolidation')) {
        dreamCalls++;
        dreamPrompt = prompt;
        return JSON.stringify({ update: [], remove: [], archive: fillers.slice(0, 2).map((f) => f.id), add: [] });
      }
      extractCalls++;
      if (prompt.includes('at its size limit')) limitHints++;
      return JSON.stringify({
        add: [
          { kind: 'decision', text: '결제 환불은 웹훅 재시도 큐로 처리한다', tags: '결제 환불' },
          { kind: 'decision', text: '캐시 키에는 사용자 id를 넣는다', tags: 'cache' },
          { kind: 'gotcha', text: '세 번째 추가는 버려져야 한다', tags: 'x' },
          { kind: 'gotcha', text: '네 번째 추가도 버려져야 한다', tags: 'y' },
        ],
        update: [],
        remove: [],
      });
    },
  });
  recordTurn({ tool: 'claude', sessionId: 'claude-t5', cwd: proj3, status: 'done', prompt: '캐시 키 규칙은 앞으로 이렇게 하자', events: [{ t: 'text', text: '캐시 키에 사용자 id를 넣기로 결정했습니다.' }] });
  await flushAllMemory();
  assert.equal(extractCalls, 1);
  assert.equal(limitHints, 1, 'extraction is told memory is full');
  assert.equal(row(refund.id).tier, 'active', 're-adding an archived item brings it back');
  assert.equal(row(refund.id).source_key, 'claude:claude-t5', 'the restoring session becomes the source (no echo in its own delta)');
  const texts3 = listMemory(proj3).items.map((x) => x.text);
  assert.ok(texts3.includes('캐시 키에는 사용자 id를 넣는다'), 'second add stored');
  assert.ok(!texts3.some((x) => x.includes('버려져야')), 'adds beyond 2 per extraction dropped');
  assert.equal(dreamCalls, 1, 'Dream ran 40 min after the last one because memory is over the limit');
  assert.ok(dreamPrompt.includes('"archive"'), 'Dream is offered the archive op');
  assert.ok(fillers.slice(0, 2).every((f) => row(f.id).tier === 'archived'), 'Dream archive op applied');
  recordTurn({ tool: 'claude', sessionId: 'claude-t5', cwd: proj3, status: 'done', prompt: '캐시 만료 규칙은 앞으로 10분으로 하자', events: [{ t: 'text', text: '캐시 만료를 10분으로 결정했습니다.' }] });
  await flushAllMemory();
  assert.equal(extractCalls, 2, 'second extraction ran');
  assert.equal(dreamCalls, 1, 'Dream does not rerun within 30 minutes');
  assert.ok(listMemory(proj3).items.filter((x) => !x.pinned && x.kind !== 'state').length <= 30, 'hard cap still held without Dream');

  // 14. Review fixes on PR #141
  // 14a. Recall lines cut by the recall budget are not counted as delivered: they still reach later sections
  const settle = [];
  for (let i = 0; i < 4; i++) {
    settle.push(await addMemoryItem(proj4, { kind: 'decision', text: `정산 배치 규칙 ${i}번: ${'정산 배치는 야간에만 돌리고 실패하면 다음 날 재시도한다. '.repeat(10)}`.slice(0, 380), tags: '정산 배치 재시도' }));
  }
  const settleTurn = await withMemory({ tool: 'agy', sessionId: 'agy-r1', cwd: proj4, prompt: '정산 배치 재시도 점검해줘' });
  const recallPart = settleTurn.wirePrompt.split('## Relevant past context')[1]?.split('\n## ')[0] || '';
  const recalledHere = settle.filter((m) => recallPart.includes(`규칙 ${settle.indexOf(m)}번`)).length;
  assert.ok(recalledHere >= 1 && recalledHere < 4, `recall budget cut some lines (kept ${recalledHere})`);
  assert.ok(settle.every((m, i) => settleTurn.wirePrompt.includes(`정산 배치 규칙 ${i}번`)), 'lines cut from recall still appear in a later section');

  // 14b. Within the 5-state cap, a state linked to an open issue beats newer unlinked ones
  configureMemory({ issueStateFn: async (_p, n) => (n === 777 ? 'open' : null) });
  const linked = await addMemoryItem(proj4, { kind: 'state', text: '#777 사용자 결정 대기' });
  age(linked.id, 3);
  for (let i = 0; i < 5; i++) await addMemoryItem(proj4, { kind: 'state', text: `새 작업 ${i} 진행 중` });
  await enforceMemoryLimits(proj4);
  assert.equal(row(linked.id).tier, 'active', 'open-issue state keeps its slot under the cap');
  assert.equal(listMemory(proj4).items.filter((x) => x.kind === 'state').length, 5, 'still at most 5 states');
  configureMemory({ issueStateFn: async () => null });

  console.log('memory-check: OK');
} finally {
  fs.rmSync(tmpBase, { recursive: true, force: true });
  // The manual-save step writes a fake Claude transcript under ~/.claude/projects. When this script is
  // run on its own (not via check.mjs) that is the real HOME, and a live Baton would watch it.
  const claudeProjects = path.join(HOME, '.claude', 'projects');
  const fixtureSlug = tmpBase.replace(/[^a-zA-Z0-9]/g, '-');
  for (const d of fs.existsSync(claudeProjects) ? fs.readdirSync(claudeProjects) : []) {
    if (d.startsWith(fixtureSlug)) fs.rmSync(path.join(claudeProjects, d), { recursive: true, force: true });
  }
}
