// External skills are inspected over HTTPS. The installer runs only in the user's terminal.
import { shellWords } from './util.js';
import { frontmatter } from './skills.js';
import { tr } from './i18n.js';

const REPO = /^[a-z\d][a-z\d-]{0,38}\/[a-z\d_.-]{1,100}$/i;
const REF = /^[a-z\d][a-z\d_./-]{0,199}$/i;
const SHA = /^[a-f0-9]{40}$/;
const SKILL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const AGENTS = { claude: 'claude-code', codex: 'codex', agy: 'antigravity', opencode: 'opencode' };
const isRepo = (s) => REPO.test(s) && !/\/\.{1,2}$/.test(s);
const isFile = (s) => s.split('/').every((p) => p && p !== '.' && p !== '..' && !/[\x00-\x1f\x7f\\]/.test(p));
const skillName = (s) => typeof s === 'string' && s.length <= 64 && SKILL.test(s);
const encodedPath = (s) => s.split('/').map((p) => encodeURIComponent(p).replace(/'/g, '%27')).join('/');
const terminalOnly = () => new Error(tr('이 설치 명령은 도구 → 스킬 → 터미널에서 스킬 설치에서 실행해주세요'));

export function parseSkillSource(input) {
  let source = String(input || '').trim()
    .replace(/^```(?:sh|bash|shell)?\s*\n([\s\S]*?)\n```$/, '$1').trim()
    .replace(/^`([^`]+)`$/, '$1');
  const options = {};
  const isCommand = /^(?:npx|claude plugin|codex plugin|gemini skills)\s/.test(source);
  if (isCommand) {
    if (/[\r\n]/.test(source.replace(/\\\r?\n/g, ' '))) throw terminalOnly();
    const args = shellWords(source);
    const command = args.shift();
    if (args[0] === '-y' || args[0] === '--yes') args.shift();
    if (command !== 'npx' || !/^skills(?:@latest)?$/.test(args.shift()) || args.shift() !== 'add') throw terminalOnly();
    source = args.shift() || '';
    options.scope = 'project';
    while (args.length) {
      const flag = args.shift();
      if (flag === '-g' || flag === '--global') options.scope = 'global';
      else if (flag === '-a' || flag === '--agent') {
        const tools = [];
        while (args.length && !args[0].startsWith('-')) {
          const tool = Object.keys(AGENTS).find((key) => AGENTS[key] === args[0]);
          if (!tool) throw terminalOnly();
          tools.push(tool);
          args.shift();
        }
        if (!tools.length) throw terminalOnly();
        options.tools = [...new Set(tools)];
      } else if (flag === '--skill') {
        if (options.name || !skillName(args[0])) throw terminalOnly();
        options.name = args.shift();
      } else if (flag !== '-y' && flag !== '--yes') throw terminalOnly();
    }
  }

  const parsed = parseReference(source, options);
  if (!parsed && isCommand) throw terminalOnly();
  return parsed;
}

function parseReference(source, options) {
  if (source.length > 1000 || /\s/.test(source)) return null;
  const [repo0, ref0 = 'HEAD', ...rest] = source.split('@');
  const shortRepo = repo0.replace(/\.git$/i, '');
  if (isRepo(shortRepo) && REF.test(ref0) && !rest.length) return { repo: shortRepo, ref: ref0, prefix: '', ...options };
  try {
    const u = new URL(source);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return null;
    const [owner, repository, kind, ref, ...files] = u.pathname.replace(/\/$/, '').slice(1).split('/').map(decodeURIComponent);
    const repo = `${owner}/${repository?.replace(/\.git$/i, '') || ''}`;
    if (!isRepo(repo)) return null;
    if (u.hostname === 'skills.sh' && !ref && skillName(kind)) return { repo, ref: 'HEAD', prefix: '', ...options, name: options.name || kind };
    if (u.hostname !== 'github.com') return null;
    if (!kind) return { repo, ref: 'HEAD', prefix: '', ...options };
    if (!['tree', 'blob'].includes(kind) || !ref || !REF.test(ref)) return null;
    const prefix = files.join('/');
    if ((prefix && !isFile(prefix)) || (kind === 'blob' && !/(^|\/)SKILL\.md$/.test(prefix))) return null;
    return { repo, ref, prefix, ...options };
  } catch { return null; }
}

async function read(url, { limit, signal, accept = 'application/json' }) {
  const timeout = AbortSignal.timeout(12_000);
  const fail = () => new Error(tr('외부 스킬 정보를 불러오지 못했어요. 주소를 확인하고 다시 시도해주세요'));
  try {
    const response = await fetch(url, {
      redirect: 'error', signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      headers: { Accept: accept, 'User-Agent': 'Baton' },
    });
    if (!response.ok || Number(response.headers.get('content-length')) > limit) {
      await response.body?.cancel();
      throw fail();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw fail();
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  } catch { throw fail(); }
}

export async function lookupSkillSource(source, signal) {
  const { repo, ref, prefix, name, scope, tools } = source;
  const api = `https://api.github.com/repos/${repo}`;
  const commit = (await read(`${api}/commits/${encodeURIComponent(ref)}`, { limit: 1000, signal, accept: 'application/vnd.github.sha' })).trim();
  if (!SHA.test(commit)) throw new Error(tr('저장소 버전을 확인할 수 없어요'));
  const { tree, truncated } = JSON.parse(await read(`${api}/git/trees/${commit}?recursive=1`, { limit: 8_000_000, signal }));
  const paths = tree.filter((f) => f.type === 'blob' && ['100644', '100755'].includes(f.mode) && isFile(f.path)
    && (!prefix || f.path === prefix || f.path.startsWith(`${prefix}/`))).map((f) => f.path);
  const all = paths.filter((p) => /(^|\/)SKILL\.md$/.test(p));
  const matches = name ? all.filter((p) => p.split('/').at(-2) === name || (p === 'SKILL.md' && repo.split('/')[1] === name)) : all;
  const found = matches.length ? matches : all;
  return { repo, commit, scope, tools, paths: found.slice(0, 30), partial: truncated || found.length > 30,
    design: paths.some((p) => /(^|\/)DESIGN\.md$/.test(p)), missingSkill: Boolean(name && !matches.length) };
}

export async function findSkillSources(query, signal) {
  const q = new URLSearchParams({ q: String(query || '').trim().slice(0, 120), limit: '6' });
  if (!q.get('q')) return [];
  const { skills } = JSON.parse(await read(`https://skills.sh/api/search?${q}`, { limit: 100_000, signal }));
  return (skills || []).filter((s) => isRepo(s.source) && skillName(s.skillId)).slice(0, 6)
    .map((s) => ({ repo: s.source, name: s.skillId, url: `https://skills.sh/${s.source}/${s.skillId}` }));
}

export async function previewSkillSource(b, signal) {
  const { repo, commit, file } = b;
  if (typeof repo !== 'string' || !isRepo(repo) || !SHA.test(commit) || typeof file !== 'string' || file.length > 1000 || !isFile(file) || !/(^|\/)SKILL\.md$/.test(file)) {
    throw new Error(tr('올바른 GitHub 스킬 파일을 골라주세요'));
  }
  const md = await read(`https://raw.githubusercontent.com/${repo}/${commit}/${encodedPath(file)}`, { limit: 200_000, signal, accept: 'text/plain' });
  const { name, description } = frontmatter(md.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n'));
  if (!skillName(name) || !description) throw new Error(tr('이 SKILL.md에서 설치할 스킬 이름과 설명을 확인할 수 없어요'));
  return { name, description, url: `https://github.com/${repo}/blob/${commit}/${encodedPath(file)}` };
}

export function skillInstallCommand({ repo, commit, file, name, tools, scope }) {
  const agents = [...new Set(tools)].map((x) => Object.hasOwn(AGENTS, x) ? AGENTS[x] : null).filter(Boolean);
  if (!agents.length) throw new Error(tr('스킬을 쓸 CLI를 하나 이상 골라주세요'));
  const folder = file.split('/').slice(0, -1).join('/');
  const src = folder ? `'https://github.com/${repo}/tree/${commit}/${encodedPath(folder)}'` : `${repo}@${commit}`;
  return `npx skills add ${src} --skill ${name} --agent ${agents.join(' ')}${scope === 'global' ? ' --global' : ''}`;
}
