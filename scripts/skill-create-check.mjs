// Regression checks for "new skill" (server/skill-create.js): where skills go, parsing the AI draft,
// saving / editing / copying / deleting. Runs against a throwaway HOME; no CLI or AI is called.
//   node scripts/skill-create-check.mjs
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { selfIsolate } from './lib-test-home.mjs';

const home = selfIsolate(import.meta.url);

const sc = await import('../server/skill-create.js');
const external = await import('../server/skill-source.js');
const { frontmatter, invalidateSkills, skillsReport } = await import('../server/skills.js');
const J = (...p) => path.join(home, ...p);
const u = (s) => s.replace(/\\/g, '/'); // shortHome keeps Windows separators
{
  // ---- where skills go: the fewest folders every chosen CLI reads
  const all = ['claude', 'codex', 'agy', 'opencode'];
  let plan = sc.planTargets(all, 'global');
  assert.deepEqual(plan.map((x) => x.dir), [J('.claude/skills'), J('.codex/skills'), J('.gemini/config/skills')]);
  assert.deepEqual(plan[0].tools, ['claude', 'opencode'], 'OpenCode reads ~/.claude/skills');
  assert.deepEqual(sc.planTargets(['codex', 'opencode'], 'global').map((x) => x.dir), [J('.agents/skills')], 'one shared folder');
  const proj = J('work', 'app');
  await fsp.mkdir(proj, { recursive: true });
  plan = sc.planTargets(all, 'project', proj);
  assert.deepEqual(plan.map((x) => x.dir), [path.join(proj, '.agents/skills'), path.join(proj, '.claude/skills')]);
  assert.deepEqual(plan[0].tools, ['codex', 'agy', 'opencode']);
  assert.throws(() => sc.planTargets([], 'global'));
  assert.throws(() => sc.checkRoot(home), 'home itself is not a project');
  assert.throws(() => sc.checkRoot(os.tmpdir()), 'outside home');
  assert.equal(sc.checkRoot('~/work/app'), proj);

  // ---- names, descriptions, paths
  assert(sc.validName('commit-message') && !sc.validName('Commit') && !sc.validName('a--b') && !sc.validName('-a') && !sc.validName('synced') && !sc.validName('x'.repeat(65)));
  assert.equal(sc.cleanDescription('  Writes <b>commit</b>\n messages  '), 'Writes bcommit/b messages');
  assert.throws(() => sc.cleanDescription(' '));
  assert.equal(sc.cleanRel('./scripts/run.sh'), 'scripts/run.sh');
  for (const bad of ['../x', '/etc/passwd', 'a/../../b', 'SKILL.md', 'C:/x', 'a//b', '']) assert.equal(sc.cleanRel(bad), null, bad);

  // ---- SKILL.md round trip (quotes, colons, Korean) and kept frontmatter
  const desc = 'Writes commit messages: use when the user says "커밋해줘" or \'commit this\'. Not for PR text #1';
  const md = sc.buildSkillMd({ name: 'commit-message', description: desc, body: '# Commit\n\nDo it.', extraFront: 'metadata:\n  short-description: Commit' });
  assert.equal(frontmatter(md).description, desc);
  assert.equal(frontmatter(md).name, 'commit-message');
  assert.equal(sc.extraFrontmatter(md), 'metadata:\n  short-description: Commit');
  assert.equal(frontmatter('---\nname: x\ndescription: >-\n  Folded text\n  continues\n---\n').description, 'Folded text continues');
  assert.equal(sc.extraFrontmatter('---\nname: x\ndescription: >-\n  a\n  b\nallowed-tools:\n- Bash\n---'), 'allowed-tools:\n- Bash');

  // ---- parsing the writer's answer
  const answer = `Sure! Here it is.
=== SKILL.md ===
---
name: Release Notes
description: Drafts release notes from git history. Use when the user says "릴리스 노트 써줘".
---
# Release notes

=== Usage ===
Run the script.
=== scripts/log.sh ===
#!/usr/bin/env bash
git log --oneline "$1"..HEAD
=== ../evil.sh ===
rm -rf /
=== baton.json ===
{"summary": "릴리스 노트를 써요", "assumptions": ["마지막 태그부터"], "tryPrompts": ["릴리스 노트 써줘", "변경 사항 정리"], "similar": ""}
`;
  const d = sc.parseBundle(answer);
  assert.equal(d.name, 'release-notes', 'name normalized');
  assert.match(d.description, /^Drafts release notes/);
  assert.match(d.body, /=== Usage ===\nRun the script\./, '"=== Usage ===" stays in the body');
  assert.deepEqual(d.files.map((f) => f.path), ['scripts/log.sh'], 'unsafe paths dropped');
  assert.deepEqual(d.tryPrompts, ['릴리스 노트 써줘', '변경 사항 정리']);
  assert.equal(sc.parseBundle('```\n' + answer.split('\n').slice(1).join('\n').trim() + '\n```').name, 'release-notes', 'one wrapping fence is fine');
  assert.throws(() => sc.parseBundle('no skill here'));
  assert.equal(sc.skillLookupIntent('getdesign.md 깃허브 스타 많은 스킬 찾아서 등록해줘'), 'install');
  assert.equal(sc.skillLookupIntent('Find the GitHub repository for getdesign.md'), 'find');
  assert.equal(sc.skillLookupIntent('깃허브 스킬을 설치하는 스킬을 만들어줘'), '');
  assert.equal(sc.skillLookupIntent('커밋하기 전에 변경 사항을 요약하는 스킬 등록해줘'), '');
  assert.equal(sc.parseSkillLookup(answer), null, 'authored drafts have no lookup result');
  assert.deepEqual(sc.parseSkillLookup('=== baton.json ===\n{"intent":"install","source":"VoltAgent/awesome-design-md"}').source,
    { repo: 'VoltAgent/awesome-design-md', ref: 'HEAD', prefix: '' });

  const paste = external.parseSkillSource('npx skills add vercel-labs/agent-skills --skill web-design-guidelines -a claude-code codex -g');
  assert.deepEqual(paste, { repo: 'vercel-labs/agent-skills', ref: 'HEAD', prefix: '', name: 'web-design-guidelines', tools: ['claude', 'codex'], scope: 'global' });
  assert.equal(external.parseSkillSource('https://skills.sh/vercel-labs/agent-skills/web-design-guidelines').name, paste.name);
  assert.equal(external.parseSkillSource('https://github.com/vercel-labs/agent-skills/blob/main/skills/example/SKILL.md').prefix, 'skills/example/SKILL.md');
  assert.equal(external.parseSkillSource('https://github.com.example.net/vercel-labs/agent-skills'), null);
  assert.throws(() => external.parseSkillSource('npx skills add vercel-labs/agent-skills --list'));

  // A repository containing only design references produces source information without a draft.
  const originalFetch = globalThis.fetch;
  const commit = 'a'.repeat(40);
  globalThis.fetch = async (url) => {
    if (url.endsWith('/commits/HEAD')) return new Response(commit);
    if (url.includes('/git/trees/')) {
      const file = url.includes('awesome-design-md') ? 'design-md/example/DESIGN.md' : 'skills/web-design-guidelines/SKILL.md';
      return Response.json({ tree: [{ type: 'blob', mode: '100644', path: file }] });
    }
    if (url.startsWith('https://raw.githubusercontent.com/')) return new Response('---\nname: web-design-guidelines\ndescription: Review a web UI.\n---\n');
    throw new Error(`Unexpected URL: ${url}`);
  };
  try {
    const job = await sc.startDraft({ request: 'https://github.com/VoltAgent/awesome-design-md' });
    let result;
    for (let i = 0; i < 100; i++) {
      result = sc.draftStatus(job.id);
      if (result.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal(result.status, 'done', result.error);
    assert.equal(result.draft, null);
    assert.equal(result.lookup.source.design, true);
    assert.deepEqual(result.lookup.source.paths, []);

    const source = await external.lookupSkillSource(paste);
    const file = source.paths[0];
    assert.equal(source.commit, commit);
    const skill = await external.previewSkillSource({ ...source, file });
    assert.equal(skill.name, 'web-design-guidelines');
    assert.equal(external.skillInstallCommand({ ...source, ...skill, file }),
      `npx skills add 'https://github.com/vercel-labs/agent-skills/tree/${commit}/skills/web-design-guidelines' --skill web-design-guidelines --agent claude-code codex --global`);
  } finally { globalThis.fetch = originalFetch; }
  const prompt = sc.draftPrompt({ request: '커밋 메시지 스킬', tools: ['claude', 'codex'], scope: 'global', names: ['ship'], material: '', language: 'Korean' });
  assert(prompt.includes('Claude Code, Codex') && prompt.includes('ship') && prompt.includes('커밋 메시지 스킬'));

  // ---- save a new global skill for Claude Code + Codex
  const draft = { name: 'release-notes', description: d.description, body: d.body, files: d.files, tools: ['claude', 'codex'], scope: 'global' };
  let r = await sc.saveSkill(draft);
  assert.deepEqual(r.written.map((x) => u(x.dir)), ['~/.claude/skills/release-notes', '~/.codex/skills/release-notes']);
  assert(r.listed, 'shows up on the skills page');
  const script = J('.claude/skills/release-notes/scripts/log.sh');
  assert(fs.readFileSync(script, 'utf8').startsWith('#!/usr/bin/env bash'));
  if (process.platform !== 'win32') assert(fs.statSync(script).mode & 0o100, 'scripts with a shebang are executable');
  assert.equal(frontmatter(fs.readFileSync(J('.codex/skills/release-notes/SKILL.md'), 'utf8')).description, d.description);
  await assert.rejects(sc.saveSkill(draft), (e) => e.code === 'EXISTS');
  r = await sc.saveSkill({ ...draft, body: '# v2', overwrite: true });
  assert.equal(r.backups.length, 2);
  assert.match(fs.readFileSync(J('.claude/skills/release-notes/SKILL.md'), 'utf8'), /# v2/);
  await assert.rejects(sc.saveSkill({ ...draft, name: 'Bad Name' }));
  await assert.rejects(sc.saveSkill({ ...draft, name: 'x2', files: [{ path: '../x', content: '' }] }));

  // ---- project skill
  r = await sc.saveSkill({ ...draft, name: 'deploy-check', tools: ['codex', 'agy'], scope: 'project', project: '~/work/app' });
  assert.deepEqual(r.written.map((x) => u(x.dir)), ['~/work/app/.agents/skills/deploy-check']);

  // ---- edit one of your skills: load, change, drop a file, keep the folder name
  invalidateSkills();
  const rep = await skillsReport();
  const mine = rep.skills.find((s) => s.path === J('.claude/skills/release-notes/SKILL.md'));
  assert(mine, 'listed');
  const src = await sc.skillSource(mine.id);
  assert.deepEqual(src.files.map((f) => f.path), ['scripts/log.sh']);
  assert.deepEqual(src.readers, ['claude', 'opencode']);
  r = await sc.saveSkill({ editId: mine.id, description: 'Edited.', body: '# v3', files: [{ path: 'references/notes.md', content: 'n' }], remove: ['scripts/log.sh'] });
  assert(!fs.existsSync(script) && fs.existsSync(J('.claude/skills/release-notes/references/notes.md')));
  assert.equal(frontmatter(fs.readFileSync(J('.claude/skills/release-notes/SKILL.md'), 'utf8')).description, 'Edited.');

  // ---- copy to other CLIs, then delete
  r = await sc.copySkill(mine.id, ['claude', 'agy']);
  assert.deepEqual(r.results.map((x) => [u(x.dir), x.ok]), [['~/.gemini/config/skills/release-notes', true]]);
  assert(fs.existsSync(J('.gemini/config/skills/release-notes/references/notes.md')));
  await assert.rejects(sc.copySkill(mine.id, ['claude']), 'already reads it');
  r = await sc.deleteSkill(mine.id);
  assert(!fs.existsSync(J('.claude/skills/release-notes')));
  assert(fs.existsSync(path.join(r.backup.replace(/^~/, home), 'SKILL.md')), 'backed up');
  fs.mkdirSync(J('.claude/skills/synced/x/y'), { recursive: true });
  fs.writeFileSync(J('.claude/skills/synced/x/y/SKILL.md'), '---\nname: y\ndescription: d\n---\n');
  invalidateSkills();
  const syncedSkill = (await skillsReport()).skills.find((s) => s.scope === 'synced');
  assert(syncedSkill && !(await sc.skillSource(syncedSkill.id)), 'synced skills are not editable');
  await assert.rejects(sc.deleteSkill(syncedSkill.id));
  console.log('skill-create checks passed');
}
