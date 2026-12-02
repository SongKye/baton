// Regression checks for directory browsing and default-folder settings.
// Run from the repository root: node scripts/folder-check.mjs
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
const source = fs.readFileSync('server/index.js', 'utf8');
const home = await fsp.mkdtemp(path.join(os.tmpdir(), 'baton-browser-'));
let settings = { defaultCwd: '', workspaceRoots: ['~/workspace'] };
let readdirCalls = 0;
const countedFsp = {
  ...fsp,
  readdir: (...args) => { readdirCalls++; return fsp.readdir(...args); },
};
const realDir = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const sameDir = (a, b) => Boolean(a && b) && realDir(a) === realDir(b);
const isInside = (p, base) => { const rel = path.relative(base, p); return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel)); };
let mockProjects = [];
const routes = new Map();
const ctx = vm.createContext({
  fs, fsp: countedFsp, path, IS_WIN: false, HOME: home, tr: (x) => x,
  shortHome: (p) => (p === home ? '~' : p.replace(home + path.sep, '~/')),
  store: { getSettings: () => settings, updateSettings: (p) => (settings = { ...settings, ...p }) },
  body: async (r) => r,
  route: (m, p, f) => routes.set(m + ' ' + p, f),
  projectsList: async () => mockProjects,
  allWorkspaces: () => [],
  workspacesOf: () => [],
  isGone: () => false,
  realDir, sameDir, isInside,
});
vm.runInContext(source.slice(source.indexOf('function resolveCwd('), source.indexOf('const VERSION =')), ctx);
vm.runInContext(source.slice(source.indexOf("route('GET', '/api/projects',"), source.indexOf("\n});", source.indexOf("route('GET', '/api/projects',")) + 4), ctx);
vm.runInContext(source.slice(source.indexOf("route('GET', '/api/dirs/browse'"), source.indexOf("\n});", source.indexOf("route('GET', '/api/dirs/browse'")) + 4), ctx);
vm.runInContext(source.slice(source.indexOf("route('GET', '/api/dirs',"), source.indexOf("\n});", source.indexOf("route('GET', '/api/dirs',")) + 4), ctx);
vm.runInContext(source.slice(source.indexOf("route('POST', '/api/settings'"), source.indexOf("\n});", source.indexOf("route('POST', '/api/settings'")) + 4), ctx);
const listProjects = () => routes.get('GET /api/projects')({}, new URL('http://test/api/projects'));
const browse = (p) => routes.get('GET /api/dirs/browse')({}, new URL('http://test/?path=' + encodeURIComponent(p)));
const dirs = (q = '') => routes.get('GET /api/dirs')({}, new URL('http://test/?q=' + encodeURIComponent(q)));
try {
  assert.equal(vm.runInContext('defaultCwd()',ctx),'~');
  await fsp.writeFile(path.join(home,'workspace'),'not a directory');
  assert.equal(vm.runInContext('defaultCwd()',ctx),'~');
  await fsp.unlink(path.join(home,'workspace'));
  await fsp.mkdir(path.join(home,'workspace'));
  await fsp.mkdir(path.join(home,'workspace','한글 space'));
  await fsp.mkdir(path.join(home,'.hidden'));
  await fsp.writeFile(path.join(home,'file.txt'),'file');
  await fsp.symlink(os.tmpdir(),path.join(home,'outside'));
  assert.equal(vm.runInContext('defaultCwd()',ctx),'~/workspace');
  let r=await browse('~'); assert.equal(r.parent,null);
  assert(r.items.some(x=>x.name==='.hidden' && x.hidden));
  assert(!r.items.some(x=>['file.txt','outside'].includes(x.name)));
  r=await browse('~/workspace'); assert.equal(r.parent,'~'); assert.equal(r.items[0].name,'한글 space');
  assert.equal((await browse('~/workspace/한글 space')).items.length,0);
  assert.equal((await browse('~/missing'))[0],400);
  assert.equal((await browse('~/missing'))[1].code,'ENOENT');
  assert.equal((await browse(home+'-sibling'))[0],400);
  assert.equal((await browse('~/outside'))[0],403);
  const save=routes.get('POST /api/settings');
  assert.equal((await save({defaultCwd:'~/workspace/한글 space'})).defaultCwd,'~/workspace/한글 space');
  assert.equal(vm.runInContext('defaultCwd()',ctx),'~/workspace/한글 space');
  for(const p of ['~/missing','~/file.txt','~/outside',123,null]) assert.equal((await save({defaultCwd:p}))[0],400);

  // /api/dirs BFS, system-folder skip, home-internal symlink inclusion, cycle safety, and readdir cap
  settings = { defaultCwd: '~', workspaceRoots: [] };
  await fsp.mkdir(path.join(home, 'Applications'));
  for (let i = 0; i < 70; i++) await fsp.mkdir(path.join(home, 'Applications', `app-${String(i).padStart(2, '0')}`));
  await fsp.mkdir(path.join(home, 'aaa-many'));
  for (let i = 0; i < 70; i++) await fsp.mkdir(path.join(home, 'aaa-many', `sub-${String(i).padStart(2, '0')}`));
  await fsp.mkdir(path.join(home, 'z-demo'));
  await fsp.mkdir(path.join(home, 'z-demo', 'nested-1', 'nested-2'), { recursive: true });
  await fsp.symlink(path.join(home, 'z-demo'), path.join(home, 'z-link'));
  await fsp.symlink(home, path.join(home, 'z-demo', 'loop-home'));
  readdirCalls = 0;
  const d1 = await dirs();
  assert(d1.items.some((x) => x.path === '~/z-demo'), 'direct home child z-demo must not be starved by earlier deep subtrees');
  assert(!d1.items.some((x) => x.path.startsWith('~/Applications')), 'OS non-dev folder Applications under ~ should be skipped');
  assert(!d1.items.some((x) => x.path === '~/outside'), 'symlink outside home must be excluded');
  assert(readdirCalls <= 300, `readdir cap exceeded: ${readdirCalls}`);

  // Home symlink policy: POSIX allows home-internal symlinks under ~; Windows skips home junctions at all depths (depth 0 & 1)
  await fsp.mkdir(path.join(home, 'Library', 'target-inside'), { recursive: true });
  await fsp.mkdir(path.join(home, 'Documents'), { recursive: true });
  await fsp.symlink(path.join(home, 'Library', 'target-inside'), path.join(home, 'home-junction'));
  await fsp.symlink(path.join(home, 'Library', 'target-inside'), path.join(home, 'Documents', 'My Music'));
  await fsp.symlink(path.join(home, 'Library', 'target-inside'), path.join(home, 'workspace', 'ws-link'));
  await fsp.symlink(os.tmpdir(), path.join(home, 'workspace', 'ws-outside'));
  ctx.IS_WIN = false;
  const dPosixLink = await dirs('home-junction');
  assert(dPosixLink.items.some((x) => x.path === '~/home-junction'), 'POSIX home-internal symlink under ~ should be discoverable');
  ctx.IS_WIN = true;
  const dWinDepth0 = await dirs('home-junction');
  assert(!dWinDepth0.items.some((x) => x.path === '~/home-junction'), 'Windows depth-0 symlink under ~ should be skipped');
  const dWinDepth1 = await dirs('my music');
  assert(!dWinDepth1.items.some((x) => x.path === '~/Documents/My Music'), 'Windows depth-1 junction under ~/Documents should be skipped');
  ctx.IS_WIN = false;

  // Query matching only the absolute HOME path prefix (not ~/... relative path) must not match every folder
  const dHomePrefix = await dirs(path.basename(home));
  assert.equal(dHomePrefix.items.length, 0, 'search should match short ~/... path rather than absolute HOME prefix');

  // Search query across a large home tree must still respect the readdir cap and home depth limit (depth <= 1)
  readdirCalls = 0;
  const dMiss = await dirs('no-such-folder-xyz');
  assert.equal(dMiss.items.length, 0);
  assert(readdirCalls <= 300, `search readdir cap exceeded: ${readdirCalls}`);
  const dDeep = await dirs('nested-2');
  assert(!dDeep.items.some((x) => x.path.endsWith('/nested-2')), 'home scan should stop at depth 1');

  // Dedicated workspace root should be scanned before ~ and include home-internal symlinks while excluding outside links
  settings = { defaultCwd: '~', workspaceRoots: ['~/workspace'] };
  const dBoth = await dirs();
  const wsIdx = dBoth.items.findIndex((x) => x.path === '~/workspace/한글 space');
  const homeIdx = dBoth.items.findIndex((x) => x.path === '~/z-demo');
  assert(wsIdx >= 0 && homeIdx >= 0 && wsIdx < homeIdx, 'workspace root direct children should precede ~ children');
  assert(dBoth.items.some((x) => x.path === '~/workspace/ws-link'), 'home-internal symlink inside workspace should be discoverable');
  assert(!dBoth.items.some((x) => x.path === '~/workspace/ws-outside'), 'outside symlink inside workspace must be excluded');

  // /api/projects workspace scoping & /api/dirs project ranking (pinned > inWorkspace > outside, archived excluded)
  await fsp.mkdir(path.join(home, 'Desktop', 'temp'), { recursive: true });
  await fsp.mkdir(path.join(home, 'Desktop', 'pinned-app'), { recursive: true });
  await fsp.mkdir(path.join(home, 'Desktop', 'hidden-junk'), { recursive: true });
  await fsp.mkdir(path.join(home, 'workspace', 'baton'), { recursive: true });
  mockProjects = [
    { id: path.join(home, 'Desktop', 'temp'), name: 'temp', lastActivity: 500, pinned: false, archived: false, missing: false },
    { id: path.join(home, 'workspace', 'baton'), name: 'baton', lastActivity: 300, pinned: false, archived: false, missing: false },
    { id: path.join(home, 'Desktop', 'pinned-app'), name: 'pinned-app', lastActivity: 100, pinned: true, archived: false, missing: false },
    { id: path.join(home, 'Desktop', 'hidden-junk'), name: 'hidden-junk', lastActivity: 900, pinned: false, archived: true, missing: false },
  ];
  settings = { defaultCwd: '~/workspace', workspaceRoots: ['~/workspace'] };
  const prScoped = await listProjects();
  assert.equal(prScoped.scopedToDefault, true);
  assert.equal(prScoped.defaultCwd, '~/workspace');
  assert.equal(prScoped.items.find((x) => x.name === 'baton').inWorkspace, true);
  assert.equal(prScoped.items.find((x) => x.name === 'temp').inWorkspace, false);
  const dRanked = await dirs();
  const knownPaths = dRanked.items.filter((x) => x.known).map((x) => x.path);
  assert.deepEqual([...knownPaths], ['~/Desktop/pinned-app', '~/workspace/baton', '~/Desktop/temp'], 'archived projects excluded; pinned > workspace > outside');
  settings = { defaultCwd: '~', workspaceRoots: [] };
  const prHome = await listProjects();
  assert.equal(prHome.scopedToDefault, false);
  assert(prHome.items.every((x) => x.inWorkspace === true), 'when defaultCwd is ~, all projects are in scope');
  mockProjects = [];

  // Verify folderPicker renders direct browse items before /api/dirs finishes and reuses in-flight requests
  const appSrc = fs.readFileSync('public/app.js', 'utf8');
  const fpSrc = appSrc.slice(appSrc.indexOf('function folderPicker('), appSrc.indexOf('\nfunction promptSheet('));
  let resolveSlowDirs;
  let dirsCalls = 0;
  let renderedHtml = '';
  const fakeList = {
    set innerHTML(v) { renderedHtml = v; },
    get innerHTML() { return renderedHtml; },
    set textContent(v) { renderedHtml = v; },
  };
  const fakeSearch = { value: '', disabled: false };
  const fakeHidden = { checked: false };
  const fakeBtn = { disabled: false, textContent: '' };
  const bySel = {
    '[data-folders]': fakeList, '[data-search]': fakeSearch, '[data-select]': fakeBtn,
    '[data-hidden]': fakeHidden, '[data-current]': { textContent: '' }, '[data-up]': fakeBtn,
    '[data-home]': {}, '[data-cancel]': {}, '[data-path]': {},
  };
  const fpCtx = vm.createContext({
    setTimeout, clearTimeout,
    G: { state: { defaultCwd: '~' } },
    t: (s) => s,
    esc: (s) => String(s ?? ''),
    glyph: () => '',
    $: (sel) => bySel[sel] || {},
    $$: () => [],
    api: (u) => {
      if (u.startsWith('/api/dirs/browse')) return Promise.resolve({ path: '~', parent: null, items: [{ name: 'z-demo', path: '~/z-demo', hidden: false }, { name: '.dot', path: '~/.dot', hidden: true }] });
      if (u.startsWith('/api/dirs?')) { dirsCalls++; return new Promise((resolve) => { resolveSlowDirs = resolve; }); }
      return Promise.resolve({});
    },
    sheet: ({ onMount }) => { onMount({}, () => {}); return Promise.resolve(); },
  });
  vm.runInContext(fpSrc, fpCtx);
  fpCtx.folderPicker('~');
  await new Promise((r) => setImmediate(r));
  assert(renderedHtml.includes('z-demo'), 'folderPicker must render direct children before /api/dirs resolves');
  // Toggling hidden folders while /api/dirs is still in flight should reuse the same request
  fakeHidden.checked = true;
  fakeHidden.onchange();
  assert(renderedHtml.includes('.dot'), 'hidden toggle should immediately re-render direct children');
  assert.equal(dirsCalls, 1, 'in-flight /api/dirs request should not be duplicated on hidden toggle');
  resolveSlowDirs({ items: [{ path: '~', name: '홈 (~)', known: true }, { path: '~/workspace/extra', name: 'extra', known: false, pinned: true }] });
  await new Promise((r) => setImmediate(r));
  assert(renderedHtml.includes('z-demo') && renderedHtml.includes('.dot') && renderedHtml.includes('extra'), 'folderPicker should append /api/dirs suggestions once resolved');
  assert(renderedHtml.includes('folder-sec'), 'folderPicker should separate direct children from suggestions');
  assert(!renderedHtml.includes('홈 (~)'), 'folderPicker should not duplicate current.path in suggestions');

  console.log('PASS: directory navigation, /api/dirs BFS/caps/symlinks, folderPicker immediate render, Unicode/spaces, hidden directories, file exclusion, missing paths, home boundary/symlink restrictions, automatic defaults, and settings validation');
} finally { await fsp.rm(home,{recursive:true,force:true}); }
