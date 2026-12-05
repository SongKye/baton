// User-customizable Routines (Stage 1 + Stage 2: conditional loops, approval gates, PR cross-review starter).
//
// Design principles (#184):
//  - General-purpose: works for log analysis, PR reviews, release summaries, test triage, etc.
//    Each step runs its chosen CLI/model/effort/permission directly — no GitHub-specific posting proxy.
//  - Snapshot immutability: every run freezes the routine's version, inputs, steps and loop rules at launch
//    time so editing a routine never mutates an in-flight run.
//  - Full output handoff: {{prev.output}} / {{steps.N.output}} keep the step's full assistant response
//    (never clipped to runner.js's 4,000-char UI done preview), with an explicit pause/choice guard when
//    a handoff exceeds the prompt budget (48k chars).
//  - Conditional loops & commit-pinned approval gates: structured VERDICT markers (PASS / RETRY / NEEDS_USER)
//    with oneShot() fallback, explicit pause when unclear or an expected PR comment link is missing, clear
//    last-round exhaustion actions, and commit-pinned manual approval (opt-in auto-approve resets on step edit).
//  - Conflict & restart safety: checks active runs in the target session/folder and external git changes
//    before write steps; server restarts mark in-flight steps as `interrupted` so users explicitly choose
//    between "Already done · continue next step" (avoiding duplicate side effects) and "Retry this step".
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { db, getSettings, addEvent, sessionTitle } from './store.js';
import { startRun, stopRun, activeRunFor, listRuns, getRun, bus, oneShot } from './runner.js';
import { findSession, decoratedSessions } from './indexer.js';
import { gitInfo, projectRoot, projectName } from './projects.js';
import { TOOL_IDS, TOOLS, binFor } from './tools.js';
import { isValidPerm, normalizePerm, permTier } from './permissions.js';
import { withMemory } from './memory.js';
import { notify } from './push.js';
import { assertWorkspaceUsable, holdWorkspace, sessionFolder, workspaceNote, sameDir } from './worktrees.js';
import { HOME, clip, shortHome } from './util.js';
import { tr, lang } from './i18n.js';

const execFileP = promisify(execFile);

export const OUTPUT_BUDGET = 48_000;        // pause & ask before stuffing >48k chars into the next CLI prompt
export const MAX_STORED_OUTPUT = 200_000;   // hard DB cap per step output
export const MAX_INPUT_CHARS = 100_000;     // per input value (a pasted log)
const RUN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // finished runs (with full outputs) are pruned after 30 days
// Antigravity receives the prompt as one command-line argument (`-p=<prompt>`): Linux caps a single argument at
// 128 KiB (a Korean char is 3 bytes in UTF-8) and Windows caps the whole command line at 32K chars (8K via cmd.exe).
const IS_WIN = process.platform === 'win32';
const ARGV_PROMPT_TOOLS = new Set(['agy']);
const ARGV_PROMPT_MAX_BYTES = IS_WIN ? 7_000 : 120_000;
/** Max chars of earlier-step output to hand to this step's CLI in one prompt. */
export function handoffBudget(tool) {
  if (!ARGV_PROMPT_TOOLS.has(tool)) return OUTPUT_BUDGET;
  return IS_WIN ? 4_000 : 30_000; // leaves room for inputs, shared memory and the work-area note
}
export const INPUT_KINDS = ['text', 'textarea', 'path', 'pr', 'select'];
export const SESSION_MODES = ['new', 'current', 'reuse'];
export const EXPECT_ARTIFACTS = ['', 'pr_comment', 'url'];
export const VERDICTS = ['PASS', 'RETRY', 'NEEDS_USER', 'UNCLEAR'];

db.exec(`
CREATE TABLE IF NOT EXISTS routines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  action_label TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'global',
  project TEXT,
  inputs_json TEXT NOT NULL DEFAULT '[]',
  steps_json TEXT NOT NULL DEFAULT '[]',
  version INTEGER NOT NULL DEFAULT 1,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS routine_runs (
  id TEXT PRIMARY KEY,
  routine_id TEXT NOT NULL,
  routine_name TEXT NOT NULL,
  routine_version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  pause_reason TEXT,
  pause_detail TEXT,
  cwd TEXT NOT NULL,
  project TEXT,
  origin_session_key TEXT,
  inputs_json TEXT NOT NULL DEFAULT '{}',
  snapshot_json TEXT NOT NULL,
  current_step INTEGER NOT NULL DEFAULT 0,
  git_sig TEXT,
  error TEXT,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  ended INTEGER
);
CREATE TABLE IF NOT EXISTS routine_run_steps (
  id TEXT PRIMARY KEY,
  routine_run_id TEXT NOT NULL,
  step_index INTEGER NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  step_name TEXT NOT NULL,
  tool TEXT NOT NULL,
  model TEXT,
  effort TEXT,
  perm TEXT NOT NULL,
  session_mode TEXT NOT NULL DEFAULT 'new',
  session_key TEXT,
  run_id TEXT,
  status TEXT NOT NULL,
  rendered_prompt TEXT,
  output_text TEXT,
  output_clipped INTEGER NOT NULL DEFAULT 0,
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  error TEXT,
  started INTEGER,
  ended INTEGER,
  UNIQUE(routine_run_id, step_index, attempt)
);
CREATE INDEX IF NOT EXISTS idx_routine_runs_created ON routine_runs(created DESC);
CREATE INDEX IF NOT EXISTS idx_routine_run_steps_run ON routine_run_steps(routine_run_id, step_index, attempt);
`);

// Stage 2 schema migrations (idempotent for existing baton.db databases)
try { db.exec('ALTER TABLE routines ADD COLUMN loop_json TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_runs ADD COLUMN current_round INTEGER NOT NULL DEFAULT 1'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_runs ADD COLUMN max_rounds_override INTEGER'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_runs ADD COLUMN reviewed_commit_json TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_runs ADD COLUMN approved_sha TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_runs ADD COLUMN pending_approval_json TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_runs ADD COLUMN loop_bypassed INTEGER NOT NULL DEFAULT 0'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_run_steps ADD COLUMN round INTEGER NOT NULL DEFAULT 1'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_run_steps ADD COLUMN verdict TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_run_steps ADD COLUMN verdict_source TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_run_steps ADD COLUMN verdict_summary TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_run_steps ADD COLUMN approval_json TEXT'); } catch { /* exists */ }
try { db.exec('ALTER TABLE routine_run_steps ADD COLUMN review_target_json TEXT'); } catch { /* exists */ }
db.exec('CREATE INDEX IF NOT EXISTS idx_routine_run_steps_round ON routine_run_steps(routine_run_id, round, step_index, attempt)');

const parseJson = (raw, fallback) => {
  if (!raw) return fallback;
  try { return JSON.parse(raw); } catch { return fallback; }
};

function defaultTool(prefer = null) {
  if (prefer && TOOL_IDS.includes(prefer) && binFor(prefer)) return prefer;
  for (const id of TOOL_IDS) if (binFor(id)) return id;
  return prefer && TOOL_IDS.includes(prefer) ? prefer : 'claude';
}

function otherTool(primary, prefer = 'codex') {
  if (prefer && prefer !== primary && TOOL_IDS.includes(prefer) && binFor(prefer)) return prefer;
  for (const id of TOOL_IDS) if (id !== primary && binFor(id)) return id;
  return primary;
}

function defaultPermForTool(tool) {
  const s = getSettings();
  const tp = s.toolPerms?.[tool];
  if (tp && isValidPerm(tool, tp)) return tp;
  return isValidPerm(tool, s.defaultPerm) ? s.defaultPerm : 'auto';
}

// ---------- Built-in starter templates ----------
export function builtinRoutines() {
  const primary = defaultTool('claude');
  const reviewer = otherTool(primary, 'codex');
  const ko = lang() === 'ko';
  return [
    {
      id: 'builtin:pr-cross-review',
      builtin: true,
      name: tr('PR 교차 리뷰 · 수정 & 머지 루프'),
      description: tr('리뷰어 CLI가 PR에 댓글을 남기고 현재 세션이 수정·푸시하는 과정을 최대 3회 반복한 뒤, 사람 확인(커밋 고정 승인)을 거쳐 머지해요'),
      actionLabel: tr('교차 리뷰 시작하고 PR에 댓글 남기기'),
      scope: 'global',
      project: null,
      version: 1,
      inputs: [
        { key: 'pr', label: tr('PR 번호'), kind: 'pr', required: true, defaultValue: '', placeholder: tr('예: 189') },
        { key: 'focus', label: tr('중점 확인 사항 (선택)'), kind: 'text', required: false, defaultValue: '', placeholder: tr('예: 모바일 UX, 권한 체크, 동시성/재개 안전성') },
      ],
      loop: {
        enabled: true,
        fromStep: 0,
        toStep: 1,
        checkStep: 0,
        maxRounds: 3,
        useAiFallback: true,
      },
      steps: [
        {
          id: 'review',
          name: tr('PR 교차 리뷰 & 코멘트 게시'),
          tool: reviewer,
          model: '',
          effort: '',
          perm: 'auto',
          sessionMode: 'reuse',
          expectArtifact: 'pr_comment',
          approval: null,
          prompt: ko
            ? 'PR #{{pr}}에서 위에 지정된 커밋의 변경사항을 꼼꼼히 리뷰해 주세요. (현재 {{round}}/{{maxRounds}}라운드)\n중점 확인 사항: {{focus}}\n\n확인 기준:\n1. 기능 결함, 회귀 위험, 엣지 케이스, 보안·권한 누수 여부\n2. 실제 유저 사용성(UX), 안내 문구 명확성, 예외·복구 흐름\n\n검토 내용을 PR #{{pr}}에 GitHub 코멘트(`gh pr comment {{pr}}`)로 게시해 주세요. 최종 응답에는 게시한 코멘트 URL과 핵심 요약(또는 문제 없음 확인)을 포함하고, 반드시 마지막 줄에 아래 형식 중 하나를 단독으로 적어 주세요:\n- `VERDICT: PASS` (치명적·보완 필요 이슈 없음, 머지 확인으로 진행 가능)\n- `VERDICT: RETRY — <수정해야 할 핵심 항목 한 줄 요약>` (수정 후 재리뷰 필요)\n- `VERDICT: NEEDS_USER — <사용자 판단이 필요한 사유>` (제품/설계 결정이 필요함)'
            : 'Thoroughly review the changes at the specified commit for PR #{{pr}} (round {{round}}/{{maxRounds}}).\nFocus areas: {{focus}}\n\nCheck:\n1. Functional bugs, regression risks, edge cases, security/permission leaks\n2. End-user UX, copy clarity, error/recovery flows\n\nPost your review as a GitHub PR comment (`gh pr comment {{pr}}`). Include the posted comment URL and a concise summary in your final response, and end with exactly one of these lines on its own:\n- `VERDICT: PASS` (no blocking issues; ready for merge approval)\n- `VERDICT: RETRY — <one-line summary of fixes needed>` (needs fixes and re-review)\n- `VERDICT: NEEDS_USER — <reason human input is required>` (needs a product/design decision)',
        },
        {
          id: 'fix',
          name: tr('리뷰 반영 수정 · 테스트 & 푸시'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'auto',
          sessionMode: 'current',
          expectArtifact: '',
          approval: null,
          prompt: ko
            ? 'PR #{{pr}}에 대한 {{round}}라운드 리뷰 피드백을 반영해 수정하고 푸시해 주세요.\n\n[리뷰 결과]\n{{prev.output}}\n\n작업 순서:\n1. 지적된 항목을 코드에서 직접 확인하고 타당한 결함·개선점을 최소 변경으로 수정\n2. 관련 테스트와 검증 명령을 실행해 통과 확인\n3. 변경사항을 커밋하고 현재 PR 브랜치에 푸시\n4. 반영한 수정 내역, 테스트 결과, (있다면) 보류한 항목과 이유를 간결하게 요약'
            : 'Address the round {{round}} review feedback for PR #{{pr}} and push your fixes.\n\n[Review Feedback]\n{{prev.output}}\n\nSteps:\n1. Verify each finding in the codebase and apply clean, minimal fixes for valid issues\n2. Run relevant tests/checks and confirm they pass\n3. Commit and push the updates to the PR branch\n4. Summarize what was fixed, test results, and any intentionally deferred items with rationale',
        },
        {
          id: 'merge',
          name: tr('PR 머지'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'auto',
          sessionMode: 'current',
          expectArtifact: '',
          approval: {
            required: true,
            autoApprove: false,
            guardCommit: true,
            label: tr('머지 승인하고 실행'),
          },
          prompt: ko
            ? '사용자가 커밋 `{{approved.sha}}` 기준으로 PR #{{pr}} 머지를 승인했어요.\n\n1. SHA가 비어 있거나 PR 최신 커밋과 다르거나 CI를 확인할 수 없으면 멈추고 이유를 알려 주세요.\n2. CI가 통과했다면 `gh pr merge {{approved.prUrl}} --squash --match-head-commit {{approved.sha}}` (또는 저장소 기본 머지 방식)으로 머지해 주세요. 머지 방식과 관계없이 `--match-head-commit`은 반드시 사용하세요.\n3. 머지된 PR 링크와 머지 커밋 해시를 마지막 응답에 남겨 주세요.'
            : 'The user approved merging PR #{{pr}} at commit `{{approved.sha}}`.\n\n1. Stop and explain if the SHA is missing, the PR head differs, or CI cannot be verified.\n2. If CI passes, merge PR #{{pr}} using `gh pr merge {{approved.prUrl}} --squash --match-head-commit {{approved.sha}}` (or the repository default merge method). Always use `--match-head-commit`.\n3. Report the merged PR URL and merge commit hash.',
        },
      ],
    },
    {
      id: 'builtin:test-fix-loop',
      builtin: true,
      name: tr('테스트 · 빌드 통과 루프'),
      description: tr('테스트·빌드를 실행해 실패 원인을 분석하고 수정하는 과정을 통과하거나 최대 3회까지 반복해요'),
      actionLabel: tr('테스트 통과 루프 시작'),
      scope: 'global',
      project: null,
      version: 1,
      inputs: [
        { key: 'cmd', label: tr('실행할 테스트 · 빌드 명령'), kind: 'text', required: true, defaultValue: 'npm test', placeholder: tr('예: npm test · pytest · cargo test') },
      ],
      loop: {
        enabled: true,
        fromStep: 0,
        toStep: 1,
        checkStep: 0,
        maxRounds: 3,
        useAiFallback: true,
      },
      steps: [
        {
          id: 'test',
          name: tr('테스트 실행 & 실패 분석'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'auto',
          sessionMode: 'reuse',
          expectArtifact: '',
          approval: null,
          prompt: ko
            ? '현재 작업 폴더({{cwd}})에서 `{{cmd}}`를 실행하고 결과를 점검해 주세요. (현재 {{round}}/{{maxRounds}}라운드, 이 단계에서는 코드를 수정하지 말고 실행·분석만 하세요)\n\n실패가 있다면 실패한 테스트 이름, 핵심 에러 메시지, 의심 파일·라인을 정확히 정리해 주세요.\n반드시 마지막 줄에 아래 형식 중 하나를 단독으로 적어 주세요:\n- `VERDICT: PASS` (모든 테스트·빌드 통과)\n- `VERDICT: RETRY — <실패 요약 한 줄>` (코드 수정이 필요함)\n- `VERDICT: NEEDS_USER — <사유>` (환경 설정·외부 키 등 사람 확인 필요)'
            : 'Run `{{cmd}}` in {{cwd}} and analyze the output (round {{round}}/{{maxRounds}}; do not edit code in this step).\n\nIf anything fails, list the exact failing tests, key error messages, and suspected files/lines.\nEnd with exactly one of these lines on its own:\n- `VERDICT: PASS` (all tests/builds passed)\n- `VERDICT: RETRY — <one-line failure summary>` (code fix needed)\n- `VERDICT: NEEDS_USER — <reason>` (environment/credentials/human action required)',
        },
        {
          id: 'fix',
          name: tr('실패 원인 수정'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'auto',
          sessionMode: 'current',
          expectArtifact: '',
          approval: null,
          prompt: ko
            ? '{{round}}라운드 테스트 실패 분석 결과를 바탕으로 근본 원인을 최소 변경으로 수정해 주세요.\n\n[테스트 실패 분석]\n{{prev.output}}\n\n수정 후 어떤 파일의 무엇을 고쳤는지 간결하게 정리해 주세요.'
            : 'Fix the root cause of the round {{round}} test failures with clean, minimal changes.\n\n[Failure Analysis]\n{{prev.output}}\n\nBriefly summarize which files and lines you changed.',
        },
      ],
    },
    {
      id: 'builtin:log-analysis',
      builtin: true,
      name: tr('로그 · 에러 분석 & 원인 추적'),
      description: tr('에러 로그를 먼저 구조화해 분석한 뒤, 그 결과를 다음 단계로 넘겨 코드베이스에서 원인과 수정안을 찾아요'),
      actionLabel: tr('로그 분석 시작'),
      scope: 'global',
      project: null,
      version: 1,
      inputs: [
        { key: 'log', label: tr('에러 로그 또는 로그 파일 경로'), kind: 'textarea', required: true, defaultValue: '', placeholder: tr('스택 트레이스, 콘솔 에러, 또는 로그 파일 경로를 붙여넣으세요') },
        { key: 'hint', label: tr('재현 조건 · 참고 사항 (선택)'), kind: 'text', required: false, defaultValue: '', placeholder: tr('예: 로그인 직후 모바일 사파리에서만 발생') },
      ],
      steps: [
        {
          id: 'analyze',
          name: tr('로그 패턴 · 핵심 실패 지점 분석'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'plan',
          sessionMode: 'new',
          prompt: ko
            ? '아래 로그/에러 정보를 꼼꼼히 분석해 주세요. 파일은 수정하지 마세요.\n\n[로그 / 에러 정보]\n{{log}}\n\n[참고 사항]\n{{hint}}\n\n다음을 구조화해 정리해 주세요:\n1. 핵심 에러 메시지와 실패 지점(파일·함수·라인)\n2. 발생 순서와 의심 원인 후보(우선순위별)\n3. 코드베이스에서 반드시 확인해야 할 파일과 심볼 목록'
            : 'Carefully analyze the log/error details below without modifying any files.\n\n[Log / Error Details]\n{{log}}\n\n[Context / Hints]\n{{hint}}\n\nProvide a structured summary covering:\n1. Key error messages and failure points (files, functions, lines)\n2. Timeline and ranked root-cause hypotheses\n3. Exact files and symbols to inspect in the codebase',
        },
        {
          id: 'trace',
          name: tr('코드베이스 원인 추적 & 수정안 정리'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'plan',
          sessionMode: 'new',
          prompt: ko
            ? '이전 단계의 로그 분석 결과를 바탕으로 현재 프로젝트({{cwd}}) 코드를 직접 확인하고 근본 원인과 안전한 수정안을 제시해 주세요.\n\n[1단계 로그 분석 결과]\n{{prev.output}}\n\n다음을 포함해 답변해 주세요:\n1. 실제 코드에서 확인된 근본 원인(파일 경로와 라인 기준)\n2. 최소 변경으로 안전하게 고치는 수정 방안\n3. 재발 방지를 위한 테스트 포인트'
            : 'Using the log analysis from step 1, inspect the codebase in {{cwd}} and propose a safe fix without editing files.\n\n[Step 1 Log Analysis]\n{{prev.output}}\n\nInclude:\n1. Verified root cause in code (with file paths and lines)\n2. Minimal, safe fix plan\n3. Regression test cases to prevent recurrence',
        },
      ],
    },
    {
      id: 'builtin:pr-review',
      builtin: true,
      name: tr('PR 꼼꼼 리뷰 & 코멘트'),
      description: tr('지정한 CLI·모델이 PR의 결함, 엣지 케이스, 유저 사용성을 검토하고 GitHub PR 코멘트로 남겨요'),
      actionLabel: tr('리뷰하고 PR에 댓글 남기기'),
      scope: 'global',
      project: null,
      version: 1,
      inputs: [
        { key: 'pr', label: tr('PR 번호'), kind: 'pr', required: true, defaultValue: '', placeholder: tr('예: 172') },
        { key: 'focus', label: tr('중점 확인 사항 (선택)'), kind: 'text', required: false, defaultValue: '', placeholder: tr('예: 모바일 레이아웃, 권한 누수, 에러 복구 흐름') },
      ],
      steps: [
        {
          id: 'review',
          name: tr('PR 결함 · 사용성 리뷰 및 코멘트 게시'),
          tool: reviewer,
          model: '',
          effort: '',
          perm: 'auto',
          sessionMode: 'new',
          expectArtifact: 'pr_comment',
          approval: null,
          prompt: ko
            ? 'PR #{{pr}}의 변경사항을 꼼꼼하게 리뷰해 주세요.\n중점 확인 사항: {{focus}}\n\n확인 기준:\n1. 기능 결함, 회귀 위험, 엣지 케이스, 보안·권한 문제가 없는지\n2. 실제 유저 사용성(UX), 문구 명확성, 예외 상황 안내가 괜찮은지\n\n검토 내용을 PR #{{pr}}에 GitHub 코멘트(`gh pr comment {{pr}}`)로 남겨 주시고, 마지막 응답에 게시한 코멘트 링크와 핵심 지적 사항(또는 문제 없음 여부)을 요약해 주세요.'
            : 'Thoroughly review PR #{{pr}}.\nFocus areas: {{focus}}\n\nCheck:\n1. Functional bugs, regression risks, edge cases, security/permission issues\n2. End-user UX, clarity of copy, and error/recovery flows\n\nPost your review as a GitHub PR comment (`gh pr comment {{pr}}`), then summarize the posted comment URL and key findings (or confirm no issues found) in your final response.',
        },
      ],
    },
    {
      id: 'builtin:change-review-test',
      builtin: true,
      name: tr('변경사항 점검 → 테스트 보강안'),
      description: tr('현재 브랜치의 변경사항을 먼저 점검하고, 그 결과를 바탕으로 놓친 회귀 테스트와 개선안을 정리해요'),
      actionLabel: tr('변경사항 점검 시작'),
      scope: 'global',
      project: null,
      version: 1,
      inputs: [
        { key: 'scope', label: tr('점검 범위 (선택)'), kind: 'text', required: false, defaultValue: '', placeholder: tr('비워두면 현재 브랜치의 git diff와 최근 커밋을 점검해요') },
      ],
      steps: [
        {
          id: 'inspect',
          name: tr('변경사항 결함 · 사용성 점검'),
          tool: reviewer,
          model: '',
          effort: '',
          perm: 'plan',
          sessionMode: 'new',
          prompt: ko
            ? '현재 작업 폴더({{cwd}}, 브랜치 {{branch}})의 변경사항을 꼼꼼히 점검해 주세요. 파일은 수정하지 마세요.\n점검 범위 힌트: {{scope}}\n\n잠재 결함, 경계 조건 누락, 사용자 경험(UX) 관점의 문제점을 심각도 순으로 정리해 주세요.'
            : 'Thoroughly inspect the current changes in {{cwd}} (branch {{branch}}) without editing files.\nScope hint: {{scope}}\n\nList potential bugs, missing edge cases, and UX issues ordered by severity.',
        },
        {
          id: 'test-plan',
          name: tr('회귀 테스트 · 보강 계획 작성'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'plan',
          sessionMode: 'new',
          prompt: ko
            ? '이전 단계의 점검 결과를 바탕으로 누락된 회귀 테스트 케이스와 우선순위별 보강 계획을 정리해 주세요.\n\n[1단계 점검 결과]\n{{prev.output}}\n\n기존 테스트 구조에 맞춰 어떤 테스트를 추가하면 좋을지 구체적인 시나리오로 제안해 주세요.'
            : 'Based on the inspection findings from step 1, draft missing regression test cases and a prioritized hardening plan.\n\n[Step 1 Findings]\n{{prev.output}}\n\nPropose concrete test scenarios matching this repository\'s existing test conventions.',
        },
      ],
    },
    {
      id: 'builtin:release-summary',
      builtin: true,
      name: tr('변경사항 요약 · 릴리즈 노트'),
      description: tr('최근 커밋과 변경 내역을 사용자와 팀이 바로 읽을 수 있는 요약으로 정리해요'),
      actionLabel: tr('요약 만들기'),
      scope: 'global',
      project: null,
      version: 1,
      inputs: [
        { key: 'range', label: tr('비교 범위 (선택)'), kind: 'text', required: false, defaultValue: '', placeholder: tr('예: main..HEAD 또는 최근 10개 커밋') },
      ],
      steps: [
        {
          id: 'summarize',
          name: tr('변경사항 요약 작성'),
          tool: primary,
          model: '',
          effort: '',
          perm: 'plan',
          sessionMode: 'new',
          prompt: ko
            ? '현재 저장소({{cwd}}, 브랜치 {{branch}})의 변경 내역을 정리해 주세요. 비교 범위: {{range}}\n\n파일은 수정하지 말고 아래 형식으로 간결하고 읽기 쉽게 작성해 주세요:\n- 주요 새 기능\n- 버그 수정 및 개선\n- 주의사항 / 확인이 필요한 항목'
            : 'Summarize the recent changes in {{cwd}} (branch {{branch}}) without editing files. Range: {{range}}\n\nOrganize concisely into:\n- New features\n- Bug fixes & improvements\n- Caveats / follow-ups',
        },
      ],
    },
  ];
}

// ---------- Validation & normalization ----------
const INPUT_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/;

function sanitizeInputs(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.key || '').trim();
    if (!INPUT_KEY_RE.test(key) || seen.has(key)) {
      throw new Error(tr('입력 변수 이름은 영문으로 시작하는 1~32자(영문·숫자·_·-)여야 하고 중복될 수 없어요'));
    }
    seen.add(key);
    const kind = INPUT_KINDS.includes(item.kind) ? item.kind : 'text';
    const options = kind === 'select' && Array.isArray(item.options)
      ? item.options.map((o) => String(o || '').trim()).filter(Boolean).slice(0, 30)
      : undefined;
    out.push({
      key,
      label: clip(String(item.label || key).trim(), 80),
      kind,
      required: Boolean(item.required),
      defaultValue: clip(String(item.defaultValue ?? ''), 2000),
      placeholder: clip(String(item.placeholder ?? ''), 160),
      ...(options ? { options } : {}),
    });
  }
  return out;
}

function sanitizeApproval(raw) {
  if (!raw || typeof raw !== 'object' || !raw.required) return null;
  return {
    required: true,
    autoApprove: Boolean(raw.autoApprove),
    guardCommit: raw.guardCommit !== false,
    label: clip(String(raw.label || '').trim(), 50),
  };
}

function sanitizeSteps(raw) {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error(tr('최소 1개 이상의 실행 단계가 필요해요'));
  if (raw.length > 10) throw new Error(tr('단계는 최대 10개까지 추가할 수 있어요'));
  return raw.map((st, idx) => {
    if (!st || typeof st !== 'object') throw new Error(tr('{n}단계 형식이 올바르지 않아요', { n: idx + 1 }));
    const tool = String(st.tool || '').trim();
    if (!TOOL_IDS.includes(tool)) throw new Error(tr('{n}단계의 CLI가 올바르지 않아요', { n: idx + 1 }));
    const prompt = String(st.prompt || '').trim();
    if (!prompt) throw new Error(tr('{n}단계의 프롬프트를 입력해 주세요', { n: idx + 1 }));
    const rawPerm = st.perm ? String(st.perm).trim() : defaultPermForTool(tool);
    if (!isValidPerm(tool, rawPerm)) throw new Error(tr('{n}단계의 권한 모드를 사용할 수 없어요', { n: idx + 1 }));
    const sessionMode = SESSION_MODES.includes(st.sessionMode) ? st.sessionMode : 'new';
    const expectArtifact = EXPECT_ARTIFACTS.includes(st.expectArtifact) ? st.expectArtifact : '';
    return {
      id: String(st.id || `step-${idx + 1}`).trim() || `step-${idx + 1}`,
      name: clip(String(st.name || tr('{n}단계', { n: idx + 1 })).trim(), 80),
      tool,
      model: clip(String(st.model || '').trim(), 120),
      effort: clip(String(st.effort || '').trim(), 40),
      perm: normalizePerm(tool, rawPerm),
      sessionMode,
      expectArtifact,
      approval: sanitizeApproval(st.approval),
      prompt: clip(prompt, 32000),
    };
  });
}

function sanitizeLoop(raw, stepCount) {
  if (!raw || typeof raw !== 'object' || !raw.enabled) return null;
  const fromStep = raw.fromStep === undefined || raw.fromStep === null || raw.fromStep === '' ? 0 : Number(raw.fromStep);
  const toStep = raw.toStep === undefined || raw.toStep === null || raw.toStep === '' ? Math.max(0, stepCount - 1) : Number(raw.toStep);
  const checkStep = raw.checkStep === undefined || raw.checkStep === null || raw.checkStep === '' ? fromStep : Number(raw.checkStep);
  const maxRounds = raw.maxRounds === undefined || raw.maxRounds === null || raw.maxRounds === '' ? 3 : Number(raw.maxRounds);
  if (!Number.isInteger(fromStep) || !Number.isInteger(toStep) || fromStep < 0 || toStep >= stepCount || fromStep > toStep) {
    throw new Error(tr('반복 구간 단계 범위가 올바르지 않아요'));
  }
  if (!Number.isInteger(checkStep) || checkStep < fromStep || checkStep > toStep) {
    throw new Error(tr('통과 판정 단계는 반복 구간 안에 있어야 해요'));
  }
  if (!Number.isInteger(maxRounds) || maxRounds < 2 || maxRounds > 10) {
    throw new Error(tr('최대 반복 횟수는 2회 이상 10회 이하로 설정해 주세요'));
  }
  return {
    enabled: true,
    fromStep,
    toStep,
    checkStep,
    maxRounds,
    useAiFallback: raw.useAiFallback !== false,
  };
}

function gatedStepChanged(prev, next) {
  if (!prev || !next) return true;
  return prev.tool !== next.tool
    || prev.perm !== next.perm
    || prev.prompt !== next.prompt
    || (prev.model || '') !== (next.model || '')
    || (prev.effort || '') !== (next.effort || '')
    || (prev.approval?.guardCommit !== false) !== (next.approval?.guardCommit !== false)
    || (prev.sessionMode || 'new') !== (next.sessionMode || 'new');
}

function resolveRoutineProject(scope, project) {
  if (scope !== 'project') return null;
  const raw = String(project || '').trim();
  if (!raw) throw new Error(tr('프로젝트 전용 루틴은 프로젝트를 선택해 주세요'));
  const abs = raw.startsWith('~') ? path.join(HOME, raw.slice(1)) : path.resolve(raw);
  const rel = path.relative(HOME, abs);
  if (rel.split(path.sep)[0] === '..' || path.isAbsolute(rel)) throw new Error(tr('홈 디렉터리 밖은 열 수 없어요'));
  return projectRoot(abs) || abs;
}

function pubRoutine(r) {
  if (!r) return null;
  const steps = parseJson(r.steps_json, []);
  const loop = parseJson(r.loop_json, null);
  return {
    id: r.id,
    builtin: false,
    name: r.name,
    description: r.description || '',
    actionLabel: r.action_label || '',
    scope: r.scope || 'global',
    project: r.project || null,
    projectName: r.project ? projectName(r.project) : null,
    inputs: parseJson(r.inputs_json, []),
    steps,
    loop: loop?.enabled ? loop : null,
    version: r.version || 1,
    created: r.created,
    updated: r.updated,
  };
}

// ---------- CRUD ----------
export function listRoutines({ project = null } = {}) {
  const rows = db.prepare('SELECT * FROM routines ORDER BY updated DESC, created DESC').all();
  const mine = rows.map(pubRoutine).filter((r) => !project || r.scope === 'global' || (r.project && sameDir(r.project, project)));
  const starters = builtinRoutines();
  return { routines: mine, starters };
}

export function getRoutine(id) {
  if (!id) return null;
  if (String(id).startsWith('builtin:')) return builtinRoutines().find((r) => r.id === id) || null;
  return pubRoutine(db.prepare('SELECT * FROM routines WHERE id = ?').get(id));
}

export function createRoutine(data) {
  const name = clip(String(data?.name || '').trim(), 80);
  if (!name) throw new Error(tr('루틴 이름을 입력해 주세요'));
  const scope = data?.scope === 'project' ? 'project' : 'global';
  const project = resolveRoutineProject(scope, data?.project);
  const inputs = sanitizeInputs(data?.inputs);
  const steps = sanitizeSteps(data?.steps);
  const loop = sanitizeLoop(data?.loop, steps.length);
  const description = clip(String(data?.description || '').trim(), 240);
  const actionLabel = clip(String(data?.actionLabel || '').trim(), 60);
  const id = crypto.randomUUID();
  const now = Date.now();
  db.prepare(`INSERT INTO routines (id, name, description, action_label, scope, project, inputs_json, steps_json, loop_json, version, created, updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
    id, name, description, actionLabel, scope, project, JSON.stringify(inputs), JSON.stringify(steps), loop ? JSON.stringify(loop) : null, now, now,
  );
  return getRoutine(id);
}

export function updateRoutine(id, data) {
  if (!id || String(id).startsWith('builtin:')) throw new Error(tr('기본 스타터는 직접 수정할 수 없어요. 복제해서 사용해 주세요'));
  const cur = db.prepare('SELECT * FROM routines WHERE id = ?').get(id);
  if (!cur) throw new Error(tr('루틴을 찾을 수 없어요'));
  const name = clip(String(data?.name ?? cur.name).trim(), 80);
  if (!name) throw new Error(tr('루틴 이름을 입력해 주세요'));
  const scope = data?.scope === 'project' ? 'project' : data?.scope === 'global' ? 'global' : cur.scope;
  const project = resolveRoutineProject(scope, data?.project !== undefined ? data.project : cur.project);
  const inputs = data?.inputs !== undefined ? sanitizeInputs(data.inputs) : parseJson(cur.inputs_json, []);
  const prevSteps = parseJson(cur.steps_json, []);
  const steps = data?.steps !== undefined ? sanitizeSteps(data.steps) : prevSteps;

  // Safety (#184 #5): if a gated step's action/tool/permission/prompt changed, reset opt-in autoApprove
  // unless the caller explicitly re-confirmed it after reviewing the edit.
  const autoApproveResetSteps = [];
  if (data?.steps !== undefined && Array.isArray(data.steps)) {
    const prevById = new Map();
    const idCounts = new Map();
    for (const ps of prevSteps) if (ps?.id) idCounts.set(ps.id, (idCounts.get(ps.id) || 0) + 1);
    for (const ps of prevSteps) if (ps?.id && idCounts.get(ps.id) === 1) prevById.set(ps.id, ps);
    steps.forEach((st, idx) => {
      if (!st.approval?.required || !st.approval?.autoApprove) return;
      const rawStep = data.steps[idx];
      const prev = (st.id && prevById.get(st.id)) || prevSteps[idx];
      if (prev?.approval?.required && prev?.approval?.autoApprove && gatedStepChanged(prev, st) && !rawStep?.approval?.reconfirmed) {
        st.approval = { ...st.approval, autoApprove: false };
        autoApproveResetSteps.push(idx);
      }
    });
  }

  let loop;
  if (data?.loop !== undefined) {
    loop = sanitizeLoop(data.loop, steps.length);
  } else {
    const existingLoop = parseJson(cur.loop_json, null);
    loop = existingLoop?.enabled && existingLoop.toStep < steps.length ? existingLoop : null;
  }
  const description = clip(String(data?.description ?? cur.description ?? '').trim(), 240);
  const actionLabel = clip(String(data?.actionLabel ?? cur.action_label ?? '').trim(), 60);
  const now = Date.now();
  db.prepare(`UPDATE routines SET name = ?, description = ?, action_label = ?, scope = ?, project = ?, inputs_json = ?, steps_json = ?, loop_json = ?, version = version + 1, updated = ? WHERE id = ?`).run(
    name, description, actionLabel, scope, project, JSON.stringify(inputs), JSON.stringify(steps), loop ? JSON.stringify(loop) : null, now, id,
  );
  const updated = getRoutine(id);
  if (autoApproveResetSteps.length) updated.autoApproveResetSteps = autoApproveResetSteps;
  return updated;
}

export function deleteRoutine(id) {
  if (!id || String(id).startsWith('builtin:')) throw new Error(tr('기본 스타터는 지울 수 없어요'));
  const res = db.prepare('DELETE FROM routines WHERE id = ?').run(id);
  if (!res.changes) throw new Error(tr('루틴을 찾을 수 없어요'));
  return { ok: true };
}

export function cloneRoutine(id, overrides = {}) {
  const src = getRoutine(id);
  if (!src) throw new Error(tr('루틴을 찾을 수 없어요'));
  const baseName = overrides.name ? String(overrides.name).trim() : `${src.name} (${tr('복사본')})`;
  return createRoutine({
    name: baseName,
    description: overrides.description ?? src.description,
    actionLabel: overrides.actionLabel ?? src.actionLabel,
    scope: overrides.scope ?? (src.builtin ? 'global' : src.scope),
    project: overrides.project ?? src.project,
    inputs: overrides.inputs ?? src.inputs,
    steps: overrides.steps ?? src.steps,
    loop: overrides.loop !== undefined ? overrides.loop : src.loop,
  });
}

// ---------- Template interpolation, output formatting & artifact extraction ----------
const VAR_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * Single-pass template substitution so user values containing `{{...}}` are never double-interpolated.
 */
export function renderTemplate(template, { inputs = {}, prevOutput = '', stepOutputs = [], context = {} } = {}) {
  return String(template || '').replace(VAR_RE, (whole, token) => {
    if (token === 'prev.output') return String(prevOutput ?? '');
    const m = /^steps\.(\d+)\.output$/.exec(token);
    if (m) {
      const idx = Number(m[1]) - 1;
      return idx >= 0 && idx < stepOutputs.length ? String(stepOutputs[idx] ?? '') : '';
    }
    if (token === 'cwd') return String(context.cwd ?? '');
    if (token === 'project') return String(context.project ?? '');
    if (token === 'branch') return String(context.branch ?? '');
    if (token === 'round') return String(context.round ?? 1);
    if (token === 'maxRounds') return String(context.maxRounds ?? 1);
    if (token === 'approved.sha') return String(context.approvedSha ?? '');
    if (token === 'approved.short') return String(context.approvedShort ?? '');
    if (token === 'approved.prUrl') return String(context.approvedPrUrl ?? '');
    if (Object.prototype.hasOwnProperty.call(inputs, token)) return String(inputs[token] ?? '');
    return whole;
  });
}

/** Detect which step-output tokens a prompt references and their raw byte/char lengths. */
export function referencedOutputs(template, { prevOutput = '', stepOutputs = [] } = {}) {
  const refs = [];
  for (const m of String(template || '').matchAll(VAR_RE)) {
    const token = m[1];
    if (token === 'prev.output') refs.push({ token, text: String(prevOutput ?? '') });
    else {
      const sm = /^steps\.(\d+)\.output$/.exec(token);
      if (sm) {
        const idx = Number(sm[1]) - 1;
        refs.push({ token, text: idx >= 0 && idx < stepOutputs.length ? String(stepOutputs[idx] ?? '') : '' });
      }
    }
  }
  return refs;
}

/** Keep both the beginning and the tail of a long output so trailing errors/conclusions are never lost. */
export function headTailClip(text, budget = OUTPUT_BUDGET) {
  const s = String(text || '');
  if (s.length <= budget) return s;
  const headLen = Math.floor(budget * 0.42);
  const tailLen = Math.max(2000, budget - headLen - 200);
  const omitted = s.length - headLen - tailLen;
  return `${s.slice(0, headLen)}\n\n[… ${tr('중간 {n}자 생략 — 앞·뒤 핵심 내용만 전달됨', { n: omitted.toLocaleString() })} …]\n\n${s.slice(-tailLen)}`;
}

/** Extract clickable URLs (PR comments, issues, docs, etc.) from a step's output for quick verification before resume. */
export function extractArtifacts(text) {
  const seen = new Set();
  const out = [];
  const re = /https?:\/\/[^\s<>()[\]"'`,]+/g;
  for (const m of String(text || '').matchAll(re)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (seen.has(url)) continue;
    seen.add(url);
    let kind = 'link';
    let label = url;
    const prComment = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)#issuecomment-(\d+)/.exec(url);
    const prReview = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)#pullrequestreview-(\d+)/.exec(url);
    const prLink = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)(?:$|[/?#])/.exec(url);
    const issueLink = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)(?:$|[/?#])/.exec(url);
    if (prComment) { kind = 'pr_comment'; label = tr('PR #{n} 댓글', { n: prComment[2] }); }
    else if (prReview) { kind = 'pr_review'; label = tr('PR #{n} 리뷰', { n: prReview[2] }); }
    else if (prLink) { kind = 'pr'; label = `PR #${prLink[2]}`; }
    else if (issueLink) { kind = 'issue'; label = `Issue #${issueLink[2]}`; }
    else { try { const u = new URL(url); label = `${u.host}${clip(u.pathname, 36)}`; } catch { label = clip(url, 48); } }
    out.push({ kind, url, label });
    if (out.length >= 12) break;
  }
  return out;
}

// ---------- Loop verdict parsing & AI fallback ----------
const VERDICT_LINE_RE = /^\s*(?:[-*>]?\s*)?(?:`|\*{1,2})?(?:BATON_)?VERDICT(?:\*{1,2}|`)?\s*[:：]\s*(?:`|\*{1,2})?(PASS|RETRY|NEEDS_USER)(?:\*{1,2}|`)?(?:\s*[-—–:|]\s*(.*))?$/i;

function extractBriefSummary(text) {
  const lines = String(text || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !VERDICT_LINE_RE.test(l) && !/^```/.test(l));
  const bullets = lines.filter((l) => /^([-*]|\d+\.)\s+/.test(l));
  const pick = (bullets.length ? bullets.slice(-4) : lines.slice(-3)).join('\n');
  return clip(pick, 380);
}

/**
 * Parse an explicit structured verdict line (`VERDICT: PASS | RETRY | NEEDS_USER`) from step output.
 * Uses the last matching line so earlier mentions of the format or revised conclusions are handled accurately.
 */
export function parseVerdict(text) {
  const lines = String(text || '').split('\n');
  let matched = null;
  for (const line of lines) {
    const m = VERDICT_LINE_RE.exec(line);
    if (m) {
      const verdict = m[1].toUpperCase();
      const trailing = String(m[2] || '').replace(/[`*]+$/g, '').trim();
      matched = { verdict, summary: clip(trailing, 380) };
    }
  }
  if (!matched) return null;
  if (!matched.summary && matched.verdict !== 'PASS') matched.summary = extractBriefSummary(text);
  return { ...matched, source: 'marker' };
}

async function classifyVerdict(text, tool, { useAiFallback = true } = {}) {
  const explicit = parseVerdict(text);
  if (explicit) return explicit;
  const fallbackSummary = extractBriefSummary(text);
  if (!useAiFallback || !String(text || '').trim()) {
    return { verdict: 'UNCLEAR', source: null, summary: fallbackSummary };
  }
  const sample = headTailClip(text, 16_000);
  const prompt = `Classify the following AI routine step output into one verdict for a conditional loop.\nReturn ONLY a single valid JSON object with no markdown fences or commentary:\n{"verdict":"PASS"|"RETRY"|"NEEDS_USER"|"UNCLEAR","summary":"one concise sentence describing unresolved items or needed decision (empty string if PASS)"}\n\nRules:\n- PASS: review/tests explicitly passed with no blocking issues left.\n- RETRY: concrete bugs, test failures, or requested changes remain for the next step to fix.\n- NEEDS_USER: asks for a human product/design decision or reports an external blocker only a human can resolve.\n- UNCLEAR: ambiguous, incomplete, or cannot be confidently classified.\n\n[Step Output]\n${sample}`;
  try {
    const s = getSettings();
    const clsTool = binFor(s.memoryTool) ? s.memoryTool : (binFor(tool) ? tool : defaultTool());
    const clsModel = clsTool === s.memoryTool ? (s.memoryModel || undefined) : undefined;
    const raw = await oneShot({ tool: clsTool, model: clsModel, prompt, timeoutMs: 45_000, failLabel: tr('판정 분류 실패') });
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const j = JSON.parse(raw.slice(start, end + 1));
      const v = String(j.verdict || '').toUpperCase();
      if (VERDICTS.includes(v)) {
        return {
          verdict: v,
          source: 'ai_fallback',
          summary: clip(String(j.summary || '').trim(), 380) || (v === 'PASS' ? '' : fallbackSummary),
        };
      }
    }
  } catch { /* fall through to UNCLEAR */ }
  return { verdict: 'UNCLEAR', source: 'ai_fallback', summary: fallbackSummary };
}

/**
 * Parse a `pr` input: `189`, `#189` or a pasted PR URL. A URL keeps its repository so the lookup and the
 * comment-link check stay on that PR even when the work folder belongs to another repository.
 */
export function prRefOf(raw) {
  const s = String(raw ?? '').trim();
  const num = /^#?0*(\d+)$/.exec(s);
  if (num) return { number: num[1] || '0', url: '' };
  const m = /^(https?:\/\/[^/\s]+)\/([^/\s]+)\/([^/\s]+)\/pull\/0*(\d+)(?:[/?#]\S*)?$/i.exec(s);
  if (m) return { number: m[4] || '0', url: `${m[1].toLowerCase()}/${m[2]}/${m[3]}/pull/${m[4] || '0'}` };
  return null;
}

export function prNumberOf(raw) {
  return prRefOf(raw)?.number || '';
}

function routinePrRef(snapshot, inputs) {
  const prInput = (snapshot?.inputs || []).find((x) => x.kind === 'pr');
  return prInput ? prRefOf(inputs?.[prInput.key]) : null;
}

const samePrUrl = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.host.toLowerCase() === y.host.toLowerCase()
      && x.pathname.replace(/\/+$/, '').toLowerCase() === y.pathname.replace(/\/+$/, '').toLowerCase();
  } catch { return false; }
};

/** Inspect the live target commit (PR headRefOid when a PR input is present, otherwise local git HEAD). */
export async function inspectTargetCommit(cwd, inputs = {}, snapshot = {}) {
  return (await resolveTargetCommit(cwd, inputs, snapshot)).commit;
}

/**
 * Same as inspectTargetCommit, plus why it failed:
 *  - `pr_invalid`: the PR input holds no PR number or URL
 *  - `pr_lookup`: gh could not read that PR (or answered for a different one)
 *  - `no_git`: no PR input and the folder has no commit at all (not a repository / empty repository):
 *    there is nothing to pin, so commit guards don't apply
 *  - `git_head`: git failed for another reason
 */
async function resolveTargetCommit(cwd, inputs = {}, snapshot = {}) {
  if (!cwd) return { commit: null, cause: 'no_git', message: '' };
  const prInput = (snapshot?.inputs || []).find((x) => x.kind === 'pr');
  if (prInput) {
    const rawPr = String(inputs?.[prInput.key] || '').trim();
    const ref = prRefOf(rawPr);
    if (!ref) return { commit: null, cause: 'pr_invalid', message: clip(rawPr, 120), prNumber: null };
    let message = '';
    try {
      const { stdout } = await execFileP(
        'gh',
        ['pr', 'view', ref.url || ref.number, '--json', 'number,title,url,headRefOid,headRefName,state'],
        { cwd, timeout: 15_000 },
      );
      const j = JSON.parse(stdout);
      const sha = String(j?.headRefOid || '').trim();
      if (validCommitSha(sha) && j.url && String(j.number) === ref.number && (!ref.url || samePrUrl(j.url, ref.url))) {
        return { commit: {
          sha,
          short: sha.slice(0, 7),
          subject: '',
          branch: String(j.headRefName || ''),
          prNumber: String(j.number),
          prTitle: String(j.title || ''),
          prUrl: String(j.url),
          prState: String(j.state || ''),
          source: 'pr',
        } };
      }
      message = tr('GitHub 응답에서 PR #{n}의 최신 커밋을 확인하지 못했어요', { n: ref.number });
    } catch (e) {
      message = e.killed || e.signal
        ? tr('GitHub 응답이 15초 안에 오지 않았어요')
        : clip(String(e.stderr || e.message || '').trim().split('\n').filter(Boolean).at(-1) || '', 200);
    }
    return { commit: null, cause: 'pr_lookup', message, prNumber: ref.number };
  }
  try {
    const [{ stdout: shaOut }, { stdout: subjOut }, { stdout: brOut }] = await Promise.all([
      execFileP('git', ['rev-parse', '--verify', 'HEAD'], { cwd, timeout: 2500 }),
      execFileP('git', ['log', '-1', '--pretty=%s'], { cwd, timeout: 2500 }).catch(() => ({ stdout: '' })),
      execFileP('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, timeout: 2500 }).catch(() => ({ stdout: '' })),
    ]);
    const sha = shaOut.trim();
    if (!validCommitSha(sha)) return { commit: null, cause: 'git_head', message: '' };
    return { commit: {
      sha,
      short: sha.slice(0, 7),
      subject: clip(subjOut.trim(), 120),
      branch: brOut.trim(),
      prNumber: null,
      prTitle: '',
      prUrl: '',
      prState: '',
      source: 'git',
    } };
  } catch (e) {
    // Not a repository, or a repository without any commit yet: there is no commit to pin.
    const err = String(e.stderr || e.message || '');
    if (e.code === 'ENOENT' || /not a git repository|unknown revision|needed a single revision|ambiguous argument/i.test(err)) {
      return { commit: null, cause: 'no_git', message: '' };
    }
    return { commit: null, cause: 'git_head', message: clip(err.trim().split('\n').filter(Boolean).at(-1) || '', 200) };
  }
}

function validCommitSha(sha) {
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(sha);
}

function sameCommitTarget(a, b) {
  return Boolean(a?.sha && b?.sha && a.sha === b.sha && a.source === b.source && a.prUrl === b.prUrl);
}

/**
 * Does this step record "the reviewed commit" that a later guarded approval compares against?
 *  - In a loop: the check step (the user picked it as the judge).
 *  - Without a loop: the step right before an approval, but only when it is read-only. A step that may write
 *    (e.g. "fix and push" → "merge") changes the commit itself, so pinning its start would block every approval.
 *    Such routines still get the approval-time guard: the approved commit must still be the head when the step starts.
 */
function reviewPinsCommit(snapshot, stepIndex) {
  const steps = snapshot.steps || [];
  const loop = snapshot.loop?.enabled ? snapshot.loop : null;
  const step = steps[stepIndex];
  const isReview = loop
    ? stepIndex === loop.checkStep
    : Boolean(step && !step.approval?.required && steps[stepIndex + 1]?.approval?.required && permTier(step.tool, step.perm) === 'plan');
  return isReview && steps.slice(stepIndex + 1).some((s) => s.approval?.required && s.approval.guardCommit !== false);
}

/** The commit-pinning review step to re-run for a new commit: the loop's check step, else the last pinning step before `idx`. */
function reviewStepBefore(snapshot, idx) {
  const loop = snapshot.loop?.enabled ? snapshot.loop : null;
  if (loop) return loop.checkStep;
  for (let i = Math.min(idx, (snapshot.steps || []).length) - 1; i >= 0; i--) if (reviewPinsCommit(snapshot, i)) return i;
  return 0;
}

/** A PR comment/review link counts only for this run's PR: same URL when known, else the same PR number. */
function matchesPrArtifact(artifact, target, ref = null) {
  if (artifact.kind !== 'pr_comment' && artifact.kind !== 'pr_review') return false;
  const prUrl = target?.prUrl || ref?.url || '';
  if (prUrl) return samePrUrl(artifact.url.split('#')[0], prUrl);
  if (ref?.number) return new RegExp(`/pull/0*${ref.number}$`).test(new URL(artifact.url).pathname);
  return true;
}

// ---------- Git fingerprint & context inspection ----------
async function gitFingerprint(cwd) {
  if (!cwd) return null;
  try {
    const [{ stdout: head }, { stdout: status }] = await Promise.all([
      execFileP('git', ['rev-parse', 'HEAD'], { cwd, timeout: 3000 }).catch(() => ({ stdout: '' })),
      execFileP('git', ['status', '--porcelain'], { cwd, timeout: 3000 }),
    ]);
    const h = head.trim();
    const lines = status.split('\n').map((l) => l.trimEnd()).filter(Boolean).sort();
    // `git status --porcelain` alone can't see a second edit to an already-modified file: add size + mtime per path.
    const files = lines.slice(0, 2000).map((line) => {
      const rel = line.slice(3).split(' -> ').pop().replace(/^"(.*)"$/, '$1');
      try {
        const st = fs.statSync(path.join(cwd, rel));
        return `${line}\t${st.size}:${Math.round(st.mtimeMs)}`;
      } catch {
        return `${line}\t-`;
      }
    });
    return JSON.stringify({ head: h, files });
  } catch {
    return null;
  }
}

function diffGitFingerprint(prevRaw, curRaw) {
  if (!prevRaw || !curRaw || prevRaw === curRaw) return null;
  const prev = parseJson(prevRaw, null);
  const cur = parseJson(curRaw, null);
  if (!prev || !cur) return null;
  const prevSet = new Set(prev.files || []);
  const curSet = new Set(cur.files || []);
  const changed = [];
  for (const f of curSet) if (!prevSet.has(f)) changed.push(f);
  for (const f of prevSet) if (!curSet.has(f)) changed.push(f);
  if (prev.head === cur.head && !changed.length) return null;
  const label = (f) => String(f).split('\t')[0];
  return {
    prevHead: prev.head ? prev.head.slice(0, 7) : '',
    curHead: cur.head ? cur.head.slice(0, 7) : '',
    headChanged: prev.head !== cur.head,
    changed: [...new Set(changed.map(label))].slice(0, 20),
  };
}

async function detectCurrentPr(cwd) {
  if (!cwd) return null;
  try {
    const { stdout } = await execFileP('gh', ['pr', 'view', '--json', 'number,title,url,headRefName,state,headRefOid'], { cwd, timeout: 2500 });
    const j = JSON.parse(stdout);
    if (!j?.number) return null;
    return {
      number: String(j.number),
      title: String(j.title || ''),
      url: String(j.url || ''),
      branch: String(j.headRefName || ''),
      state: String(j.state || ''),
      headSha: j.headRefOid ? String(j.headRefOid) : '',
      headShort: j.headRefOid ? String(j.headRefOid).slice(0, 7) : '',
    };
  } catch {
    return null;
  }
}

async function detectRepoSlug(cwd) {
  if (!cwd) return null;
  try {
    const { stdout } = await execFileP('git', ['remote', 'get-url', 'origin'], { cwd, timeout: 2000 });
    const raw = stdout.trim();
    const m = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(raw);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

/** Preflight context for launching a routine: folder, repo, branch, current PR and recent sessions in that folder. */
export async function inspectRoutineContext({ cwd, sessionKey = null } = {}) {
  const folder = cwd && fs.existsSync(cwd) ? cwd : null;
  const proj = folder ? (projectRoot(folder) || folder) : null;
  const [git, pr, repo, allSessions] = await Promise.all([
    folder ? gitInfo(folder, { fresh: true }).catch(() => null) : Promise.resolve(null),
    folder ? detectCurrentPr(folder) : Promise.resolve(null),
    folder ? detectRepoSlug(folder) : Promise.resolve(null),
    decoratedSessions({ includeHidden: false }).catch(() => []),
  ]);
  const folderSessions = folder
    ? allSessions
      .filter((s) => s.cwd && sameDir(s.cwd, folder))
      .slice(0, 12)
      .map((s) => ({
        key: s.key, tool: s.tool, id: s.id, title: s.title, updated: s.updated,
        running: Boolean(s.running || activeRunFor(s.key)),
        model: s.model || null,
      }))
    : [];
  let originSession = null;
  if (sessionKey) {
    originSession = folderSessions.find((s) => s.key === sessionKey) || null;
    if (!originSession) {
      const idx = String(sessionKey).indexOf(':');
      if (idx > 0) {
        const s = await findSession(sessionKey.slice(0, idx), sessionKey.slice(idx + 1)).catch(() => null);
        if (s) originSession = { key: s.key, tool: s.tool, id: s.id, title: sessionTitle(s.key, s.title), updated: s.updated, running: Boolean(activeRunFor(s.key)), model: s.model || null };
      }
    }
  }
  return {
    cwd: folder,
    cwdDisplay: folder ? shortHome(folder) : '',
    project: proj,
    projectName: proj ? projectName(proj) : '',
    repo,
    branch: git?.branch || null,
    dirtyCount: git?.changed?.length || 0,
    pr,
    originSession,
    sessions: folderSessions,
  };
}

// ---------- Run serialization & queries ----------
function pubStep(row, { lite = false } = {}) {
  const active = row.run_id ? getRun(row.run_id) : null;
  return {
    id: row.id,
    routineRunId: row.routine_run_id,
    stepIndex: row.step_index,
    round: row.round || 1,
    attempt: row.attempt,
    stepName: row.step_name,
    tool: row.tool,
    model: row.model || '',
    effort: row.effort || '',
    perm: row.perm,
    sessionMode: row.session_mode,
    sessionKey: row.session_key || null,
    runId: row.run_id || null,
    live: Boolean(active && active.status === 'running'),
    status: row.status,
    ...(lite ? {} : { renderedPrompt: row.rendered_prompt || '', outputText: row.output_text || '' }),
    promptLength: row.prompt_length ?? (row.rendered_prompt || '').length,
    outputLength: row.output_length ?? (row.output_text || '').length,
    outputClipped: Boolean(row.output_clipped),
    artifacts: parseJson(row.artifacts_json, []),
    verdict: row.verdict || null,
    verdictSource: row.verdict_source || null,
    verdictSummary: row.verdict_summary || '',
    approval: parseJson(row.approval_json, null),
    error: row.error || null,
    started: row.started,
    ended: row.ended,
  };
}

function pubRun(row, { withSteps = false, lite = false } = {}) {
  if (!row) return null;
  const snapshot = parseJson(row.snapshot_json, { steps: [], inputs: [], loop: null });
  const totalSteps = Array.isArray(snapshot.steps) ? snapshot.steps.length : 0;
  const loop = snapshot.loop?.enabled ? snapshot.loop : null;
  const maxRounds = loop ? (row.max_rounds_override || loop.maxRounds || 1) : 1;
  const out = {
    id: row.id,
    routineId: row.routine_id,
    routineName: row.routine_name,
    routineVersion: row.routine_version,
    status: row.status,
    pauseReason: row.pause_reason || null,
    pauseDetail: parseJson(row.pause_detail, null),
    cwd: row.cwd,
    cwdDisplay: shortHome(row.cwd),
    project: row.project || null,
    projectName: row.project ? projectName(row.project) : projectName(row.cwd),
    originSessionKey: row.origin_session_key || null,
    ...(withSteps ? { inputs: parseJson(row.inputs_json, {}), snapshot } : {}),
    currentStep: row.current_step,
    totalSteps,
    currentRound: row.current_round || 1,
    maxRounds,
    hasLoop: Boolean(loop),
    reviewedCommit: parseJson(row.reviewed_commit_json, null),
    approvedSha: row.approved_sha || null,
    loopBypassed: Boolean(row.loop_bypassed),
    error: row.error || null,
    created: row.created,
    updated: row.updated,
    ended: row.ended,
  };
  if (withSteps) {
    const columns = lite
      ? `id, routine_run_id, step_index, round, attempt, step_name, tool, model, effort, perm, session_mode, session_key,
         run_id, status, output_clipped, artifacts_json, verdict, verdict_source, verdict_summary, approval_json, error, started, ended,
         length(rendered_prompt) AS prompt_length, length(output_text) AS output_length`
      : '*';
    const rows = db.prepare(`SELECT ${columns} FROM routine_run_steps WHERE routine_run_id = ? ORDER BY round, step_index, attempt`).all(row.id);
    out.steps = rows.map((r) => pubStep(r, { lite }));
    out.pauseRequested = pendingPause.has(row.id);
  } else {
    // Summary metadata for list cards: last completed/active step
    const last = db.prepare('SELECT step_index, round, step_name, tool, status, session_key, verdict FROM routine_run_steps WHERE routine_run_id = ? ORDER BY round DESC, step_index DESC, attempt DESC LIMIT 1').get(row.id);
    if (last) out.lastStep = { stepIndex: last.step_index, round: last.round || 1, stepName: last.step_name, tool: last.tool, status: last.status, sessionKey: last.session_key || null, verdict: last.verdict || null };
  }
  return out;
}

export function listRoutineRuns({ routineId = null, status = null, limit = 30 } = {}) {
  const where = [];
  const params = [];
  if (routineId) { where.push('routine_id = ?'); params.push(routineId); }
  if (status) { where.push('status = ?'); params.push(status); }
  const lim = Math.min(100, Math.max(1, Number(limit) || 30));
  const sql = `SELECT * FROM routine_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created DESC LIMIT ?`;
  return db.prepare(sql).all(...params, lim).map((r) => pubRun(r, { withSteps: false }));
}

export function getRoutineRun(id, { lite = false } = {}) {
  const row = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(id);
  return pubRun(row, { withSteps: true, lite });
}

/** Full prompt/output of one step attempt (the timeline loads these only when a fold is opened). */
export function getRoutineRunStep(routineRunId, stepRowId) {
  const row = db.prepare('SELECT * FROM routine_run_steps WHERE id = ? AND routine_run_id = ?').get(stepRowId, routineRunId);
  return row ? pubStep(row) : null;
}

// ---------- In-memory runtime tracking ----------
const activeSteps = new Map();   // runner runId -> { routineRunId, stepRowId, stepIndex, blocks, curBlock, releaseWorkspace }
const pendingPause = new Set();  // routineRunId -> user asked to pause after current step finishes
const launching = new Set();     // routineRunId whose next step is being prepared (blocks a second continue/retry)

/** Serialize launches per routine run: a double tap on "continue" must not start the same step twice. */
async function withLaunchLock(routineRunId, fn) {
  if (launching.has(routineRunId)) throw Object.assign(new Error(tr('이미 다음 단계를 준비하고 있어요. 잠시 후 다시 확인해 주세요')), { code: 'BUSY' });
  launching.add(routineRunId);
  try { return await fn(); } finally { launching.delete(routineRunId); }
}

function setRunRow(id, patch) {
  const keys = Object.keys(patch);
  if (!keys.length) return;
  patch.updated = Date.now();
  const cols = Object.keys(patch);
  db.prepare(`UPDATE routine_runs SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ? AND status != 'canceled'`).run(...cols.map((k) => patch[k]), id);
}

function isCanceled(id) {
  return db.prepare('SELECT status FROM routine_runs WHERE id = ?').get(id)?.status === 'canceled';
}

function setStepRow(id, patch) {
  const cols = Object.keys(patch);
  if (!cols.length) return;
  db.prepare(`UPDATE routine_run_steps SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...cols.map((k) => patch[k]), id);
}

function latestStepOutputs(routineRunId, totalSteps, prompt, round, stepIndex, loop = null) {
  const out = Array(totalSteps).fill('');
  const indices = new Set();
  let usesPrevious = false;
  for (const match of prompt.matchAll(VAR_RE)) {
    if (match[1] === 'prev.output') usesPrevious = true;
    const step = /^steps\.(\d+)\.output$/.exec(match[1]);
    if (step) {
      const index = Number(step[1]) - 1;
      if (index >= 0 && index < totalSteps) indices.add(index);
    }
  }
  if (indices.size) {
    const lookup = db.prepare(`SELECT output_text FROM routine_run_steps WHERE rowid = (
      SELECT rowid FROM routine_run_steps WHERE routine_run_id = ? AND status = 'completed' AND step_index = ?
        AND (round < ? OR (round = ? AND step_index < ?)) ORDER BY round DESC, attempt DESC LIMIT 1
    )`);
    for (const index of indices) out[index] = lookup.get(routineRunId, index, round, round, stepIndex)?.output_text || '';
  }
  return { stepOutputs: out, prevRaw: usesPrevious ? lastCompletedOutput(routineRunId, round, stepIndex, loop) : '' };
}

/**
 * `{{prev.output}}`: the most recent completed output of an earlier step (lower index), so a step that is re-entered
 * mid-round (review of a new commit) still gets what came before it, and an early PASS hands the review to the
 * post-loop step. Only the first loop step of round 2+ looks at the previous round's last step (the loop wrap).
 */
function lastCompletedOutput(routineRunId, round, stepIndex, loop = null) {
  const wraps = Boolean(loop && stepIndex === loop.fromStep && round > 1);
  const row = db.prepare(
    `SELECT output_text FROM routine_run_steps WHERE routine_run_id = ? AND status = 'completed'
      AND (round < ? OR (round = ? AND step_index < ?)) ${wraps ? '' : 'AND step_index < ?'}
      ORDER BY round DESC, step_index DESC, attempt DESC LIMIT 1`,
  ).get(routineRunId, round, round, stepIndex, ...(wraps ? [] : [stepIndex]));
  return row?.output_text || '';
}

/**
 * Session for a `reuse` step: this step's own session from an earlier round/attempt first, otherwise the latest
 * session of an earlier step with the same CLI. Later steps are never picked, so in a loop the round-2 review
 * or test step does not continue inside the round-1 fix step's session (which may be the user's chat session).
 */
function reuseSessionFor(routineRunId, stepIndex, tool) {
  const row = db.prepare(`SELECT session_key FROM routine_run_steps
    WHERE routine_run_id = ? AND tool = ? AND session_key IS NOT NULL AND step_index <= ?
    ORDER BY (step_index = ?) DESC, round DESC, step_index DESC, attempt DESC LIMIT 1`).get(routineRunId, tool, stepIndex, stepIndex);
  return row?.session_key || null;
}

function latestFixSessionKey(routineRunId, loop, originSessionKey) {
  if (loop?.enabled) {
    const row = db.prepare(
      'SELECT session_key FROM routine_run_steps WHERE routine_run_id = ? AND step_index >= ? AND step_index <= ? AND step_index != ? AND session_key IS NOT NULL ORDER BY round DESC, step_index DESC, attempt DESC LIMIT 1',
    ).get(routineRunId, loop.fromStep, loop.toStep, loop.checkStep);
    if (row?.session_key) return row.session_key;
  }
  return originSessionKey || null;
}

function notifyRoutine(runRow, { kind, title, body }) {
  const url = `/#/routines/run/${encodeURIComponent(runRow.id)}`;
  const tag = `routine-${runRow.id}`;
  const settings = getSettings();
  if (settings.notifyOnRunDone) {
    notify({ kind, title, body, url, tag }).catch(() => {});
  } else {
    addEvent(kind, title, body, url, { quiet: true });
  }
}

async function summarizeOutput(text, tool, budget = OUTPUT_BUDGET) {
  const sample = headTailClip(text, 60_000);
  const prompt = `Summarize the following previous routine step output concisely for the next AI agent step. Preserve all file paths, line numbers, error messages, URLs/links, decisions, and concrete action items without dropping trailing failures:\n\n${sample}`;
  try {
    const s = getSettings();
    const sumTool = binFor(s.memoryTool) ? s.memoryTool : (binFor(tool) ? tool : defaultTool());
    const sumModel = sumTool === s.memoryTool ? (s.memoryModel || undefined) : undefined;
    return { text: await oneShot({ tool: sumTool, model: sumModel, prompt, timeoutMs: 90_000, failLabel: tr('결과 요약 실패') }), fallback: false };
  } catch {
    return { text: headTailClip(text, budget), fallback: true };
  }
}

/** The last verdict of the loop's check step: what was still open when the user left the loop without a PASS. */
function lastLoopVerdict(routineRunId, loop) {
  if (!loop) return null;
  const row = db.prepare(`SELECT round, verdict, verdict_summary, session_key FROM routine_run_steps
    WHERE routine_run_id = ? AND step_index = ? AND verdict IS NOT NULL ORDER BY round DESC, attempt DESC LIMIT 1`).get(routineRunId, loop.checkStep);
  return row ? { round: row.round || 1, verdict: row.verdict, summary: row.verdict_summary || '', sessionKey: row.session_key || null } : null;
}

/** Completion notice for a run that left its loop without a PASS verdict: never reported as a plain success. */
function unresolvedDoneNotice(runRow, round) {
  return {
    kind: 'routine_done',
    title: `⚠️ ${tr('통과 판정 없이 완료')} · ${clip(runRow.routine_name, 36)}`,
    body: tr('{rounds}라운드 반복에서 통과 판정이 나오지 않은 채 끝났어요. 남은 항목을 확인해 주세요', { rounds: round }),
  };
}

// ---------- Step execution & loop/gate state machine ----------
async function executeStep(routineRunId, stepIndex, { round = null, forceContinue = false, outputMode = null, approvedCommit = null, includeResult = true } = {}) {
  const result = () => includeResult ? getRoutineRun(routineRunId, { lite: true }) : null;
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!runRow) throw new Error(tr('루틴 실행 기록을 찾을 수 없어요'));
  if (runRow.status === 'canceled') return result();
  const snapshot = parseJson(runRow.snapshot_json, { steps: [], inputs: [], loop: null });
  const steps = snapshot.steps || [];
  const loop = snapshot.loop?.enabled ? snapshot.loop : null;
  const curRound = round || runRow.current_round || 1;
  const maxRounds = loop ? (runRow.max_rounds_override || loop.maxRounds || 1) : 1;

  if (stepIndex >= steps.length) {
    setRunRow(routineRunId, { status: 'completed', pause_reason: null, pause_detail: null, ended: Date.now(), current_step: steps.length, current_round: curRound, approved_sha: null, pending_approval_json: null });
    notifyRoutine(runRow, runRow.loop_bypassed ? unresolvedDoneNotice(runRow, curRound) : {
      kind: 'routine_done',
      title: `✅ ${tr('루틴 완료')} · ${clip(runRow.routine_name, 40)}`,
      body: loop
        ? tr('{rounds}라운드 · {n}개 단계를 마쳤어요', { rounds: curRound, n: steps.length })
        : tr('{n}개 단계를 모두 마쳤어요', { n: steps.length }),
    });
    return result();
  }

  const step = steps[stepIndex];
  const cwd = runRow.cwd;
  assertWorkspaceUsable(cwd);
  if (!fs.existsSync(cwd)) throw new Error(tr('작업 폴더가 없어요: {p}', { p: shortHome(cwd) }));
  const inputs = parseJson(runRow.inputs_json, {});

  let guardCommit = step.approval?.required && step.approval.guardCommit !== false;
  let pinsReview = reviewPinsCommit(snapshot, stepIndex);
  const pauseForCommit = (reason, current = null, expected = null, lookup = null) => {
    if (isCanceled(routineRunId)) return result();
    setRunRow(routineRunId, {
      status: 'paused',
      current_step: stepIndex,
      current_round: curRound,
      pause_reason: reason,
      pause_detail: JSON.stringify({
        stepIndex,
        round: curRound,
        stepName: step.name,
        tool: step.tool,
        perm: step.perm,
        actionLabel: step.approval?.label || '',
        expectedSha: expected?.sha || '',
        expectedSubject: expected?.subject || '',
        currentSha: current?.sha || '',
        currentSubject: current?.subject || '',
        prNumber: current?.prNumber || expected?.prNumber || null,
        prTitle: current?.prTitle || expected?.prTitle || '',
        prUrl: current?.prUrl || expected?.prUrl || '',
        currentCommit: current,
        hasLoop: Boolean(loop),
        hasReview: Boolean(runRow.reviewed_commit_json),
        ...(runRow.loop_bypassed ? { loopBypassed: true, unresolved: lastLoopVerdict(routineRunId, loop) } : {}),
        ...(lookup ? { cause: lookup.cause, message: lookup.message || '', prInput: lookup.cause === 'pr_invalid' ? lookup.message : '' } : {}),
        ...(lookup?.prNumber ? { prNumber: lookup.prNumber } : {}),
      }),
      ...(reason === 'approval_stale' ? { approved_sha: null, pending_approval_json: null } : {}),
    });
    notifyRoutine(runRow, {
      kind: 'routine_paused',
      title: reason === 'approval_stale' ? tr('새 커밋 감지 · 승인 보류') : tr('대상 커밋 확인 필요'),
      body: reason === 'approval_stale'
        ? tr('검토한 커밋({a})과 최신 커밋({b})이 달라 실행을 멈췄어요', { a: expected.short, b: current.short })
        : lookup?.cause === 'pr_invalid'
          ? tr('PR 입력값에서 PR 번호를 찾지 못해 「{step}」 실행을 멈췄어요', { step: step.name })
          : lookup?.cause === 'pr_lookup'
            ? tr('GitHub에서 PR #{n} 정보를 가져오지 못해 「{step}」 실행을 멈췄어요', { n: lookup.prNumber, step: step.name })
            : tr('대상 커밋을 확인할 수 없어 「{step}」 실행을 멈췄어요', { step: step.name }),
    });
    return result();
  };

  const pending = parseJson(runRow.pending_approval_json, null);
  let effectiveApproval = approvedCommit || (pending?.stepIndex === stepIndex && pending.round === curRound ? pending : null);
  // Only commit-pinning reviews and guarded approvals look up the head; other steps (a plain "post a PR comment")
  // start right away and their links are matched against the PR input.
  let liveCommit = null;
  if (pinsReview || guardCommit) {
    const lookup = await resolveTargetCommit(cwd, inputs, snapshot);
    liveCommit = lookup.commit;
    if (isCanceled(routineRunId)) return result();
    if (lookup.cause === 'no_git') {
      // A folder without any commit (logs, docs, a new project): nothing to pin, the approval itself still applies.
      guardCommit = false;
      pinsReview = false;
    } else if (!liveCommit) {
      return pauseForCommit('commit_unavailable', null, null, lookup);
    }
    if (guardCommit && effectiveApproval && !sameCommitTarget(effectiveApproval.target, liveCommit)) {
      return pauseForCommit('approval_stale', liveCommit, effectiveApproval.target);
    }
  }
  const reviewTarget = pinsReview ? liveCommit : null;

  if (step.approval?.required && !effectiveApproval) {
    const reviewedCommit = parseJson(runRow.reviewed_commit_json, null);
    if (guardCommit && reviewedCommit && !sameCommitTarget(reviewedCommit, liveCommit)) {
      return pauseForCommit('approval_stale', liveCommit, reviewedCommit);
    }

    if (step.approval.autoApprove && !runRow.loop_bypassed) {
      effectiveApproval = { mode: 'auto', target: guardCommit ? liveCommit : null, at: Date.now() };
    } else {
      const targetCommit = guardCommit ? liveCommit : null;
      setRunRow(routineRunId, {
        status: 'paused',
        current_step: stepIndex,
        current_round: curRound,
        pause_reason: 'awaiting_approval',
        pause_detail: JSON.stringify({
          stepIndex,
          round: curRound,
          stepName: step.name,
          tool: step.tool,
          perm: step.perm,
          actionLabel: step.approval.label || '',
          guardCommit,
          commit: targetCommit,
          reviewedCommit,
          loopBypassed: Boolean(runRow.loop_bypassed),
          ...(runRow.loop_bypassed ? { unresolved: lastLoopVerdict(routineRunId, loop) } : {}),
        }),
      });
      notifyRoutine(runRow, {
        kind: 'routine_paused',
        title: '🔐 ' + tr('루틴 승인 필요') + ' · ' + clip(runRow.routine_name, 36),
        body: targetCommit
          ? tr('{target} · 「{step}」 실행 전 확인이 필요해요', {
            target: targetCommit.prNumber ? 'PR #' + targetCommit.prNumber + ' (' + targetCommit.short + ')' : targetCommit.short,
            step: step.name,
          })
          : tr('「{step}」 단계 실행 전 확인이 필요해요', { step: step.name }),
      });
      return result();
    }
  }
  if (effectiveApproval) {
    effectiveApproval = {
      ...effectiveApproval,
      sha: effectiveApproval.target?.sha || '',
      short: effectiveApproval.target?.short || '',
      stepIndex,
      round: curRound,
    };
    setRunRow(routineRunId, { approved_sha: effectiveApproval.sha, pending_approval_json: JSON.stringify(effectiveApproval) });
  }

  // Resolve target session for this step
  let targetSessionId = null;
  let targetSessionKey = null;
  if (step.sessionMode === 'current' && runRow.origin_session_key) {
    const idx = runRow.origin_session_key.indexOf(':');
    const oTool = idx > 0 ? runRow.origin_session_key.slice(0, idx) : '';
    const oId = idx > 0 ? runRow.origin_session_key.slice(idx + 1) : '';
    if (oTool === step.tool && oId) {
      targetSessionId = oId;
      targetSessionKey = runRow.origin_session_key;
    }
  } else if (step.sessionMode === 'reuse') {
    const prevKey = reuseSessionFor(routineRunId, stepIndex, step.tool);
    if (prevKey) {
      const idx = prevKey.indexOf(':');
      targetSessionId = prevKey.slice(idx + 1);
      targetSessionKey = prevKey;
    }
  }

  const isWriteStep = permTier(step.tool, step.perm) !== 'plan';

  const pauseIfBusy = () => {
    const target = targetSessionKey ? activeRunFor(targetSessionKey) : null;
    const other = !target && isWriteStep && (!forceContinue || effectiveApproval)
      ? listRuns().find((r) => r.status === 'running' && r.cwd && sameDir(r.cwd, cwd) && activeSteps.get(r.id)?.routineRunId !== routineRunId)
      : null;
    const busy = target || other;
    if (!busy) return false;

    setRunRow(routineRunId, {
      status: 'paused',
      current_step: stepIndex,
      current_round: curRound,
      pause_reason: 'conflict_busy',
      pause_detail: JSON.stringify({
        reason: target ? 'target_session' : 'same_folder',
        stepIndex,
        round: curRound,
        sessionKey: target ? targetSessionKey : (busy.sessionId ? busy.tool + ':' + busy.sessionId : null),
        runId: busy.id,
        tool: busy.tool,
        title: busy.title || busy.prompt || TOOLS[busy.tool]?.name || busy.tool,
      }),
    });
    notifyRoutine(runRow, {
      kind: 'routine_paused',
      title: '⏸️ ' + tr('루틴 확인 필요') + ' · ' + clip(runRow.routine_name, 36),
      body: target
        ? tr('대상 세션이 아직 실행 중이라 {n}단계 앞에서 멈췄어요', { n: stepIndex + 1 })
        : tr('같은 작업 폴더에서 다른 세션이 실행 중이라 {n}단계 앞에서 멈췄어요', { n: stepIndex + 1 }),
    });
    return true;
  };
  if (pauseIfBusy()) return result();

  if (!forceContinue && isWriteStep && (stepIndex > 0 || curRound > 1 || effectiveApproval) && runRow.git_sig) {
    const curSig = await gitFingerprint(cwd);
    if (isCanceled(routineRunId)) return result();
    const diff = diffGitFingerprint(runRow.git_sig, curSig);
    if (diff) {
      setRunRow(routineRunId, {
        status: 'paused',
        current_step: stepIndex,
        current_round: curRound,
        pause_reason: 'conflict_dirty',
        pause_detail: JSON.stringify({ stepIndex, round: curRound, ...diff }),
      });
      notifyRoutine(runRow, {
        kind: 'routine_paused',
        title: '⏸️ ' + tr('루틴 확인 필요') + ' · ' + clip(runRow.routine_name, 36),
        body: tr('이전 단계 이후 작업 폴더에 외부 변경이 감지되어 {n}단계 앞에서 멈췄어요', { n: stepIndex + 1 }),
      });
      return result();
    }
  }

  // --- Resolve previous outputs & guard large handoffs (Codex review #4) ---
  const { stepOutputs, prevRaw } = latestStepOutputs(routineRunId, steps.length, step.prompt, curRound, stepIndex, loop);
  const refs = referencedOutputs(step.prompt, { prevOutput: prevRaw, stepOutputs });
  const totalRefLen = refs.reduce((sum, r) => sum + r.text.length, 0);
  const budget = handoffBudget(step.tool);
  const fullAllowed = !ARGV_PROMPT_TOOLS.has(step.tool);
  if (outputMode === 'full' && !fullAllowed) outputMode = null; // would not fit on the command line: ask again

  let effectivePrev = prevRaw;
  let effectiveOutputs = [...stepOutputs];
  let handoffNote = null;

  if (totalRefLen > budget && !outputMode) {
    setRunRow(routineRunId, {
      status: 'paused',
      current_step: stepIndex,
      current_round: curRound,
      pause_reason: 'output_too_large',
      pause_detail: JSON.stringify({ stepIndex, round: curRound, outputChars: totalRefLen, budgetChars: budget, fullAllowed, tool: step.tool }),
    });
    notifyRoutine(runRow, {
      kind: 'routine_paused',
      title: `⏸️ ${tr('전달할 결과가 길어요')} · ${clip(runRow.routine_name, 36)}`,
      body: tr('이전 단계 결과({chars}자)를 다음 단계로 어떻게 넘길지 골라주세요', { chars: totalRefLen.toLocaleString() }),
    });
    return result();
  }

  if (totalRefLen > budget && (outputMode === 'head_tail' || outputMode === 'summary')) {
    // Only the outputs this prompt actually references are shortened; each gets a share of the budget.
    const share = Math.max(2_500, Math.floor(budget / Math.max(1, refs.length)));
    const refIdx = new Set();
    let usesPrev = false;
    for (const m of String(step.prompt || '').matchAll(VAR_RE)) {
      if (m[1] === 'prev.output') usesPrev = true;
      const sm = /^steps\.(\d+)\.output$/.exec(m[1]);
      if (sm) refIdx.add(Number(sm[1]) - 1);
    }
    if (outputMode === 'head_tail') {
      if (usesPrev) effectivePrev = headTailClip(prevRaw, share);
      for (const i of refIdx) if (i >= 0 && i < effectiveOutputs.length) effectiveOutputs[i] = headTailClip(effectiveOutputs[i], share);
    } else {
      const cache = new Map();
      let fellBack = false;
      const sum = async (txt) => {
        if (txt.length <= share) return txt;
        if (!cache.has(txt)) {
          const r = await summarizeOutput(txt, step.tool, share);
          if (r.fallback) fellBack = true;
          cache.set(txt, r.fallback ? r.text : headTailClip(r.text, share));
        }
        return cache.get(txt);
      };
      if (usesPrev) effectivePrev = await sum(prevRaw);
      for (const i of refIdx) if (i >= 0 && i < effectiveOutputs.length) effectiveOutputs[i] = await sum(effectiveOutputs[i]);
      if (fellBack) handoffNote = tr('AI 요약에 실패해 앞·뒤 핵심만 전달했어요');
    }
  }

  const git = await gitInfo(cwd).catch(() => null);
  const approvedSha = effectiveApproval?.sha || '';
  const prompt = renderTemplate(step.prompt, {
    inputs,
    prevOutput: effectivePrev,
    stepOutputs: effectiveOutputs,
    context: {
      cwd: shortHome(cwd),
      project: runRow.project ? projectName(runRow.project) : projectName(cwd),
      branch: git?.branch || '',
      round: curRound,
      maxRounds,
      approvedSha,
      approvedShort: approvedSha ? approvedSha.slice(0, 7) : '',
      approvedPrUrl: effectiveApproval?.target?.prUrl || '',
    },
  });

  const reviewInstruction = reviewTarget && (pinsReview || loop?.checkStep === stepIndex)
    ? tr('이 단계의 검토 대상은 {target} 커밋 {sha}입니다. 해당 커밋의 변경사항을 검토하고, 확인할 수 없으면 VERDICT: NEEDS_USER를 반환하세요.', {
      target: reviewTarget.prUrl || cwd,
      sha: reviewTarget.sha,
    })
    : '';
  const renderedPrompt = reviewInstruction ? reviewInstruction + '\n\n' + prompt : prompt;
  if (isCanceled(routineRunId)) return result();

  // Create attempt row
  const prevAttempt = db.prepare('SELECT COALESCE(MAX(attempt), 0) AS n FROM routine_run_steps WHERE routine_run_id = ? AND step_index = ?').get(routineRunId, stepIndex)?.n || 0;
  const stepRowId = crypto.randomUUID();
  const now = Date.now();
  const roundTag = loop ? `R${curRound} ` : '';
  const title = `[${tr('루틴')}] ${clip(runRow.routine_name, 30)} · ${roundTag}${stepIndex + 1}/${steps.length}`;

  let releaseWorkspace = () => {};
  try {
    releaseWorkspace = holdWorkspace(cwd, { tool: step.tool, title });
  } catch (e) {
    setRunRow(routineRunId, { status: 'failed', error: e.message, ended: Date.now() });
    throw e;
  }

  try {
    const mem = await withMemory({ tool: step.tool, sessionId: targetSessionId, cwd, prompt: renderedPrompt });
    const wsNote = !targetSessionId ? workspaceNote(cwd, { existing: true, readOnly: permTier(step.tool, step.perm) === 'plan' }) : '';
    const wirePrompt = wsNote ? `${mem.wirePrompt}\n\n${wsNote}` : mem.wirePrompt;
    if (ARGV_PROMPT_TOOLS.has(step.tool) && Buffer.byteLength(wirePrompt, 'utf8') > ARGV_PROMPT_MAX_BYTES) {
      throw new Error(tr('{name}는 프롬프트를 명령줄로 받아서 이 단계의 프롬프트가 너무 길어요. 입력값을 줄이거나 이 단계를 다른 CLI로 바꿔 주세요', { name: TOOLS[step.tool]?.name || step.tool }));
    }

    const verifiedLookup = guardCommit ? await resolveTargetCommit(cwd, inputs, snapshot) : null;
    const verified = verifiedLookup?.commit || null;
    if (isCanceled(routineRunId)) {
      releaseWorkspace();
      return result();
    }
    if (guardCommit && (!verified || !sameCommitTarget(verified, effectiveApproval?.target))) {
      releaseWorkspace();
      const expected = effectiveApproval?.target || null;
      return verified && expected
        ? pauseForCommit('approval_stale', verified, expected)
        : pauseForCommit('commit_unavailable', null, null, verifiedLookup);
    }
    if (pauseIfBusy()) {
      releaseWorkspace();
      return result();
    }

    db.prepare(`INSERT INTO routine_run_steps
      (id, routine_run_id, step_index, round, attempt, step_name, tool, model, effort, perm, session_mode, session_key, status, rendered_prompt, approval_json, review_target_json, started)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?)`).run(
      stepRowId, routineRunId, stepIndex, curRound, prevAttempt + 1, step.name, step.tool, step.model || null, step.effort || null,
      step.perm, step.sessionMode, targetSessionKey, renderedPrompt, effectiveApproval ? JSON.stringify(effectiveApproval) : null,
      reviewTarget ? JSON.stringify(reviewTarget) : null, now,
    );
    if (handoffNote) setStepRow(stepRowId, { error: handoffNote });
    setRunRow(routineRunId, { status: 'running', current_step: stepIndex, current_round: curRound, pause_reason: null, pause_detail: null, pending_approval_json: null, error: null, ended: null });

    const run = startRun({
      tool: step.tool,
      sessionId: targetSessionId,
      cwd,
      prompt: renderedPrompt,
      wirePrompt,
      model: step.model || null,
      effort: step.effort || null,
      perm: step.perm,
      title,
      initialEvents: mem.memoryEvent ? [mem.memoryEvent] : null,
    });

    setStepRow(stepRowId, { run_id: run.id, ...(run.sessionId ? { session_key: `${step.tool}:${run.sessionId}` } : {}) });

    const tracker = { routineRunId, stepRowId, stepIndex, round: curRound, blocks: [], curBlock: '', releaseWorkspace };
    activeSteps.set(run.id, tracker);

    if (run.sessionId) mem.markSeen(run.sessionId);
    const listener = (ev) => {
      if (ev.t === 'session' && ev.id) {
        mem.markSeen(ev.id);
        setStepRow(stepRowId, { session_key: `${step.tool}:${ev.id}` });
      } else if (ev.t === 'ask_done') {
        // answered in the chat: the step keeps going
        const cur = db.prepare('SELECT pause_reason FROM routine_runs WHERE id = ?').get(routineRunId);
        if (cur?.pause_reason === 'waiting_answer') setRunRow(routineRunId, { pause_reason: null, pause_detail: null });
      } else if (ev.t === 'text' && ev.text) {
        tracker.curBlock += ev.text;
      } else if (ev.t === 'text_end') {
        if (tracker.curBlock) { tracker.blocks.push(tracker.curBlock); tracker.curBlock = ''; }
        // Persist progress so a Baton restart mid-step still shows what was said/posted (e.g., the PR comment link).
        const partial = tracker.blocks.join('\n\n').slice(0, MAX_STORED_OUTPUT);
        try { setStepRow(stepRowId, { output_text: partial, artifacts_json: JSON.stringify(extractArtifacts(partial)) }); } catch { /* best effort */ }
      }
    };
    run.listeners.add(listener);
    return result();
  } catch (e) {
    releaseWorkspace();
    if (isCanceled(routineRunId)) return result();
    setStepRow(stepRowId, { status: 'failed', error: e.message, ended: Date.now() });
    setRunRow(routineRunId, { status: 'failed', current_step: stepIndex, current_round: curRound, error: e.message, ended: Date.now() });
    throw e;
  }
}

/**
 * Decide what happens right after a step finishes (or is confirmed done / manually judged):
 *  1. Updates git fingerprint and (when relevant) records the reviewed commit for downstream approval gates.
 *  2. Checks expected artifacts (e.g. `pr_comment`) and pauses with `missing_artifact` if missing.
 *  3. Evaluates loop verdict on `loop.checkStep` (explicit marker -> oneShot fallback -> `verdict_unclear`).
 *  4. Handles `PASS` (exit loop), `RETRY` (advance in loop / start next round / pause `loop_exhausted`),
 *     `NEEDS_USER` (pause `loop_needs_user`), manual pause, completion, or launching the next step.
 */
async function advanceAfterStep(routineRunId, stepIndex, round, stepRowId, storedOutput, artifacts, {
  verdictOverride = null,
  includeResult = true,
  skipArtifactCheck = false,
  forceContinue = false,
} = {}) {
  const result = () => includeResult ? getRoutineRun(routineRunId, { lite: true }) : null;
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!runRow || runRow.status === 'canceled') return result();
  const snapshot = parseJson(runRow.snapshot_json, { steps: [], inputs: [], loop: null });
  const steps = snapshot.steps || [];
  const totalSteps = steps.length;
  const loop = snapshot.loop?.enabled ? snapshot.loop : null;
  const maxRounds = loop ? (runRow.max_rounds_override || loop.maxRounds || 1) : 1;
  const doneDef = steps[stepIndex];
  const inputs = parseJson(runRow.inputs_json, {});
  const stepRow = stepRowId ? db.prepare('SELECT * FROM routine_run_steps WHERE id = ?').get(stepRowId) : null;
  const stepSessionKey = stepRow?.session_key || null;

  // After a read-only step any working-tree change came from outside the routine: keep the old fingerprint so
  // the next write step notices it. After a write step the step's own edits become the new baseline.
  const wroteFiles = !doneDef || permTier(doneDef.tool, doneDef.perm) !== 'plan';
  const sig = wroteFiles ? await gitFingerprint(runRow.cwd) : runRow.git_sig;

  // A manual verdict and other resume paths use the target of this same attempt.
  const reviewTarget = parseJson(stepRow?.review_target_json, null);
  const reviewedCommitJson = reviewPinsCommit(snapshot, stepIndex)
    ? (reviewTarget ? JSON.stringify(reviewTarget) : null)
    : runRow.reviewed_commit_json;

  // Re-check cancellation after async git/gh calls
  const alive = db.prepare('SELECT status FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!alive || alive.status === 'canceled') return result();

  // 1. Expected artifact check (e.g. PR comment link missing when gh auth/permission failed)
  if (!skipArtifactCheck && doneDef?.expectArtifact) {
    const hasExpected = doneDef.expectArtifact === 'pr_comment'
      ? (artifacts || []).some((artifact) => matchesPrArtifact(artifact, reviewTarget, routinePrRef(snapshot, inputs)))
      : (artifacts || []).length > 0;
    if (!hasExpected) {
      const quickVerdict = loop && stepIndex === loop.checkStep ? parseVerdict(storedOutput) : null;
      const prRef = routinePrRef(snapshot, inputs);
      setRunRow(routineRunId, {
        status: 'paused',
        current_step: stepIndex,
        current_round: round,
        git_sig: sig,
        reviewed_commit_json: reviewedCommitJson,
        pause_reason: 'missing_artifact',
        pause_detail: JSON.stringify({
          stepIndex,
          round,
          stepRowId,
          stepName: doneDef.name,
          expected: doneDef.expectArtifact,
          sessionKey: stepSessionKey,
          prNumber: prRef?.number || null,
          prUrl: reviewTarget?.prUrl || prRef?.url || '',
          detectedVerdict: quickVerdict?.verdict || null,
        }),
      });
      notifyRoutine(runRow, {
        kind: 'routine_paused',
        title: `💬 ${tr('댓글 게시 확인 필요')} · ${clip(runRow.routine_name, 34)}`,
        body: doneDef.expectArtifact === 'pr_comment'
          ? tr('리뷰는 끝났지만 PR 댓글 링크가 확인되지 않았어요')
          : tr('{n}단계 결과에서 확인 링크를 찾지 못했어요', { n: stepIndex + 1 }),
      });
      return result();
    }
  }

  // 2. Determine next step & next round (evaluating conditional loop if inside [fromStep, toStep])
  let nextIndex = stepIndex + 1;
  let nextRound = round;
  let loopBypassed = runRow.loop_bypassed;

  if (loop && stepIndex >= loop.fromStep && stepIndex <= loop.toStep) {
    if (stepIndex === loop.checkStep) {
      let vRes;
      if (verdictOverride) {
        vRes = { verdict: verdictOverride, source: 'manual', summary: stepRow?.verdict_summary || extractBriefSummary(storedOutput) };
      } else {
        vRes = await classifyVerdict(storedOutput, doneDef.tool, { useAiFallback: loop.useAiFallback !== false });
      }
      if (stepRowId) {
        setStepRow(stepRowId, {
          verdict: vRes.verdict,
          verdict_source: vRes.source,
          verdict_summary: vRes.summary || '',
        });
      }
      // Re-check cancellation after potential oneShot AI call
      const stillAlive = db.prepare('SELECT status FROM routine_runs WHERE id = ?').get(routineRunId);
      if (!stillAlive || stillAlive.status === 'canceled') return result();

      if (vRes.verdict === 'PASS') {
        // Exit loop immediately, skipping any fix steps after checkStep inside the loop range
        nextIndex = loop.toStep + 1;
        nextRound = round;
        loopBypassed = 0;
      } else if (vRes.verdict === 'NEEDS_USER') {
        setRunRow(routineRunId, {
          status: 'paused',
          current_step: stepIndex,
          current_round: round,
          git_sig: sig,
          reviewed_commit_json: reviewedCommitJson,
          pause_reason: 'loop_needs_user',
          pause_detail: JSON.stringify({
            stepIndex,
            round,
            maxRounds,
            stepRowId,
            stepName: doneDef.name,
            summary: vRes.summary || '',
            source: vRes.source,
            sessionKey: stepSessionKey,
            hasPostLoop: loop.toStep + 1 < totalSteps,
            postLoopStepName: steps[loop.toStep + 1]?.name || '',
          }),
        });
        notifyRoutine(runRow, {
          kind: 'routine_paused',
          title: `🤔 ${tr('사용자 판단 필요')} · ${clip(runRow.routine_name, 36)}`,
          body: clip(vRes.summary || tr('{round}라운드 결과에 직접 판단이 필요해요', { round }), 140),
        });
        return result();
      } else if (vRes.verdict === 'UNCLEAR') {
        setRunRow(routineRunId, {
          status: 'paused',
          current_step: stepIndex,
          current_round: round,
          git_sig: sig,
          reviewed_commit_json: reviewedCommitJson,
          pause_reason: 'verdict_unclear',
          pause_detail: JSON.stringify({
            stepIndex,
            round,
            maxRounds,
            stepRowId,
            stepName: doneDef.name,
            summary: vRes.summary || '',
            sessionKey: stepSessionKey,
            hasPostLoop: loop.toStep + 1 < totalSteps,
            postLoopStepName: steps[loop.toStep + 1]?.name || '',
          }),
        });
        notifyRoutine(runRow, {
          kind: 'routine_paused',
          title: `❓ ${tr('판정 확인 필요')} · ${clip(runRow.routine_name, 36)}`,
          body: tr('{round}라운드 결과에서 통과 여부를 자동으로 확정하지 못했어요', { round }),
        });
        return result();
      } else {
        // VERDICT: RETRY
        if (round >= maxRounds) {
          const unexecutedSteps = steps.slice(stepIndex + 1, loop.toStep + 1).map((s) => s.name);
          const fixSessionKey = latestFixSessionKey(routineRunId, loop, runRow.origin_session_key);
          setRunRow(routineRunId, {
            status: 'paused',
            current_step: stepIndex,
            current_round: round,
            git_sig: sig,
            reviewed_commit_json: reviewedCommitJson,
            pause_reason: 'loop_exhausted',
            pause_detail: JSON.stringify({
              stepIndex,
              round,
              maxRounds,
              stepRowId,
              checkStepName: doneDef.name,
              unexecutedSteps,
              summary: vRes.summary || '',
              fixSessionKey,
              checkSessionKey: stepSessionKey,
              hasPostLoop: loop.toStep + 1 < totalSteps,
              postLoopStepName: steps[loop.toStep + 1]?.name || '',
            }),
          });
          notifyRoutine(runRow, {
            kind: 'routine_paused',
            title: `🔁 ${tr('반복 한도 도달')} (${round}/${maxRounds}) · ${clip(runRow.routine_name, 32)}`,
            body: unexecutedSteps.length
              ? tr('{step} {round}회 사용 · 마지막 {unexec} 미실행', { step: doneDef.name, round, unexec: unexecutedSteps[0] })
              : tr('{round}회 반복 후에도 미해결 항목이 남아 있어요', { round }),
          });
          return result();
        }
        if (stepIndex < loop.toStep) {
          nextIndex = stepIndex + 1;
          nextRound = round;
        } else {
          nextIndex = loop.fromStep;
          nextRound = round + 1;
        }
      }
    } else if (stepIndex < loop.toStep) {
      nextIndex = stepIndex + 1;
      nextRound = round;
    } else {
      // Completed the final step in the loop (e.g. Fix step) -> loop back to fromStep for the next round
      if (round < maxRounds) {
        nextIndex = loop.fromStep;
        nextRound = round + 1;
      } else {
        nextIndex = loop.toStep + 1;
        nextRound = round;
      }
    }
  }

  // 3. Complete run if past the last step
  if (nextIndex >= totalSteps) {
    const now = Date.now();
    setRunRow(routineRunId, { status: 'completed', current_step: totalSteps, current_round: nextRound, git_sig: sig, reviewed_commit_json: reviewedCommitJson, approved_sha: null, pending_approval_json: null, loop_bypassed: loopBypassed, pause_reason: null, pause_detail: null, ended: now });
    notifyRoutine(runRow, loopBypassed ? unresolvedDoneNotice(runRow, nextRound) : {
      kind: 'routine_done',
      title: `✅ ${tr('루틴 완료')} · ${clip(runRow.routine_name, 40)}`,
      body: clip(String(storedOutput || '').replace(/\s+/g, ' '), 140) || tr('{n}개 단계를 모두 마쳤어요', { n: totalSteps }),
    });
    return result();
  }

  // 4. Respect manual pause request
  if (pendingPause.has(routineRunId)) {
    pendingPause.delete(routineRunId);
    setRunRow(routineRunId, {
      status: 'paused',
      current_step: nextIndex,
      current_round: nextRound,
      git_sig: sig,
      reviewed_commit_json: reviewedCommitJson,
      approved_sha: null,
      pending_approval_json: null,
      loop_bypassed: loopBypassed,
      pause_reason: 'manual',
      pause_detail: JSON.stringify({ stepIndex: nextIndex, round: nextRound }),
    });
    return result();
  }

  setRunRow(routineRunId, {
    current_step: nextIndex,
    current_round: nextRound,
    git_sig: sig,
    reviewed_commit_json: reviewedCommitJson,
    approved_sha: null,
    pending_approval_json: null,
    loop_bypassed: loopBypassed,
    pause_reason: null,
    pause_detail: null,
  });
  return executeStep(routineRunId, nextIndex, { round: nextRound, forceContinue, includeResult });
}

// ---------- Public lifecycle API ----------
export async function startRoutineRun(routineId, { cwd, originSessionKey = null, inputs = {}, stepOverrides = null } = {}) {
  const routine = getRoutine(routineId);
  if (!routine) throw new Error(tr('루틴을 찾을 수 없어요'));
  if (!cwd || !fs.existsSync(cwd)) throw new Error(tr('작업 폴더를 선택해 주세요'));
  assertWorkspaceUsable(cwd);

  // Merge step overrides (e.g., user picked another CLI/model for this one launch)
  const mergedSteps = (routine.steps || []).map((st, idx) => {
    const ov = Array.isArray(stepOverrides) ? stepOverrides[idx] : null;
    if (!ov || typeof ov !== 'object') return { ...st };
    const tool = ov.tool && TOOL_IDS.includes(ov.tool) ? ov.tool : st.tool;
    const perm = ov.perm && isValidPerm(tool, ov.perm) ? normalizePerm(tool, ov.perm) : (isValidPerm(tool, st.perm) ? normalizePerm(tool, st.perm) : defaultPermForTool(tool));
    const effective = {
      ...st,
      tool,
      model: ov.model !== undefined ? String(ov.model || '') : st.model,
      effort: ov.effort !== undefined ? String(ov.effort || '') : st.effort,
      perm,
      sessionMode: SESSION_MODES.includes(ov.sessionMode) ? ov.sessionMode : st.sessionMode,
    };
    if (st.approval?.autoApprove && gatedStepChanged(st, effective)) {
      effective.approval = { ...st.approval, autoApprove: false };
    }
    return effective;
  });

  // Validate required inputs
  const resolvedInputs = {};
  for (const inp of routine.inputs || []) {
    const raw = inputs?.[inp.key] !== undefined ? String(inputs[inp.key]) : String(inp.defaultValue || '');
    const val = raw.trim();
    if (inp.required && !val) throw new Error(tr('필수 입력값을 채워주세요: {label}', { label: inp.label }));
    if (raw.length > MAX_INPUT_CHARS) throw new Error(tr('입력값이 너무 길어요: {label} ({n}자까지). 긴 로그는 파일로 저장한 뒤 경로를 넣어 주세요', { label: inp.label, n: MAX_INPUT_CHARS.toLocaleString() }));
    if (inp.kind === 'pr' && val && !prNumberOf(val)) throw new Error(tr('{label}에는 PR 번호(예: 189)나 PR 주소를 넣어 주세요', { label: inp.label }));
    resolvedInputs[inp.key] = raw;
  }
  // Keep any extra ad-hoc keys safely
  for (const [k, v] of Object.entries(inputs || {})) {
    if (!(k in resolvedInputs) && INPUT_KEY_RE.test(k)) resolvedInputs[k] = String(v ?? '').slice(0, MAX_INPUT_CHARS);
  }

  for (const st of mergedSteps) {
    if (!binFor(st.tool)) throw new Error(tr('{name}가 설치되어 있지 않아요. 설정 → 시작하기에서 설치할 수 있어요', { name: TOOLS[st.tool]?.name || st.tool }));
  }

  const id = crypto.randomUUID();
  const now = Date.now();
  const proj = projectRoot(cwd) || cwd;
  const snapshot = {
    name: routine.name,
    description: routine.description || '',
    actionLabel: routine.actionLabel || '',
    version: routine.version || 1,
    inputs: routine.inputs || [],
    steps: mergedSteps,
    loop: routine.loop?.enabled ? routine.loop : null,
  };
  const sig = await gitFingerprint(cwd);

  db.prepare(`INSERT INTO routine_runs
    (id, routine_id, routine_name, routine_version, status, cwd, project, origin_session_key, inputs_json, snapshot_json, current_step, current_round, git_sig, created, updated)
    VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`).run(
    id, routine.id, routine.name, routine.version || 1, cwd, proj, originSessionKey || null,
    JSON.stringify(resolvedInputs), JSON.stringify(snapshot), sig, now, now,
  );

  return executeStep(id, 0, { round: 1 });
}

const GATED_PAUSE_REASONS = new Set(['awaiting_approval', 'approval_stale', 'loop_exhausted', 'verdict_unclear', 'loop_needs_user', 'missing_artifact']);

/**
 * Resume, approve, judge, retry, or skip-as-done a paused / interrupted / failed routine run.
 *  - mode='continue': resume paused step (manual / conflict / output_too_large)
 *  - mode='approve': confirm an approval gate (verifies pinned commit SHA if guardCommit is on)
 *  - mode='review_new_commit': when approval_stale, jump back to the review step in a new round
 *  - mode='verdict': manually set PASS / RETRY on verdict_unclear or loop_needs_user
 *  - mode='artifact_posted': confirm missing PR comment/link was posted and advance without re-running
 *  - mode='extra_round': on loop_exhausted, add +1 round and continue from the next step
 *  - mode='finish_loop': on loop_exhausted / loop_needs_user, exit the loop to post-loop steps (or complete)
 *  - mode='retry': re-run the current step as a new attempt
 *  - mode='skip_as_done': confirm the interrupted/failed step already completed externally and advance
 */
export function continueRoutineRun(routineRunId, opts = {}) {
  return withLaunchLock(routineRunId, () => continueUnlocked(routineRunId, opts));
}

async function continueUnlocked(routineRunId, {
  mode = 'continue',
  forceContinue = false,
  outputMode = null,
  outputText = null,
  expectedSha = null,
  verdict = null,
  stepIndex = null,
  round = null,
} = {}) {
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!runRow) throw new Error(tr('루틴 실행 기록을 찾을 수 없어요'));
  if (runRow.status === 'running') throw new Error(tr('이미 실행 중인 루틴이에요'));
  if (runRow.status === 'completed' || runRow.status === 'canceled') throw new Error(tr('이미 종료된 루틴이에요'));

  pendingPause.delete(routineRunId);
  const snapshot = parseJson(runRow.snapshot_json, { steps: [], inputs: [], loop: null });
  const steps = snapshot.steps || [];
  const totalSteps = steps.length;
  const loop = snapshot.loop?.enabled ? snapshot.loop : null;
  const idx = runRow.current_step;
  const curRound = runRow.current_round || 1;
  const maxRounds = loop ? (runRow.max_rounds_override || loop.maxRounds || 1) : 1;
  const det = parseJson(runRow.pause_detail, {}) || {};

  if (mode === 'approve') {
    const step = steps[idx];
    if (!step?.approval?.required || !['awaiting_approval', 'approval_stale'].includes(runRow.pause_reason)) {
      throw new Error(tr('승인 대기 중인 단계가 아니에요'));
    }
    // The request must come from the approval screen of this very step and round: an old screen left open must
    // not approve the next gate that happens to target the same commit.
    if ((stepIndex !== null && stepIndex !== idx) || (round !== null && round !== curRound)) {
      throw new Error(tr('승인 화면이 오래되었어요. 화면을 새로 고친 뒤 다시 확인해 주세요'));
    }
    // A folder without commits has nothing to pin (`guardCommit: false` in the pause detail).
    const guardCommit = step.approval.guardCommit !== false && (runRow.pause_reason === 'approval_stale' || det.guardCommit !== false);
    const target = runRow.pause_reason === 'approval_stale' ? det.currentCommit : det.commit;
    if (guardCommit && (!target?.sha || (expectedSha && expectedSha !== target.sha))) {
      throw new Error(tr('승인 대상이 바뀌었어요. 화면에서 커밋을 다시 확인해 주세요'));
    }
    return executeStep(routineRunId, idx, {
      round: curRound,
      outputMode,
      approvedCommit: { mode: 'manual', target: guardCommit ? target : null, at: Date.now() },
    });
  }

  if (mode === 'review_new_commit') {
    if (runRow.pause_reason !== 'approval_stale' || !det.hasReview) {
      throw new Error(tr('새 커밋으로 다시 검토할 수 있는 상태가 아니에요'));
    }
    // Go straight back to the step that pinned the reviewed commit: steps before it (setup, earlier fixes) already ran.
    const targetStep = reviewStepBefore(snapshot, idx);
    const nextRound = curRound + 1;
    const nextMax = Math.max(maxRounds, nextRound);
    const sig = await gitFingerprint(runRow.cwd);
    setRunRow(routineRunId, {
      current_step: targetStep,
      current_round: nextRound,
      max_rounds_override: loop ? nextMax : runRow.max_rounds_override,
      git_sig: sig,
      reviewed_commit_json: null,
      approved_sha: null,
      pending_approval_json: null,
      pause_reason: null,
      pause_detail: null,
      error: null,
    });
    return executeStep(routineRunId, targetStep, { round: nextRound });
  }

  if (mode === 'verdict') {
    if (!['verdict_unclear', 'loop_needs_user'].includes(runRow.pause_reason)) {
      throw new Error(tr('판정 확인 대기 상태가 아니에요'));
    }
    const v = String(verdict || '').toUpperCase();
    if (v !== 'PASS' && v !== 'RETRY') throw new Error(tr('통과(PASS) 또는 수정 필요(RETRY) 중 하나를 선택해 주세요'));
    const lastAttempt = (det.stepRowId && db.prepare('SELECT * FROM routine_run_steps WHERE id = ? AND routine_run_id = ?').get(det.stepRowId, routineRunId))
      || db.prepare('SELECT * FROM routine_run_steps WHERE routine_run_id = ? AND step_index = ? AND round = ? ORDER BY attempt DESC LIMIT 1').get(routineRunId, idx, curRound);
    if (!lastAttempt) throw new Error(tr('판정할 단계 기록을 찾을 수 없어요'));
    return advanceAfterStep(
      routineRunId,
      idx,
      curRound,
      lastAttempt.id,
      lastAttempt.output_text || '',
      parseJson(lastAttempt.artifacts_json, []),
      { verdictOverride: v, skipArtifactCheck: true, forceContinue },
    );
  }

  if (mode === 'artifact_posted') {
    if (runRow.pause_reason !== 'missing_artifact') throw new Error(tr('댓글 게시 확인 대기 상태가 아니에요'));
    const lastAttempt = (det.stepRowId && db.prepare('SELECT * FROM routine_run_steps WHERE id = ? AND routine_run_id = ?').get(det.stepRowId, routineRunId))
      || db.prepare('SELECT * FROM routine_run_steps WHERE routine_run_id = ? AND step_index = ? AND round = ? ORDER BY attempt DESC LIMIT 1').get(routineRunId, idx, curRound);
    if (!lastAttempt) throw new Error(tr('단계 기록을 찾을 수 없어요'));
    return advanceAfterStep(
      routineRunId,
      idx,
      curRound,
      lastAttempt.id,
      lastAttempt.output_text || '',
      parseJson(lastAttempt.artifacts_json, []),
      { skipArtifactCheck: true, forceContinue },
    );
  }

  if (mode === 'extra_round') {
    if (runRow.pause_reason !== 'loop_exhausted' || !loop) throw new Error(tr('반복 한도 도달 상태가 아니에요'));
    const nextMax = maxRounds + 1;
    const hasRemainingInRound = idx < loop.toStep;
    const targetStep = hasRemainingInRound ? idx + 1 : loop.fromStep;
    const targetRound = hasRemainingInRound ? curRound : curRound + 1;
    setRunRow(routineRunId, {
      max_rounds_override: nextMax,
      current_step: targetStep,
      current_round: targetRound,
      pause_reason: null,
      pause_detail: null,
      error: null,
    });
    return executeStep(routineRunId, targetStep, { round: targetRound });
  }

  if (mode === 'finish_loop') {
    if (!['loop_exhausted', 'loop_needs_user'].includes(runRow.pause_reason) || !loop) {
      throw new Error(tr('루프를 종료할 수 있는 상태가 아니에요'));
    }
    const nextIdx = loop.toStep + 1;
    setRunRow(routineRunId, {
      current_step: nextIdx,
      current_round: curRound,
      approved_sha: null,
      pending_approval_json: null,
      loop_bypassed: 1,
      pause_reason: null,
      pause_detail: null,
      error: null,
    });
    return executeStep(routineRunId, nextIdx, { round: curRound });
  }

  if (mode === 'skip_as_done') {
    const lastAttempt = db.prepare('SELECT * FROM routine_run_steps WHERE routine_run_id = ? AND step_index = ? AND round = ? ORDER BY attempt DESC LIMIT 1').get(routineRunId, idx, curRound);
    // A step that never started (failure or restart while preparing it) can't be "already done".
    if (!lastAttempt) throw new Error(tr('이 단계는 아직 실행되지 않았어요. 「이 단계 실행」을 눌러 주세요'));
    const nextOutput = typeof outputText === 'string' && outputText.trim() ? outputText.slice(0, MAX_STORED_OUTPUT) : (lastAttempt.output_text || '');
    const nextArtifacts = extractArtifacts(nextOutput);
    setStepRow(lastAttempt.id, {
      status: 'completed',
      output_text: nextOutput,
      artifacts_json: JSON.stringify(nextArtifacts),
      error: null,
      ended: lastAttempt.ended || Date.now(),
    });
    const sig = await gitFingerprint(runRow.cwd);
    setRunRow(routineRunId, { git_sig: sig, pause_reason: null, pause_detail: null, error: null });
    return advanceAfterStep(routineRunId, idx, curRound, lastAttempt.id, nextOutput, nextArtifacts, { skipArtifactCheck: true, forceContinue });
  }

  if (mode === 'retry') {
    const sig = await gitFingerprint(runRow.cwd);
    setRunRow(routineRunId, { git_sig: sig, pause_reason: null, pause_detail: null, error: null });
    return executeStep(routineRunId, idx, { round: curRound, forceContinue: true, outputMode });
  }

  // Conflicts and oversized handoffs may be resumed with the approval for this same step and round.
  if (GATED_PAUSE_REASONS.has(runRow.pause_reason)) {
    throw new Error(tr('현재 대기 상태에서는 전용 확인 버튼을 선택해 주세요'));
  }
  if (forceContinue && runRow.pause_reason === 'conflict_dirty') {
    const sig = await gitFingerprint(runRow.cwd);
    setRunRow(routineRunId, { git_sig: sig });
  }
  return executeStep(routineRunId, Math.min(idx, totalSteps), { round: curRound, forceContinue, outputMode });
}

export function pauseRoutineRun(routineRunId) {
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!runRow) throw new Error(tr('루틴 실행 기록을 찾을 수 없어요'));
  if (runRow.status !== 'running') return getRoutineRun(routineRunId, { lite: true });
  pendingPause.add(routineRunId);
  return getRoutineRun(routineRunId, { lite: true });
}

export function stopRoutineRun(routineRunId) {
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!runRow) throw new Error(tr('루틴 실행 기록을 찾을 수 없어요'));
  if (runRow.status === 'completed' || runRow.status === 'canceled') throw new Error(tr('이미 종료된 루틴이에요'));
  pendingPause.delete(routineRunId);
  const runningStep = db.prepare("SELECT * FROM routine_run_steps WHERE routine_run_id = ? AND status = 'running' ORDER BY attempt DESC LIMIT 1").get(routineRunId);
  if (runningStep?.run_id) {
    const tracker = activeSteps.get(runningStep.run_id);
    if (tracker) {
      tracker.canceled = true;
    }
    stopRun(runningStep.run_id);
  }
  const now = Date.now();
  if (runningStep) setStepRow(runningStep.id, { status: 'canceled', error: tr('사용자가 중단했어요'), ended: now });
  setRunRow(routineRunId, { status: 'canceled', pause_reason: null, pause_detail: null, pending_approval_json: null, approved_sha: null, error: tr('사용자가 중단했어요'), ended: now });
  return getRoutineRun(routineRunId, { lite: true });
}

// ---------- Runner completion hook ----------
/** Routine runs paused on this finished run: a busy session/folder freed up, or the user answered the step's question. */
function resumeWaiters(run) {
  const sessionKey = run.sessionId ? `${run.tool}:${run.sessionId}` : null;
  const paused = db.prepare("SELECT * FROM routine_runs WHERE status = 'paused' AND pause_reason IN ('conflict_busy', 'needs_answer')").all();
  for (const row of paused) {
    const det = parseJson(row.pause_detail, {}) || {};
    if (row.pause_reason === 'conflict_busy' && det.runId === run.id) {
      // what we waited for is done: re-check and continue (not forced — the checks run again)
      continueRoutineRun(row.id, { mode: 'continue' }).catch(() => {});
    } else if (row.pause_reason === 'needs_answer' && sessionKey && det.sessionKey === sessionKey && !run.stopped) {
      if (run.status !== 'done') continue; // the answer turn failed: stay paused so the user can retry
      if (run.deferredAsk?.questions?.length) {
        // asked again: keep waiting on the new question
        setRunRow(row.id, { pause_detail: JSON.stringify({ ...det, question: run.deferredAsk.questions[0]?.question || '' }) });
        continue;
      }
      // The user answered in the chat and that turn finished: its reply is this step's real result.
      const answer = String(run.result?.result || run.lastText || '').slice(0, MAX_STORED_OUTPUT);
      continueRoutineRun(row.id, { mode: 'skip_as_done', outputText: answer || null }).catch(() => {});
    }
  }
}

bus.on('run_end', async (run) => {
  try { resumeWaiters(run); } catch { /* never break the runner */ }
  const tracker = activeSteps.get(run.id);
  if (!tracker) return;
  activeSteps.delete(run.id);
  try { tracker.releaseWorkspace(); } catch { /* ignore */ }

  const { routineRunId, stepRowId, stepIndex, round: trackerRound = 1 } = tracker;
  if (tracker.curBlock) { tracker.blocks.push(tracker.curBlock); tracker.curBlock = ''; }
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(routineRunId);
  if (!runRow || runRow.status === 'canceled' || tracker.canceled) return;

  // Capture FULL output text (never clipped to runner.js's 4,000-char UI preview!)
  const streamed = tracker.blocks.join('\n\n').trim();
  const fullRaw = String(run.result?.result || streamed || run.lastText || '');
  const clipped = fullRaw.length > MAX_STORED_OUTPUT ? 1 : 0;
  const storedOutput = clipped ? fullRaw.slice(0, MAX_STORED_OUTPUT) : fullRaw;
  const artifacts = extractArtifacts(storedOutput);
  const sessionKey = run.sessionId ? `${run.tool}:${run.sessionId}` : null;
  const now = Date.now();

  if (run.status === 'done' && !run.stopped) {
    if (run.deferredAsk?.questions?.length) {
      setStepRow(stepRowId, {
        status: 'interrupted',
        ...(sessionKey ? { session_key: sessionKey } : {}),
        output_text: storedOutput,
        output_clipped: clipped,
        artifacts_json: JSON.stringify(artifacts),
        error: tr('AI가 추가 답변을 요청해 일시정지했어요'),
        ended: now,
      });
      setRunRow(routineRunId, {
        status: 'paused',
        current_step: stepIndex,
        current_round: trackerRound,
        pause_reason: 'needs_answer',
        pause_detail: JSON.stringify({ stepIndex, round: trackerRound, sessionKey, question: run.deferredAsk.questions[0]?.question || '' }),
      });
      notifyRoutine(runRow, {
        kind: 'routine_paused',
        title: `❓ ${tr('루틴 답변 필요')} · ${clip(runRow.routine_name, 36)}`,
        body: clip(run.deferredAsk.questions[0]?.question || tr('{n}단계에서 AI가 질문했어요', { n: stepIndex + 1 }), 140),
      });
      return;
    }
    setStepRow(stepRowId, {
      status: 'completed',
      ...(sessionKey ? { session_key: sessionKey } : {}),
      output_text: storedOutput,
      output_clipped: clipped,
      artifacts_json: JSON.stringify(artifacts),
      ended: now,
    });
    try {
      await withLaunchLock(routineRunId, () => advanceAfterStep(routineRunId, stepIndex, trackerRound, stepRowId, storedOutput, artifacts, { includeResult: false }));
    } catch (e) {
      if (isCanceled(routineRunId)) return;
      const latest = db.prepare('SELECT current_step, current_round FROM routine_runs WHERE id = ?').get(routineRunId);
      setRunRow(routineRunId, { status: 'failed', current_step: latest?.current_step ?? stepIndex, current_round: latest?.current_round ?? trackerRound, error: e.message, ended: Date.now() });
      notifyRoutine(runRow, {
        kind: 'routine_error',
        title: `⚠️ ${tr('루틴 실패')} · ${clip(runRow.routine_name, 40)}`,
        body: clip(e.message, 140),
      });
    }
  } else {
    const errMsg = run.limited
      ? tr('CLI 사용 한도에 도달했어요')
      : run.denied?.length
        ? tr('권한이 부족해 실행이 막혔어요: {tools}', { tools: run.denied.join(', ') })
        : (run.error || tr('단계 실행에 실패했어요'));
    setStepRow(stepRowId, {
      status: run.stopped ? 'canceled' : 'failed',
      ...(sessionKey ? { session_key: sessionKey } : {}),
      output_text: storedOutput,
      output_clipped: clipped,
      artifacts_json: JSON.stringify(artifacts),
      error: errMsg,
      ended: now,
    });
    setRunRow(routineRunId, {
      status: run.stopped ? 'canceled' : 'failed',
      current_step: stepIndex,
      pause_reason: null,
      pause_detail: null,
      error: errMsg,
      ended: now,
    });
    if (!run.stopped) {
      notifyRoutine(runRow, {
        kind: 'routine_error',
        title: `⚠️ ${tr('루틴 실패')} · ${clip(runRow.routine_name, 40)}`,
        body: tr('{n}단계 · {msg}', { n: stepIndex + 1, msg: clip(errMsg, 120) }),
      });
    }
  }
});

bus.on('run_ask', (run) => {
  const tracker = activeSteps.get(run.id);
  if (!tracker || !run.pendingAsk?.input?.questions?.length) return; // MCP asks end the turn: run_end pauses them
  const runRow = db.prepare('SELECT * FROM routine_runs WHERE id = ?').get(tracker.routineRunId);
  if (!runRow || runRow.status !== 'running') return;
  const question = String(run.pendingAsk.input.questions[0]?.question || '');
  const sessionKey = run.sessionId ? `${run.tool}:${run.sessionId}` : null;
  setRunRow(runRow.id, { pause_reason: 'waiting_answer', pause_detail: JSON.stringify({ stepIndex: tracker.stepIndex, sessionKey, question }) });
  notifyRoutine(runRow, {
    kind: 'routine_paused',
    title: `❓ ${tr('루틴 답변 필요')} · ${clip(runRow.routine_name, 36)}`,
    body: clip(question || tr('{n}단계에서 AI가 질문했어요', { n: tracker.stepIndex + 1 }), 140),
  });
});

/** Drop finished runs (and their full step outputs) older than 30 days. */
export function pruneRoutineRuns(now = Date.now()) {
  const cutoff = now - RUN_RETENTION_MS;
  const old = db.prepare("SELECT id FROM routine_runs WHERE status IN ('completed', 'canceled', 'failed') AND COALESCE(ended, updated) < ?").all(cutoff);
  for (const { id } of old) {
    db.prepare('DELETE FROM routine_run_steps WHERE routine_run_id = ?').run(id);
    db.prepare('DELETE FROM routine_runs WHERE id = ?').run(id);
  }
  return old.length;
}

/** Recover any runs that were in-flight when Baton last stopped (Codex review #3). */
export function initRoutines() {
  const now = Date.now();
  try { pruneRoutineRuns(now); } catch { /* ignore */ }
  setInterval(() => { try { pruneRoutineRuns(); } catch { /* ignore */ } }, 24 * 60 * 60 * 1000).unref();
  const interrupted = db.prepare("SELECT id FROM routine_runs WHERE status = 'running'").all();
  if (!interrupted.length) return 0;
  db.exec('BEGIN');
  try {
    db.prepare("UPDATE routine_run_steps SET status = 'interrupted', error = COALESCE(error, ?), ended = COALESCE(ended, ?) WHERE status = 'running'").run(
      tr('서버 재시작으로 중단되었어요. 결과를 확인한 뒤 다음 단계로 이어가거나 다시 실행해 주세요'), now,
    );
    db.prepare("UPDATE routine_runs SET status = 'interrupted', pause_reason = 'interrupted', pause_detail = NULL, updated = ? WHERE status = 'running'").run(now);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return interrupted.length;
}
