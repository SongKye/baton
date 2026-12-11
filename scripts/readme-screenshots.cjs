// Capture the real Baton UI (screenshots + optional interactive demo video/GIF)
// with fictional data; no live Baton server, CLI, or user data is read.
//
// Usage:
//   node scripts/readme-screenshots.cjs [path-to-playwright-core] [--demo] [--mp4-dir=/path]
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const argv = process.argv.slice(2);
const pwArg = argv.find((a) => !a.startsWith('--'));
const makeDemo = argv.includes('--demo');
const mp4Arg = argv.find((a) => a.startsWith('--mp4-dir='));
const mp4Dir = mp4Arg ? mp4Arg.slice('--mp4-dir='.length) : null;

const { chromium } = require(pwArg || 'playwright-core');
const root = path.resolve(__dirname, '..');
const out = path.join(root, 'docs/images');
const enDict = JSON.parse(fs.readFileSync(path.join(root, 'public/locales/en.json'), 'utf8'));
const now = Date.parse('2026-12-11T01:30:00Z');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json; charset=utf-8',
};

const VENDORS = {
  '/vendor/marked.js': 'node_modules/marked/lib/marked.umd.js',
  '/vendor/purify.js': 'node_modules/dompurify/dist/purify.min.js',
  '/vendor/xterm.js': 'node_modules/@xterm/xterm/lib/xterm.js',
  '/vendor/xterm.css': 'node_modules/@xterm/xterm/css/xterm.css',
  '/vendor/xterm-fit.js': 'node_modules/@xterm/addon-fit/lib/addon-fit.js',
};

function buildFixtures(lang) {
  const copy = (ko, en) => (lang === 'ko' ? ko : en);

  const wsOauth = {
    name: 'oauth-refresh',
    branch: 'feat/oauth-refresh',
    current: 'feat/oauth-refresh',
    detached: false,
    moved: false,
    autoNamed: false,
    path: '~/workspace/checkout-worktrees/oauth-refresh',
    repo: '~/workspace/checkout',
    base: 'main',
    gone: false,
    dirty: 3,
    merged: false,
    prNumber: null,
    prUrl: null,
  };
  const wsRetry = {
    name: 'retry-backoff',
    branch: 'fix/retry-backoff',
    current: 'fix/retry-backoff',
    detached: false,
    moved: false,
    autoNamed: false,
    path: '~/workspace/checkout-worktrees/retry-backoff',
    repo: '~/workspace/checkout',
    base: 'main',
    gone: false,
    dirty: 2,
    merged: false,
    prNumber: null,
    prUrl: null,
  };
  const wsCardUi = {
    name: 'card-skeleton',
    branch: 'feat/card-skeleton',
    current: 'feat/card-skeleton',
    detached: false,
    moved: false,
    autoNamed: false,
    path: '~/workspace/checkout-worktrees/card-skeleton',
    repo: '~/workspace/checkout',
    base: 'main',
    gone: false,
    dirty: 0,
    merged: true,
    prNumber: 142,
    prUrl: 'https://github.com/acme/checkout/pull/142',
  };

  const sClaude = {
    id: 'demo-claude-oauth',
    key: 'claude:demo-claude-oauth',
    tool: 'claude',
    project: 'checkout',
    cwd: wsOauth.path,
    workspace: wsOauth,
    inGit: true,
    title: copy('OAuth 토큰 자동 갱신 구현', 'Implement OAuth token auto-refresh'),
    lastReply: copy('갱신 테스트 실행 전 명령어 승인을 기다리고 있어요.', 'Waiting for command approval before running refresh tests.'),
    updated: now - 2 * 60000,
    created: now - 45 * 60000,
    model: 'claude-sonnet-4-6',
    running: 'run-demo-claude',
    live: true,
    attention: {
      kind: 'permission',
      detail: 'Bash: npm test -- auth/refresh.test.js',
      at: now - 90000,
      live: true,
    },
  };

  const sCodex = {
    id: 'demo-codex-retry',
    key: 'codex:demo-codex-retry',
    tool: 'codex',
    project: 'checkout',
    cwd: wsRetry.path,
    workspace: wsRetry,
    inGit: true,
    title: copy('결제 재시도 백오프 정책', 'Payment retry backoff policy'),
    lastReply: copy('재시도 상한과 지터 전략을 선택해주세요.', 'Please choose the retry cap and jitter strategy.'),
    updated: now - 5 * 60000,
    created: now - 60 * 60000,
    model: 'gpt-5.4',
    live: false,
    attention: {
      kind: 'question',
      detail: copy('429 응답 시 기본 백오프 전략을 어떻게 둘까요?', 'Which default backoff strategy should we use for 429 responses?'),
      at: now - 4 * 60000,
      live: false,
    },
  };

  const sOpenCode = {
    id: 'demo-oc-i18n',
    key: 'opencode:demo-oc-i18n',
    tool: 'opencode',
    project: 'design-system',
    cwd: '~/workspace/design-system',
    inGit: true,
    title: copy('다크 테마 대비 토큰 정리', 'Refine dark theme contrast tokens'),
    lastReply: copy('WCAG AA 대비 검사를 마치고 토큰 6개를 업데이트했어요.', 'Finished WCAG AA contrast checks and updated 6 tokens.'),
    updated: now - 8 * 60000,
    created: now - 90 * 60000,
    running: 'run-demo-oc',
    live: true,
  };

  const sAgy = {
    id: 'demo-agy-map',
    key: 'agy:demo-agy-map',
    tool: 'agy',
    project: 'field-notes',
    cwd: '~/workspace/field-notes',
    inGit: true,
    title: copy('여행 기록 지도 필터 설계', 'Design travel map filters'),
    lastReply: copy('계절별·지역별 클러스터링 설계안을 정리했어요.', 'Drafted the seasonal and regional clustering plan.'),
    updated: now - 22 * 60000,
    created: now - 140 * 60000,
    pinned: true,
  };

  const sRecent1 = {
    id: 'demo-codex-order',
    key: 'codex:demo-codex-order',
    tool: 'codex',
    project: 'checkout',
    cwd: '~/workspace/checkout',
    inGit: true,
    title: copy('주문 내역 검색 인덱스 추가', 'Add order history search index'),
    lastReply: copy('날짜 필터와 검색 쿼리 최적화를 완료했고 테스트를 통과했어요.', 'Date filters and query optimization are ready and tests pass.'),
    updated: now - 35 * 60000,
    created: now - 180 * 60000,
  };

  const sRecent2 = {
    id: 'demo-claude-ds',
    key: 'claude:demo-claude-ds',
    tool: 'claude',
    project: 'design-system',
    cwd: '~/workspace/design-system',
    inGit: true,
    title: copy('키보드 포커스 링 일관화', 'Unify keyboard focus rings'),
    lastReply: copy('버튼·입력창·모달의 포커스 링을 공통 토큰으로 맞췄어요.', 'Aligned focus rings across buttons, inputs, and dialogs.'),
    updated: now - 50 * 60000,
    created: now - 210 * 60000,
    terminal: 'busy',
    live: true,
  };

  const sessions = [sClaude, sCodex, sOpenCode, sRecent2, sAgy, sRecent1];

  const projects = [
    {
      id: 'checkout',
      name: 'checkout',
      path: '~/workspace/checkout',
      status: 'active',
      archived: false,
      idleDays: 0,
      lastActivity: now - 2 * 60000,
      sessions: 14,
      tools: { claude: 6, codex: 5, agy: 2, opencode: 1 },
      note: copy(
        'Stripe 웹훅 서명 검증은 항상 raw body 기준 유지.\nOAuth 리프레시 PR(#143) 머지 후 staging 배포 예정.',
        'Always verify Stripe webhook signatures against the raw body.\nDeploy to staging after OAuth refresh PR (#143) merges.'
      ),
      lastSession: { title: copy('OAuth 토큰 자동 갱신 구현', 'Implement OAuth token auto-refresh') },
    },
    {
      id: 'design-system',
      name: 'design-system',
      path: '~/workspace/design-system',
      status: 'active',
      archived: false,
      idleDays: 0,
      lastActivity: now - 8 * 60000,
      sessions: 9,
      tools: { claude: 4, opencode: 3, codex: 2 },
      lastSession: { title: copy('다크 테마 대비 토큰 정리', 'Refine dark theme contrast tokens') },
    },
    {
      id: 'field-notes',
      name: 'field-notes',
      path: '~/workspace/field-notes',
      status: 'active',
      archived: false,
      idleDays: 0,
      lastActivity: now - 22 * 60000,
      sessions: 5,
      tools: { agy: 3, claude: 2 },
      lastSession: { title: copy('여행 기록 지도 필터 설계', 'Design travel map filters') },
    },
  ];

  const activeRuns = [
    {
      id: 'run-demo-claude',
      tool: 'claude',
      sessionId: sClaude.id,
      cwd: sClaude.cwd,
      status: 'running',
      startedAt: now - 110000,
      prompt: copy('토큰 만료 5분 전 자동 갱신 로직을 구현하고 테스트까지 돌려줘', 'Implement 5-minute pre-expiry auto-refresh and run the tests'),
      model: 'claude-sonnet-4-6',
      perm: 'auto',
      title: sClaude.title,
      waiting: true,
      waitingKind: 'approval',
    },
    {
      id: 'run-demo-oc',
      tool: 'opencode',
      sessionId: sOpenCode.id,
      cwd: sOpenCode.cwd,
      status: 'running',
      startedAt: now - 75000,
      prompt: copy('WCAG AA 대비 기준으로 다크 토큰을 점검해줘', 'Check dark tokens against WCAG AA contrast'),
      model: 'qwen-2.5-coder-32b',
      perm: 'auto',
      title: sOpenCode.title,
      waiting: false,
      waitingKind: null,
    },
  ];

  const approvalEvent = {
    t: 'approval',
    requestId: 'req-appr-1',
    tool: 'Bash',
    displayName: 'Bash',
    summary: 'npm test -- auth/refresh.test.js',
    description: copy('OAuth 토큰 갱신 단위 테스트 실행', 'Run OAuth token refresh unit tests'),
    reason: copy('테스트 스크립트 실행 권한이 필요해요', 'Permission needed to execute test script'),
    input: { command: 'npm test -- auth/refresh.test.js', description: copy('토큰 갱신 단위 테스트 실행', 'Run refresh unit tests') },
    suggestions: ['Bash(npm test:*)'],
    alwaysOptions: [{ destination: 'projectSettings', suggestions: ['Bash(npm test:*)'] }],
    perm: 'auto',
    at: now - 90000,
  };

  const memoryEvent = {
    t: 'memory',
    project: 'checkout',
    from: ['codex', 'agy'],
    items: 4,
    activities: 2,
    recalled: 2,
    servers: 1,
    sections: [
      {
        title: copy('고정 규칙 · 피드백', 'Pinned rules & preferences'),
        items: [copy('모든 인증 엔드포인트는 raw body 검증과 멱등성 키를 유지', 'Keep raw-body verification and idempotency keys on all auth endpoints')],
      },
      {
        title: copy('최근 다른 CLI 활동', 'Recent cross-CLI activity'),
        items: [copy('Codex (fix/retry-backoff): 429 재시도 백오프 모듈 초안 작성 중', 'Codex (fix/retry-backoff): Drafting 429 retry backoff module')],
      },
    ],
  };

  const claudeMessages = [
    {
      role: 'user',
      ts: now - 14 * 60000,
      text: copy(
        '토큰 만료 5분 전에 백그라운드에서 자동 갱신되도록 `src/auth/refresh.js`를 구현하고, 동시 요청이 겹칠 때 중복 갱신이 안 일어나게 잠금을 걸어줘.',
        'Implement background token refresh 5 minutes before expiry in `src/auth/refresh.js`, and deduplicate concurrent refresh requests with a shared in-flight promise.'
      ),
    },
    {
      role: 'assistant',
      ts: now - 10 * 60000,
      text: copy(
        '공유 메모리의 인증 규칙에 맞춰 `src/auth/refresh.js`에 단일 in-flight 프로미스 잠금을 추가하고, 만료 5분 전 선제 갱신 로직과 단위 테스트(`auth/refresh.test.js`)를 작성했습니다.\n\n변경 요약:\n- `scheduleRefresh()`에서 만료 300초 전 타이머 등록\n- 동시 요청 시 기존 `inflightRefresh` 재사용\n- 실패 시 지수 백오프 훅 연결 (`fix/retry-backoff` 브랜치 인터페이스와 호환)',
        'Implemented a shared in-flight promise lock in `src/auth/refresh.js` following the project auth conventions, and added unit tests in `auth/refresh.test.js`.\n\nSummary of changes:\n- Schedule proactive refresh 300s before expiry in `scheduleRefresh()`\n- Reuse the active `inflightRefresh` promise across concurrent callers\n- Expose retry hook compatible with the `fix/retry-backoff` branch'
      ),
    },
    {
      role: 'user',
      ts: now - 2 * 60000,
      text: copy('좋아, 방금 작성한 단위 테스트를 실행해서 통과하는지 확인해줘.', 'Looks good—run the new unit tests to verify everything passes.'),
    },
  ];

  const codexMessages = [
    {
      role: 'user',
      ts: now - 18 * 60000,
      text: copy(
        '결제 게이트웨이가 429를 반환할 때 재시도 백오프 정책을 정리해줘. 다른 작업 공간에서 진행 중인 OAuth 갱신과 충돌하지 않게 별도 모듈로 분리해줘.',
        'Design a retry backoff policy for 429 responses from the payment gateway as a standalone module so it stays clean alongside the OAuth refresh worktree.'
      ),
    },
    {
      role: 'assistant',
      ts: now - 5 * 60000,
      text: copy(
        '`src/http/backoff.js` 초안을 만들었습니다. `Retry-After` 헤더를 우선 존중하고, 헤더가 없을 때의 기본 정책을 정하기 위해 아래 선택지를 확인해주세요.',
        'I drafted `src/http/backoff.js` honoring `Retry-After` headers first. Before finalizing the fallback curve when no header is present, please pick your preferred strategy below.'
      ),
    },
  ];

  const codexPendingAsk = {
    requestId: 'ask-codex-1',
    at: now - 4 * 60000,
    questions: [
      {
        header: copy('백오프 전략', 'Backoff strategy'),
        question: copy('429 응답에 Retry-After 헤더가 없을 때 기본 백오프 전략을 어떻게 둘까요?', 'Which fallback backoff curve should we use when 429 omits Retry-After?'),
        multiSelect: false,
        options: [
          {
            label: copy('Full Jitter 지수 백오프 (권장)', 'Exponential with Full Jitter (Recommended)'),
            description: copy('최대 3회 · 250ms → 2s 범위에서 분산 재시도', 'Up to 3 retries · randomized spread from 250ms to 2s'),
          },
          {
            label: copy('고정 간격 + 짧은 지터', 'Fixed interval + light jitter'),
            description: copy('최대 2회 · 1초 간격으로 예측 가능한 지연 유지', 'Up to 2 retries · predictable ~1s spacing'),
          },
        ],
      },
    ],
  };

  const gitFilesOauth = [
    { xy: ' M', path: 'src/auth/refresh.js', status: 'modified', code: 'M', additions: 42, deletions: 6, binary: false, untracked: false },
    { xy: 'A ', path: 'test/auth/refresh.test.js', status: 'added', code: 'A', additions: 68, deletions: 0, binary: false, untracked: false },
    { xy: ' M', path: 'src/http/client.js', status: 'modified', code: 'M', additions: 14, deletions: 3, binary: false, untracked: false },
  ];

  const gitInfoMain = {
    branch: 'main',
    upstream: 'origin/main',
    ahead: 0,
    behind: 0,
    dirty: 0,
    changed: [],
    files: [],
    commits: [
      { hash: 'c204b77', ts: now - 180 * 60000, subject: 'feat(orders): index order history search queries' },
      { hash: '9e41d0a', ts: now - 320 * 60000, subject: 'feat(ui): add checkout card skeleton (#142)' },
    ],
  };

  const gitInfoOauth = {
    branch: 'feat/oauth-refresh',
    upstream: 'origin/feat/oauth-refresh',
    ahead: 2,
    behind: 0,
    dirty: gitFilesOauth.length,
    changed: gitFilesOauth.map((f) => `${f.xy} ${f.path}`),
    files: gitFilesOauth,
    commits: [
      { hash: 'a8f3c12', ts: now - 12 * 60000, subject: 'feat(auth): deduplicate concurrent OAuth token refreshes' },
      { hash: '5d1e904', ts: now - 40 * 60000, subject: 'test(auth): add pre-expiry refresh timing coverage' },
      { hash: 'c204b77', ts: now - 180 * 60000, subject: 'feat(orders): index order history search queries' },
    ],
  };

  const sampleDiff = `diff --git a/src/auth/refresh.js b/src/auth/refresh.js
index 4b825dc..91f0a21 100644
--- a/src/auth/refresh.js
+++ b/src/auth/refresh.js
@@ -12,9 +12,24 @@ const REFRESH_MARGIN_MS = 5 * 60 * 1000;
+let inflightRefresh = null;
+
 export async function ensureFreshToken(session, fetcher) {
   if (session.expiresAt - Date.now() > REFRESH_MARGIN_MS) {
     return session.accessToken;
   }
-  const next = await fetcher.refresh(session.refreshToken);
-  return next.accessToken;
+  if (!inflightRefresh) {
+    inflightRefresh = fetcher
+      .refresh(session.refreshToken)
+      .finally(() => { inflightRefresh = null; });
+  }
+  const next = await inflightRefresh;
+  session.accessToken = next.accessToken;
+  session.expiresAt = next.expiresAt;
+  return next.accessToken;
 }`;

  const memoryItems = [
    {
      id: 1,
      kind: 'feedback',
      text: copy('모든 결제·인증 PR은 단위 테스트 통과를 확인한 뒤 머지하고, Stripe 웹훅은 raw body 검증을 유지한다.', 'Verify unit tests before merging auth/payment PRs and always keep raw-body Stripe webhook verification.'),
      tags: 'auth, stripe, testing',
      sourceKey: 'user',
      sourceTool: 'user',
      branch: 'main',
      pinned: true,
      archived: false,
      created: now - 5 * 86400000,
      updated: now - 2 * 86400000,
      seq: 1,
    },
    {
      id: 2,
      kind: 'decision',
      text: copy('OAuth 리프레시는 단일 in-flight 프로미스 잠금으로 중복 호출을 막고 만료 5분 전에 선제 갱신한다.', 'Deduplicate OAuth token refresh via a single in-flight promise and trigger proactively 5m before expiry.'),
      tags: 'oauth, refresh',
      sourceKey: 'claude:demo-claude-oauth',
      sourceTool: 'claude',
      branch: 'feat/oauth-refresh',
      pinned: false,
      archived: false,
      created: now - 15 * 60000,
      updated: now - 10 * 60000,
      seq: 8,
    },
    {
      id: 3,
      kind: 'decision',
      text: copy('429 응답 백오프는 Retry-After 헤더를 우선 적용하며, 별도 http/backoff.js 모듈로 분리한다.', 'Honor Retry-After headers first for 429 responses and keep retry logic isolated in http/backoff.js.'),
      tags: 'http, retry, 429',
      sourceKey: 'codex:demo-codex-retry',
      sourceTool: 'codex',
      branch: 'fix/retry-backoff',
      pinned: false,
      archived: false,
      created: now - 20 * 60000,
      updated: now - 6 * 60000,
      seq: 9,
    },
    {
      id: 4,
      kind: 'gotcha',
      text: copy('로컬 Vite 개발 서버는 포트 5173이 점유되면 5174로 이동하므로 테스트 시 감지된 포트를 확인한다.', 'Local Vite dev server shifts from 5173 to 5174 when busy—check the detected server port before running E2E.'),
      tags: 'vite, dev-server',
      sourceKey: 'agy:demo-agy-map',
      sourceTool: 'agy',
      branch: 'main',
      pinned: false,
      archived: false,
      created: now - 3 * 86400000,
      updated: now - 86400000,
      seq: 6,
    },
  ];

  const statePayload = {
    attention: { count: 2, sig: 'demo-sig-2' },
    tools: [
      { id: 'claude', name: 'Claude Code', installed: true },
      { id: 'codex', name: 'Codex', installed: true },
      { id: 'agy', name: 'Antigravity', installed: true },
      { id: 'opencode', name: 'OpenCode', installed: true },
    ],
    settings: { setupDone: true, sharedMemory: true, routinesEnabled: true },
    catalogs: {
      claude: { models: [{ id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6', short: 'Sonnet 4.6', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' }] },
      codex: { models: [{ id: 'gpt-5.4', label: 'GPT-5.4', short: 'GPT-5.4', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' }] },
      agy: { models: [{ id: 'gemini-3-pro', label: 'Gemini Pro', short: 'Gemini Pro', efforts: ['low', 'medium', 'high'], defaultEffort: 'high' }] },
      opencode: { models: [{ id: 'qwen-2.5-coder-32b', label: 'Qwen 2.5 Coder 32B', short: 'Qwen 32B' }] },
    },
    permissions: {
      claude: [
        { id: 'plan', label: copy('읽기만', 'Read-only'), simple: true, simpleLabel: copy('읽기만', 'Read-only') },
        { id: 'auto', label: copy('자동', 'Auto'), simple: true, simpleLabel: copy('자동', 'Auto') },
        { id: 'full', label: copy('전체 허용', 'Full access'), simple: true, simpleLabel: copy('전체 허용', 'Full access'), danger: true },
      ],
      codex: [
        { id: 'plan', label: copy('읽기만', 'Read-only'), simple: true, simpleLabel: copy('읽기만', 'Read-only') },
        { id: 'auto', label: copy('자동', 'Auto'), simple: true, simpleLabel: copy('자동', 'Auto') },
        { id: 'full', label: copy('전체 허용', 'Full access'), simple: true, simpleLabel: copy('전체 허용', 'Full access'), danger: true },
      ],
      agy: [{ id: 'auto', label: copy('자동', 'Auto'), simple: true, simpleLabel: copy('자동', 'Auto') }],
      opencode: [{ id: 'auto', label: copy('자동', 'Auto'), simple: true, simpleLabel: copy('자동', 'Auto') }],
    },
    runs: activeRuns,
    unread: 2,
    lastEventId: 0,
    home: '~',
    defaultCwd: '~/workspace',
    version: '0.19.0',
    boot: 'demo-boot',
    os: 'linux',
    features: { routines: true },
    extensions: [],
  };

  return {
    copy,
    statePayload,
    sessions,
    projects,
    activeRuns,
    approvalEvent,
    memoryEvent,
    claudeMessages,
    codexMessages,
    codexPendingAsk,
    wsOauth,
    wsRetry,
    wsCardUi,
    gitInfoMain,
    gitInfoOauth,
    sampleDiff,
    memoryItems,
    home: {
      attention: [sClaude, sCodex],
      attentionSig: 'demo-sig-2',
      live: [sOpenCode, sRecent2],
      pinned: [sAgy],
      recent: [sRecent1],
      activeProjects: projects,
      unattended: { items: [], total: 0, today: 0 },
      stats: { sessions: 28, projects: 3, week: 24, weekProjects: 3 },
      runs: activeRuns,
      unread: 2,
    },
    usage: {
      tools: {
        claude: { periods: { today: { input: 42000, output: 18500, cacheRead: 165000 } } },
        codex: { periods: { today: { input: 51000, output: 14200, cacheRead: 120000 } } },
        agy: { periods: { today: { input: 28000, output: 9400, cacheRead: 88000 } } },
        opencode: { periods: { today: { input: 19500, output: 7200, cacheRead: 42000 } } },
      },
    },
    limits: {
      claude: { windows: [{ label: '5h', usedPercent: 34, resetsAt: now + 7200000 }] },
      codex: { windows: [{ label: '5h', usedPercent: 58, resetsAt: now + 5400000 }] },
      agy: { windows: [{ label: '5h', usedPercent: 18, resetsAt: now + 9000000 }] },
    },
  };
}

function startMockServer(lang) {
  const fx = buildFixtures(lang);
  const sseClients = new Map(); // runId -> Set<res>
  let approvedOnce = false;
  let claudeMsgs = [...fx.claudeMessages];

  const sendSse = (res, obj) => {
    try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* ignore */ }
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;

    const json = (obj, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(obj));
    };

    if (p === '/i18n.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(`window.LANG=${JSON.stringify(lang)};window.LOCALE=${JSON.stringify(lang === 'ko' ? 'ko-KR' : 'en-US')};window.I18N_EN=${JSON.stringify(enDict)};window.t=(ko,vars)=>{let s=LANG==='ko'?ko:(I18N_EN[ko]??ko);return vars?s.replace(/\\{(\\w+)\\}/g,(m,k)=>vars[k]??m):s;};document.documentElement.lang=LANG;`);
      return;
    }

    if (p === '/api/state') return json(fx.statePayload);
    if (p === '/api/home') return json(fx.home);
    if (p === '/api/sessions') return json({ items: fx.sessions, total: fx.sessions.length });
    if (p === '/api/usage') return json(fx.usage);
    if (p === '/api/limits') return json(fx.limits);
    if (p === '/api/events' || p.startsWith('/api/events/after/')) return json({ items: [] });
    if (p === '/api/push') return json({});
    if (p === '/api/boxes') return json({ items: [] });
    if (p === '/api/scheduled') return json({ items: [] });
    if (p === '/api/terminals') return json({ supported: true, ack: true, defaultCwd: '~/workspace/checkout', terminals: [] });
    if (p === '/api/runs') return json({ runs: fx.activeRuns });
    if (p === '/api/projects') return json({ projects: fx.projects });
    if (p === '/api/routines') return json({ routines: [], runs: [], starters: [] });
    if (p === '/api/vscode') return json({ url: 'vscode://file/workspace/checkout-worktrees/oauth-refresh', os: 'linux', installed: true });
    if (p === '/api/mcp/effective') return json({ servers: [{ name: 'github', status: 'connected', tools: 12 }, { name: 'postgres', status: 'connected', tools: 6 }] });
    if (p === '/api/workspaces/inspect') return json({ workspace: fx.wsOauth });

    // Session detail endpoints
    const sessMatch = p.match(/^\/api\/sessions\/([^/]+)\/([^/]+)$/);
    if (sessMatch) {
      const [, tool, id] = sessMatch;
      const metaOnly = url.searchParams.get('meta') === '1';
      if (id === 'demo-claude-oauth') {
        if (metaOnly) return json({ session: { terminal: null, background: false, running: approvedOnce ? null : 'run-demo-claude' } });
        return json({
          session: fx.sessions[0],
          messages: claudeMsgs,
          total: claudeMsgs.length,
          hasMore: false,
          run: approvedOnce ? null : fx.activeRuns[0],
          outcome: null,
          pendingAsk: null,
          askMcpStrict: false,
          links: { from: [], to: [] },
        });
      }
      if (id === 'demo-codex-retry') {
        if (metaOnly) return json({ session: { terminal: null, background: false, running: null } });
        return json({
          session: fx.sessions[1],
          messages: fx.codexMessages,
          total: fx.codexMessages.length,
          hasMore: false,
          run: null,
          outcome: null,
          pendingAsk: fx.codexPendingAsk,
          askMcpStrict: true,
          links: { from: [], to: [] },
        });
      }
      const found = fx.sessions.find((s) => s.tool === tool && s.id === id) || fx.sessions[0];
      if (metaOnly) return json({ session: { terminal: null, background: false, running: null } });
      return json({
        session: found,
        messages: [{ role: 'assistant', ts: found.updated, text: found.lastReply }],
        total: 1,
        hasMore: false,
        run: null,
        outcome: null,
        pendingAsk: null,
        askMcpStrict: false,
        links: { from: [], to: [] },
      });
    }

    // Live SSE stream for Claude Code run
    const sseMatch = p.match(/^\/api\/runs\/([^/]+)\/stream$/);
    if (sseMatch) {
      const runId = sseMatch[1];
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      if (!sseClients.has(runId)) sseClients.set(runId, new Set());
      sseClients.get(runId).add(res);
      req.on('close', () => sseClients.get(runId)?.delete(res));
      if (runId === 'run-demo-claude') {
        sendSse(res, { i: 0, ...fx.memoryEvent });
        sendSse(res, { i: 1, t: 'text', text: fx.copy('단위 테스트를 실행해 토큰 갱신 잠금과 타이머 동작을 검증하겠습니다.\n', 'Running the unit tests to verify token refresh locking and pre-expiry timing.\n') });
        if (!approvedOnce) {
          sendSse(res, { i: 2, ...fx.approvalEvent });
        }
      }
      return;
    }

    // Interactive approval POST for demo video/GIF
    const apprMatch = p.match(/^\/api\/runs\/([^/]+)\/approval$/);
    if (apprMatch && req.method === 'POST') {
      const runId = apprMatch[1];
      req.resume();
      req.on('end', () => {
        approvedOnce = true;
        const doneText = fx.copy(
          '단위 테스트를 실행해 토큰 갱신 잠금과 타이머 동작을 검증했습니다.\n\n✅ `auth/refresh.test.js` — **6/6 테스트 통과** (0.42s)\n- 동시 요청 10건 → 단일 리프레시 호출 확인\n- 만료 5분 전 선제 갱신 타이머 동작 확인',
          'Verified token refresh locking and pre-expiry timing with the unit tests.\n\n✅ `auth/refresh.test.js` — **6/6 tests passed** (0.42s)\n- 10 concurrent requests → single refresh call verified\n- Pre-expiry 5m refresh timer verified'
        );
        claudeMsgs = [...fx.claudeMessages, { role: 'assistant', ts: now, text: doneText }];
        json({ ok: true });
        const clients = sseClients.get(runId) || new Set();
        for (const c of clients) {
          sendSse(c, { i: 3, t: 'approval_done', requestId: 'req-appr-1', behavior: 'allow', scope: 'once' });
        }
        setTimeout(() => {
          for (const c of clients) {
            sendSse(c, {
              i: 4,
              t: 'text',
              text: fx.copy(
                '\n✅ `auth/refresh.test.js` — **6/6 테스트 통과** (0.42s)\n- 동시 요청 10건 → 단일 리프레시 호출 확인\n- 만료 5분 전 선제 갱신 타이머 동작 확인',
                '\n✅ `auth/refresh.test.js` — **6/6 tests passed** (0.42s)\n- 10 concurrent requests → single refresh call verified\n- Pre-expiry 5m refresh timer verified'
              ),
            });
            sendSse(c, { i: 5, t: 'done', ok: true });
          }
        }, 550);
      });
      return;
    }

    // Project detail endpoints
    if (p === '/api/projects/checkout') {
      return json({
        project: fx.projects[0],
        sessions: fx.sessions.filter((s) => s.project === 'checkout'),
        git: fx.gitInfoMain,
        services: [
          { kind: 'github', name: 'acme/checkout', url: 'https://github.com/acme/checkout' },
          { kind: 'vercel', name: 'checkout-prod', site: 'https://checkout.example.com', url: 'https://vercel.com' },
        ],
        servers: [
          { id: 'srv-1', project: 'checkout', title: 'Vite dev', cmd: 'npm run dev', label: 'npm run dev', cwd: '~/workspace/checkout', port: 5173, running: true, web: true, saved: true, local: true },
        ],
        workspaces: 3,
        workAreas: [fx.wsOauth, fx.wsRetry, fx.wsCardUi],
        repoSync: { branch: 'main', defaultBranch: 'main', behind: 0, ahead: 0, clean: true },
      });
    }
    if (p === '/api/projects/checkout/git') {
      const area = url.searchParams.get('area') || '';
      if (!area) return json({ git: fx.gitInfoMain, workspace: null });
      return json({ git: fx.gitInfoOauth, workspace: fx.wsOauth });
    }
    if (p === '/api/projects/checkout/git/diff') {
      const file = url.searchParams.get('file') || 'src/auth/refresh.js';
      return json({ file, untracked: false, binary: false, diff: fx.sampleDiff, truncated: false });
    }
    if (p === '/api/projects/checkout/git/sync') {
      return json({ repoSync: { branch: 'main', defaultBranch: 'main', behind: 0, ahead: 0, clean: true } });
    }
    if (p === '/api/projects/checkout/memory') {
      return json({
        project: 'checkout',
        enabled: true,
        memoryOff: false,
        globalEnabled: true,
        items: fx.memoryItems,
        archived: [],
        activities: [
          { id: 1, key: 'claude:demo-claude-oauth', tool: 'claude', branch: 'feat/oauth-refresh', ts: now - 3 * 60000, line: fx.copy('OAuth 토큰 갱신 잠금 구현 및 테스트 작성', 'Implemented OAuth refresh lock and tests') },
          { id: 2, key: 'codex:demo-codex-retry', tool: 'codex', branch: 'fix/retry-backoff', ts: now - 6 * 60000, line: fx.copy('429 백오프 모듈 초안 작성', 'Drafted 429 retry backoff module') },
        ],
        stats: { seq: 9, archived: 2, extractionsSinceDream: 3, lastDreamAt: now - 3600000 },
      });
    }
    if (p === '/api/projects/checkout/skills') {
      return json({ project: [{ id: 'pr-review', name: 'pr-review', description: fx.copy('PR 보안·테스트 체크리스트', 'PR security & test checklist'), tools: ['claude', 'codex'], uses: 7 }], global: [] });
    }

    if (p.startsWith('/api/')) return json({});

    // Static assets
    const rel = VENDORS[p] || `public${p === '/' ? '/index.html' : p}`;
    const file = path.join(root, rel);
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({
        origin: `http://127.0.0.1:${port}`,
        resetDemoState() { approvedOnce = false; claudeMsgs = [...fx.claudeMessages]; },
        close: () => new Promise((r) => {
          for (const set of sseClients.values()) for (const res of set) { try { res.end(); } catch {} }
          sseClients.clear();
          server.closeAllConnections?.();
          server.close(r);
        }),
      });
    });
  });
}

async function setupContext(browser, origin, lang, { viewport, mobile = false, recordVideo = null }) {
  const opts = {
    viewport,
    deviceScaleFactor: 1,
    isMobile: mobile,
    hasTouch: mobile,
    locale: lang === 'ko' ? 'ko-KR' : 'en-US',
    timezoneId: 'Asia/Seoul',
    colorScheme: 'light',
    serviceWorkers: 'block',
  };
  if (recordVideo) opts.recordVideo = recordVideo;
  const context = await browser.newContext(opts);
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin || url.hostname === 'cdn.jsdelivr.net') return route.continue();
    return route.abort();
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    localStorage.setItem('baton.theme', 'light');
    localStorage.setItem('baton.palette', 'forest');
  });
  return { context, page, errors };
}

function convertVideo(webmPath, gifPath, mp4Path) {
  // High-quality 2-pass palette GIF optimized for GitHub README (~2-3.5 MB)
  const palettePath = `${webmPath}.palette.png`;
  const vf = 'fps=7,scale=920:-1:flags=lanczos';
  execFileSync('ffmpeg', ['-y', '-i', webmPath, '-vf', `${vf},palettegen=max_colors=128:stats_mode=diff`, palettePath], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-y', '-i', webmPath, '-i', palettePath, '-lavfi', `${vf} [x]; [x][1:v] paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`, gifPath], { stdio: 'ignore' });
  fs.rmSync(palettePath, { force: true });

  if (mp4Path) {
    fs.mkdirSync(path.dirname(mp4Path), { recursive: true });
    execFileSync('ffmpeg', [
      '-y', '-i', webmPath,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2',
      mp4Path,
    ], { stdio: 'ignore' });
  }
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const lang of ['en', 'ko']) {
      const mock = await startMockServer(lang);
      try {
        // 1. Desktop Home
        {
          const { context, page, errors } = await setupContext(browser, mock.origin, lang, { viewport: { width: 1440, height: 1080 } });
          await page.goto(`${mock.origin}/#/`);
          await page.waitForSelector('.studio-home .usage-mini .bar');
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(250);
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errors.push('Horizontal overflow on desktop home');
          if (errors.length) throw new Error(errors.join('\n'));
          await page.screenshot({ path: path.join(out, `desktop-${lang}.png`), animations: 'disabled' });
          console.log(`Saved desktop-${lang}.png`);
          await context.close();
        }

        // 2. Mobile Sessions
        {
          const { context, page, errors } = await setupContext(browser, mock.origin, lang, { viewport: { width: 390, height: 844 }, mobile: true });
          await page.goto(`${mock.origin}/#/sessions`);
          await page.waitForSelector('#slist .srow');
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(200);
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errors.push('Horizontal overflow on mobile');
          if (errors.length) throw new Error(errors.join('\n'));
          await page.screenshot({ path: path.join(out, `mobile-${lang}.png`), animations: 'disabled' });
          console.log(`Saved mobile-${lang}.png`);
          await context.close();
        }

        // 3. Split-Pane Workspace: Live Claude Approval Card + Codex Structured Question + Shared Memory
        {
          mock.resetDemoState();
          const { context, page, errors } = await setupContext(browser, mock.origin, lang, { viewport: { width: 1440, height: 900 } });
          await page.goto(`${mock.origin}/#/s/claude/demo-claude-oauth`);
          await page.waitForSelector('.appr-card');
          await page.evaluate(() => {
            window.dispatchEvent(new CustomEvent('baton:split-open', { detail: { tool: 'codex', id: 'demo-codex-retry' } }));
          });
          await page.waitForSelector('.ask-mcp-card');
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(400);
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errors.push('Horizontal overflow on workspace');
          if (errors.length) throw new Error(errors.join('\n'));
          await page.screenshot({ path: path.join(out, `workspace-${lang}.png`), animations: 'disabled' });
          console.log(`Saved workspace-${lang}.png`);
          await context.close();
        }

        // 4. Project Detail: Git Worktree + Shared Memory (2-column desktop view)
        {
          const { context, page, errors } = await setupContext(browser, mock.origin, lang, { viewport: { width: 1440, height: 900 } });
          await page.goto(`${mock.origin}/#/p/checkout`);
          await page.waitForSelector('button[data-stab="git"]');
          await page.click('button[data-stab="git"]');
          const wtChip = page.locator('[data-git-area]').nth(1);
          await wtChip.waitFor();
          await wtChip.click();
          await page.waitForSelector('[data-git-file="src/auth/refresh.js"]');
          await page.evaluate(() => document.fonts.ready);
          await page.waitForTimeout(300);
          if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) errors.push('Horizontal overflow on project');
          if (errors.length) throw new Error(errors.join('\n'));
          await page.screenshot({ path: path.join(out, `project-${lang}.png`), animations: 'disabled' });
          console.log(`Saved project-${lang}.png`);
          await context.close();
        }

        // 5. Interactive Demo Video & GIF (optional --demo)
        if (makeDemo) {
          mock.resetDemoState();
          const tmpVideoDir = fs.mkdtempSync(path.join(root, '.tmp-demo-video-'));
          try {
            const { context, page, errors } = await setupContext(browser, mock.origin, lang, {
              viewport: { width: 1280, height: 760 },
              recordVideo: { dir: tmpVideoDir, size: { width: 1280, height: 760 } },
            });

            // Scene 1: Home dashboard with Needs you inbox & live limits
            await page.goto(`${mock.origin}/#/`);
            await page.waitForSelector('.studio-home .usage-mini .bar');
            await page.evaluate(() => document.fonts.ready);
            await page.waitForTimeout(2000);

            // Scene 2: Jump into Split-Pane Workspace & approve live Claude Code tool request
            await page.goto(`${mock.origin}/#/s/claude/demo-claude-oauth`);
            await page.waitForSelector('.appr-card [data-act="once"]');
            await page.evaluate(() => {
              window.dispatchEvent(new CustomEvent('baton:split-open', { detail: { tool: 'codex', id: 'demo-codex-retry' } }));
            });
            await page.waitForSelector('.ask-mcp-card');
            await page.waitForTimeout(1500);
            await page.hover('.appr-card [data-act="once"]');
            await page.waitForTimeout(450);
            await page.click('.appr-card [data-act="once"]');
            await page.waitForTimeout(2000);

            // Scene 3: Project view -> Shared Memory first, then Git Worktrees & Diff Viewer
            await page.goto(`${mock.origin}/#/p/checkout`);
            await page.waitForSelector('button[data-stab="git"]');
            await page.waitForTimeout(1600);
            await page.click('button[data-stab="git"]');
            const wtChip = page.locator('[data-git-area]').nth(1);
            await wtChip.waitFor();
            await wtChip.click();
            await page.waitForSelector('[data-git-file="src/auth/refresh.js"]');
            await page.waitForTimeout(1300);
            await page.click('[data-git-file="src/auth/refresh.js"]');
            await page.waitForTimeout(2100);

            const videoPath = await page.video().path();
            await context.close();
            if (errors.length) throw new Error(errors.join('\n'));

            const gifPath = path.join(out, `demo-${lang}.gif`);
            const mp4Path = mp4Dir ? path.join(mp4Dir, `baton-demo-${lang}.mp4`) : null;
            convertVideo(videoPath, gifPath, mp4Path);
            const gifKb = Math.round(fs.statSync(gifPath).size / 1024);
            console.log(`Saved demo-${lang}.gif (${gifKb} KB)${mp4Path ? ` + ${mp4Path}` : ''}`);
          } finally {
            fs.rmSync(tmpVideoDir, { recursive: true, force: true });
          }
        }
      } finally {
        await mock.close();
      }
    }
  } finally {
    await browser.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
