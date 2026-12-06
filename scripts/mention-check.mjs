// Regression checks for the composer's @ picker file list (server/mention.js).
// Run from the repository root: node scripts/mention-check.mjs
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { selfIsolate } from './lib-test-home.mjs';

selfIsolate(import.meta.url);
const { mentionFiles } = await import('../server/mention.js');
const { pickableSkills, invalidateSkills } = await import('../server/skills.js');
const { CODEX_HOME } = await import('../server/env.js');
const { readClaude } = await import('../server/sources/claude.js');

const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'baton-mention-'));
const w = async (rel, text = 'x') => { await fsp.mkdir(path.dirname(path.join(tmp, rel)), { recursive: true }); await fsp.writeFile(path.join(tmp, rel), text); };
try {
  const outside = await fsp.mkdtemp(path.join(os.tmpdir(), 'baton-outside-'));
  await fsp.writeFile(path.join(outside, 'secret.txt'), 'x');

  // plain folder: bounded walk
  const plain = path.join(tmp, 'plain');
  await w('plain/src/app.js'); await w('plain/한글 폴더/메모.md'); await w('plain/node_modules/pkg/index.js'); await w('plain/.hidden/x.js'); await w('plain/README.md');
  await fsp.symlink(outside, path.join(plain, 'link'));
  let r = await mentionFiles(plain);
  assert(r.files.includes('src/app.js') && r.files.includes('한글 폴더/메모.md') && r.files.includes('README.md'));
  assert(!r.files.some((f) => f.startsWith('node_modules/') || f.startsWith('.hidden/')), 'skips heavy and hidden dirs');
  assert(!r.files.some((f) => f.includes('secret.txt')), 'never follows symlinked dirs');
  assert.deepEqual(r.dirs, ['src/', '한글 폴더/']);

  // git repo: .gitignore respected, untracked files included, paths relative to a sub-folder cwd
  const repo = path.join(tmp, 'repo');
  await w('repo/.gitignore', 'ignored/\n*.log\n'); await w('repo/a/b/c.js'); await w('repo/ignored/x.js'); await w('repo/debug.log'); await w('repo/new.txt');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'add', '.gitignore', 'a']);
  r = await mentionFiles(repo);
  assert(r.files.includes('a/b/c.js') && r.files.includes('new.txt'));
  assert(!r.files.some((f) => f.startsWith('ignored/') || f.endsWith('.log')), 'respects .gitignore');
  assert.deepEqual(r.dirs, ['a/', 'a/b/']);
  r = await mentionFiles(path.join(repo, 'a'));
  assert.deepEqual(r.files, ['b/c.js'], 'relative to the chat folder');

  // the /api/mention route: home boundary, missing folders, home itself, session folder lookup
  const src = fs.readFileSync('server/index.js', 'utf8');
  const routes = new Map();
  const sessions = { s1: { cwd: repo }, gone: { cwd: path.join(tmp, 'deleted'), project: plain } };
  const ctx = vm.createContext({ fs, fsp, path, HOME: tmp, tr: (x) => x, store: { getSettings: () => ({}) }, TOOL_IDS: ['claude', 'codex'],
    mentionFiles, pickableSkills: async (tool, cwd) => ({ skills: [{ name: `${tool}-skill`, cwd }], others: [] }), mcpForPicker: (tool) => [{ name: `${tool}-mcp` }], projectRoot: (c) => c,
    findSession: async (tool, id) => sessions[id] || null, route: (m, p, f) => routes.set(`${m} ${p}`, f),
    // worktrees.js sessionFolder() for sessions outside a work area (work areas: scripts/worktree-check.mjs)
    sessionFolder: (s, fallback) => (s.cwd && fs.existsSync(s.cwd) ? s.cwd : (s.project || fallback)) });
  vm.runInContext(src.slice(src.indexOf('function resolveCwd('), src.indexOf('const VERSION =')), ctx);
  vm.runInContext(src.slice(src.indexOf("route('GET', '/api/mention'"), src.indexOf("route('GET', '/api/dirs',")), ctx);
  const get = (qs) => routes.get('GET /api/mention')({}, new URL(`http://test/?${new URLSearchParams(qs)}`));
  r = await get({ tool: 'claude', cwd: plain });
  assert(r.files.includes('src/app.js') && r.skills[0].name === 'claude-skill' && r.mcp[0].name === 'claude-mcp');
  assert.equal((await get({ tool: 'nope', cwd: plain }))[0], 400);
  r = await get({ tool: 'claude', cwd: path.join(plain, 'missing') });
  assert.deepEqual([r.files.length, r.skills.length], [0, 0], 'folder not created yet -> empty');
  r = await get({ tool: 'claude', cwd: path.join(plain, 'link') });
  assert(!r.files?.length, 'symlink out of home -> nothing');
  r = await get({ tool: 'claude', cwd: tmp + '-sibling' });
  assert(!r.files?.length, 'outside home -> nothing');
  r = await get({ tool: 'codex', cwd: '~' });
  assert.equal(r.files.length, 0); assert(r.truncated); assert.equal(r.skills[0].name, 'codex-skill');
  r = await get({ tool: 'claude', session: 's1' });
  assert(r.files.includes('a/b/c.js'), 'session -> its own folder');
  r = await get({ tool: 'claude', session: 'gone' });
  assert(r.files.includes('src/app.js'), 'deleted session folder -> project, like /api/run');
  assert.equal((await get({ tool: 'claude', session: 'nope' }))[0], 404);

  // project skills from the session folder and every parent (monorepo sub-folders), other CLIs' project skills as "others"
  const skill = (rel, name, desc = 'd') => w(`${rel}/${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${desc}\n---\n`);
  await skill('mono/.claude/skills', 'root-skill'); await skill('mono/apps/web/.claude/skills', 'web-skill'); await skill('mono/apps/web/.agents/skills', 'codex-only');
  const deep = path.join(tmp, 'mono', 'apps', 'web', 'src');
  await fsp.mkdir(deep, { recursive: true });
  const sk = await pickableSkills('claude', deep, path.join(tmp, 'mono'));
  assert(['root-skill', 'web-skill'].every((n) => sk.skills.some((x) => x.name === n)), 'nested project skills');
  assert(sk.others.some((x) => x.name === 'codex-only' && x.from === 'codex'), 'other CLI project skill offered');
  const cx = await pickableSkills('codex', deep, path.join(tmp, 'mono'));
  assert(cx.skills.some((x) => x.name === 'codex-only') && cx.others.some((x) => x.name === 'web-skill' && x.from === 'claude'));

  // Codex plugin cache skills, builtin scope, and scope-priority ordering (project > global > plugin > builtin)
  const writeSkillAt = async (dir, name, desc = 'd') => {
    const file = path.join(dir, name, 'SKILL.md');
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, `---\nname: ${name}\ndescription: ${desc}\n---\n`);
  };
  await writeSkillAt(path.join(CODEX_HOME, 'skills', '.system'), 'aaa-builtin', 'built in');
  // real layout: cache/<marketplace>/<plugin>/<version>/skills/<skill>; an older version folder lingers after an update
  await writeSkillAt(path.join(CODEX_HOME, 'plugins', 'cache', 'mkt', 'demo', '1.2.10', 'skills'), 'bbb-plugin', 'from plugin');
  await writeSkillAt(path.join(CODEX_HOME, 'plugins', 'cache', 'mkt', 'demo', '1.2.9', 'skills'), 'bbb-plugin', 'old version');
  await writeSkillAt(path.join(CODEX_HOME, 'plugins', 'cache', 'mkt', 'demo', '1.2.9', 'skills'), 'gone-in-new', 'old only');
  await writeSkillAt(path.join(CODEX_HOME, 'skills'), 'bbb-plugin', 'global skill sharing the plugin skill name');
  await writeSkillAt(path.join(CODEX_HOME, 'skills'), 'ccc-global', 'global skill');
  await writeSkillAt(path.join(CODEX_HOME, 'skills'), 'codex-only', 'global shadow');
  invalidateSkills();
  const cxOrder = await pickableSkills('codex', deep, path.join(tmp, 'mono'));
  const cxByName = new Map(cxOrder.skills.map((x, i) => [x.name, { ...x, i }]));
  assert.equal(cxByName.get('codex-only')?.scope, 'project', 'project skill overrides same-name global skill');
  assert.equal(cxByName.get('codex-only')?.description, 'd');
  assert.equal(cxByName.get('ccc-global')?.scope, 'global');
  assert.equal(cxByName.get('demo:bbb-plugin')?.scope, 'plugin', 'codex plugin cache skills included under <plugin>:<skill>');
  assert.equal(cxByName.get('demo:bbb-plugin')?.description, 'from plugin', 'newest plugin version wins');
  assert(!cxByName.has('demo:gone-in-new') && !cxByName.has('gone-in-new'), 'older plugin version folders are ignored');
  assert.equal(cxByName.get('bbb-plugin')?.scope, 'global', 'a global skill with the same bare name does not hide the plugin skill');
  assert.equal(cxByName.get('aaa-builtin')?.scope, 'builtin', 'builtin skills tagged builtin');
  assert(
    cxByName.get('codex-only').i < cxByName.get('ccc-global').i
    && cxByName.get('ccc-global').i < cxByName.get('demo:bbb-plugin').i
    && cxByName.get('demo:bbb-plugin').i < cxByName.get('aaa-builtin').i,
    'skills ordered project -> global -> plugin -> builtin',
  );

  // Frontend @ picker pure helpers (public/app.js): inline insertion, category tabs, show-all, description search
  const appSrc = fs.readFileSync('public/app.js', 'utf8');
  const tFn = (k, vars = {}) => k.replace(/\{(\w+)\}/g, (_, n) => vars[n] ?? '');
  const uiCtx = vm.createContext({ t: tFn });
  const startMark = appSrc.indexOf('const MENTION_CACHE = new Map();');
  const endMark = appSrc.indexOf('function wireMention(');
  assert(startMark > 0 && endMark > startMark, 'mention helpers found in public/app.js');
  vm.runInContext(appSrc.slice(startMark, endMark) + '\nthis.__exports = { mentionScore, mentionText, applyMentionInsert, buildMentionView };', uiCtx);
  const { mentionScore, applyMentionInsert, buildMentionView } = uiCtx.__exports;

  // Inline cursor insertion (no forced prepend to top)
  {
    const v = '이거 수정하고 @git 로 올려줘';
    const tok = { start: v.indexOf('@git'), end: v.indexOf('@git') + 4, q: 'git' };
    const out = applyMentionInsert(v, tok, 'claude', { kind: 'mcp', x: { name: 'github' } });
    assert.equal(out.value, '이거 수정하고 「github」 MCP 로 올려줘');
    assert.equal(out.value.slice(out.caret), '로 올려줘');
  }
  {
    const v = '첫 줄\n둘째 줄에서 @rev 확인해줘';
    const tok = { start: v.indexOf('@rev'), end: v.indexOf('@rev') + 4, q: 'rev' };
    const out = applyMentionInsert(v, tok, 'claude', { kind: 'skill', x: { name: 'review' } });
    assert.equal(out.value, '첫 줄\n둘째 줄에서 「review」 스킬 확인해줘');
    assert.equal(out.value.slice(out.caret), '확인해줘');
  }
  {
    const v = '@rev PR 봐줘';
    const tok = { start: 0, end: 4, q: 'rev' };
    const out = applyMentionInsert(v, tok, 'claude', { kind: 'skill', x: { name: 'review' } });
    assert.equal(out.value, '/review PR 봐줘', 'Claude start-of-prompt keeps /skill');
    assert.equal(out.value.slice(out.caret), 'PR 봐줘');
  }
  {
    // Claude stores the skill invocation and its arguments in separate tags in the saved transcript.
    const v = '@rev PR 봐줘\n테스트 결과도 확인해줘';
    const { value } = applyMentionInsert(v, { start: 0, end: 4, q: 'rev' }, 'claude', { kind: 'skill', x: { name: 'review' } });
    const saved = [
      `<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>${value.slice('/review '.length)}\n\n<baton-memory>injected notes</baton-memory>\n\n<baton-workspace>workspace instructions</baton-workspace></command-args>`,
      '<command-message>review</command-message>\n<command-name>/review</command-name>',
      '「github」 MCP로 PR 봐줘',
    ];
    await w('claude.jsonl', saved.map((text) => JSON.stringify({ type: 'user', message: { content: text } })).join('\n'));
    const messages = await readClaude(path.join(tmp, 'claude.jsonl'));
    assert.deepEqual(messages.map(({ role, text }) => ({ role, text })), [
      { role: 'user', text: value },
      { role: 'user', text: '/review' },
      { role: 'user', text: saved[2] },
    ], 'reloaded chats preserve skill arguments and plain MCP mentions');
  }
  {
    const v = '이 PR을 @rev 로 점검해줘';
    const tok = { start: v.indexOf('@rev'), end: v.indexOf('@rev') + 4, q: 'rev' };
    const out = applyMentionInsert(v, tok, 'codex', { kind: 'skill', x: { name: 'review' } });
    assert.equal(out.value, '이 PR을 $review 로 점검해줘', 'Codex $skill inserts inline');
    const plug = applyMentionInsert(v, tok, 'codex', { kind: 'skill', x: { name: 'pages:write-page' } });
    assert.equal(plug.value, '이 PR을 $pages:write-page 로 점검해줘', 'Codex plugin skill keeps its <plugin>:<skill> name');
  }
  {
    const v = '이건 @oth 참고';
    const tok = { start: v.indexOf('@oth'), end: v.indexOf('@oth') + 4, q: 'oth' };
    const out = applyMentionInsert(v, tok, 'claude', { kind: 'other', x: { name: 'other', path: '~/.codex/skills/other/SKILL.md' } });
    assert.equal(out.value, '이건 `~/.codex/skills/other/SKILL.md` 스킬 참고');
  }
  {
    const v = '여기 @한글';
    const tok = { start: v.indexOf('@한글'), end: v.length, q: '한글' };
    const out = applyMentionInsert(v, tok, 'claude', { kind: 'dir', x: '한글 폴더/' });
    assert.equal(out.value, '여기 @"한글 폴더/" ');
  }

  // Category tabs, full skill/MCP listing, show-all rows, and description search
  const richData = {
    skills: Array.from({ length: 10 }, (_, i) => ({
      name: i === 7 ? 'release-helper' : `skill-${String(i).padStart(2, '0')}`,
      description: i === 7 ? '안전하게 배포 체크를 진행합니다' : `desc ${i}`,
      scope: i < 2 ? 'project' : 'global',
    })),
    others: Array.from({ length: 3 }, (_, i) => ({ name: `other-${i}`, description: `other desc ${i}`, from: 'codex', path: `~/.codex/skills/other-${i}/SKILL.md` })),
    mcp: Array.from({ length: 6 }, (_, i) => ({ name: `mcp-${i}` })),
    dirs: ['a/', 'b/', 'a/sub/'],
    files: Array.from({ length: 10 }, (_, i) => `f${i}.js`),
    truncated: false,
  };
  const toPlain = (x) => JSON.parse(JSON.stringify(x));
  const allView = buildMentionView(richData, '', 'all');
  assert.deepEqual(toPlain(allView.tabs.map((x) => [x.id, x.count])), [['all', null], ['skill', 13], ['mcp', 6], ['file', 12]]);
  const moreTabs = toPlain(allView.rows.filter((r) => r.kind === 'more').map((r) => r.action.tab));
  assert.deepEqual(moreTabs, ['skill', 'mcp', 'file'], 'all tab exposes show-all rows for overflow categories');

  const skillView = buildMentionView(richData, '', 'skill');
  assert.equal(skillView.rows.filter((r) => r.kind === 'skill').length, 10, 'skill tab lists every own skill');
  assert.equal(skillView.rows.filter((r) => r.kind === 'other').length, 3, 'skill tab lists every other-CLI skill');
  assert.deepEqual(toPlain(skillView.rows.filter((r) => r.sec).map((r) => r.sec)), ['이 도구 스킬', '다른 도구 스킬']);

  const mcpView = buildMentionView(richData, '', 'mcp');
  assert.equal(mcpView.rows.filter((r) => r.kind === 'mcp').length, 6, 'mcp tab lists every MCP server');

  assert.equal(mentionScore('release-helper', '배포', '안전하게 배포 체크를 진행합니다'), 4, 'description substring match');
  const descSearch = buildMentionView(richData, '배포', 'all');
  assert(descSearch.rows.some((r) => r.kind === 'skill' && r.x.name === 'release-helper'), 'query matches skill description');

  const onlySkills = buildMentionView({ skills: richData.skills, others: [], mcp: [], dirs: [], files: [], truncated: false }, '', 'all');
  assert.equal(onlySkills.tabs.length, 0, 'hides redundant tab bar when only one category exists');
  assert.equal(onlySkills.rows.filter((r) => r.kind === 'skill').length, 10, 'shows all skills directly in single-category mode');

  // Routines category inside @ mention (when provided)
  const withRoutines = {
    ...richData,
    routines: [
      { id: 'r1', name: 'Jira MCP 리포트', description: '이슈 조사 후 리포트 업로드', steps: [] },
      { id: 'r2', name: 'PR 교차 리뷰', description: '다른 AI가 리뷰 댓글 작성', steps: [] },
    ],
  };
  const rtAll = buildMentionView(withRoutines, '', 'all');
  assert.equal(rtAll.tabs[1]?.id, 'routine');
  assert.equal(rtAll.tabs[1]?.count, 2);
  const rtOnly = buildMentionView(withRoutines, '', 'routine');
  assert.equal(rtOnly.rows.filter((r) => r.kind === 'routine').length, 2);
  const rtSearch = buildMentionView(withRoutines, '리포트', 'all');
  assert(rtSearch.rows.some((r) => r.kind === 'routine' && r.x.id === 'r1'), 'query matches routine name/description');

  await fsp.rm(outside, { recursive: true, force: true });
  console.log('PASS: bounded walk, hidden/heavy dir skipping, symlink boundary, Unicode/spaces, .gitignore, untracked files, sub-folder paths, /api/mention home boundary, missing folders, home itself, session folders, nested project skills, other CLIs\' skills, MCP, Codex plugin/builtin scope ordering, inline cursor insertion, category tabs, full skill/MCP listing, description search');
} finally { await fsp.rm(tmp, { recursive: true, force: true }); }
