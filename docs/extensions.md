# Baton Extensions & Downstream Operations Guide (#187)

이 문서는 오픈소스 Baton(**Upstream**)을 순수하게 유지하면서, 사내·팀 전용 기능(**Downstream**)을 코어 파일 수정 없이 일관된 방식으로 확장·운영하는 방법을 설명합니다.

> **핵심 원칙**:
> 1. 사내·커스텀 레포에서는 `server/`, `public/` 같은 코어 파일을 직접 수정하지 않고, 모든 전용 코드를 **`extensions/<id>/`** 아래에 격리합니다.
> 2. **기존 Baton API 데이터 교체·가공·차단은 전부 `api.interceptApi(...)` 하나로 통일**합니다. 사내 요구사항 때문에 사외 오픈소스에 기능별 전용 훅을 추가하지 않습니다.

---

## 1. 빠른 시작: 확장 폴더 구조

Baton은 서버가 시작될 때 프로젝트 루트의 `extensions/` 디렉터리를 스캔해 `extensions/<id>/index.js`를 자동으로 불러옵니다. (사외 기본 설치처럼 `extensions/`가 없으면 아무 동작도 하지 않으며 성능/UI 영향이 0입니다.)

```text
baton-downstream/
├── server/                     ← Upstream 그대로 유지 (직접 수정 금지)
├── public/                     ← Upstream 그대로 유지 (직접 수정 금지)
├── extensions/                 ← 사내/커스텀 전용 코드 격리 영역
│   └── company/
│       ├── index.js            ← 진입점: export default function register(api)
│       ├── auth.js             ← (선택) SSO/사내 인증 어댑터
│       ├── cli.js              ← (선택) On-prem CLI 오버라이드
│       ├── interceptors.js     ← (선택) /api/* 래퍼 (한도·MCP·LLM·스킬·정책 등)
│       └── ui/
│           ├── company.js      ← (선택) 프론트엔드 확장 (ES Module)
│           └── company.css     ← (선택) 사내 스타일/브랜딩
└── baton.extensions.json       ← (선택) 활성화/비활성화 목록
```

### 활성화 제어

| 방법 | 동작 |
|---|---|
| 기본 (설정 없음) | `extensions/*/index.js`를 알파벳 순으로 자동 로드 (`.` 또는 `_`로 시작하는 폴더는 무시) |
| `baton.extensions.json` | `{ "enabled": ["company"] }` 또는 `{ "disabled": ["experimental"] }` |
| `BATON_EXTENSIONS=0` | 모든 확장 비활성화 (문제 진단 시 유용) |
| `BATON_EXTENSIONS=company,metrics` | 지정한 확장만 로드 |
| `BATON_EXTENSIONS_DIR=/path/to/ext` | 기본 `extensions/` 대신 다른 폴더 사용 |
| `BATON_EXTENSIONS_STRICT=1` | 확장 로드 오류 시 서버를 즉시 종료 (CI 검증용) |
| `BATON_OFFLINE=1` | 외부 토큰 체크(`api.anthropic.com`, `chatgpt.com`) 및 외부 GitHub 업데이트 확인 비활성화 |

---

## 2. 서버 확장 API (`register(api)`) — 역할 겹침 없는 최소 소켓

`extensions/<id>/index.js`는 `export default function register(api)` (또는 `export async function register(api)`)를 내보냅니다.

| 영역 | 메서드 | 역할 (겹침 없음) |
|---|---|---|
| **기존 API 래핑** | `api.interceptApi(method, pattern, handler)` | 기존 `/api/*` 데이터 교체·가공·차단 **(한도·MCP·LLM·스킬·설정·실행 정책 전부 통일)** |
| **인증 · 사내 신규 API** | `api.registerAuth`, `api.allowHost`, `api.registerRoute` | SSO 로그인 문지기, 사내 도메인 허용, 사내 전용 신규 API(`/api/ext/<id>/*`) |
| **CLI 실행 (OS 영역)** | `api.overrideTool`, `api.registerTool`, `api.beforeRun`, `api.on` | HTTP 바깥에서 CLI 바이너리 지정, 실행 직전 환경변수·인자 주입, 실행 완료 이벤트 수집 |
| **화면 · 저장소 · 폐쇄망** | `api.registerClientAssets`, `api.store`, `api.setOffline` | 브라우저 JS/CSS 자산(`window.BatonExt`), 확장 전용 KV 저장소, 오프라인 모드 |

### ① 기존 API 래핑 (`api.interceptApi`) — 모든 데이터 커스터마이징의 단일 창구

- **`api.interceptApi(method, pattern, handler)`**
  - 기존 코어 `/api/*` JSON 엔드포인트를 감싸(wrap) 요청 본문 검사·변환, 응답 데이터 가공·교체, 또는 요청 차단을 수행합니다.
  - `method`: `'GET'`, `'POST'`, `'DELETE'`, `'PUT'`, `'PATCH'` 또는 `'*'` (모든 메서드)
  - `pattern`: `'/api/limits'`(정확 일치), `'/api/sessions/:tool/:id'`(파라미터), `'/api/limits/*'`(접두사 와일드카드), 또는 `RegExp`. (`/api/instance`, `/api/internal/*`는 보안상 가로챌 수 없습니다.)
  - `handler(ctx, next)`
    - `ctx = { req, url, method, pathname, params, user, body, setBody }`
    - `await ctx.body()`로 JSON 요청 본문을 읽어도 내부 캐시되므로 `await next()` 뒤 코어 핸들러가 그대로 읽을 수 있습니다. 본문을 수정해 코어에 넘기려면 `ctx.setBody(newObj)`를 호출합니다.
    - `await next()`는 코어(또는 다음 래퍼)의 결과(일반 객체 `200` 또는 `[status, obj, headers?]` 튜플)를 반환합니다. `next()`를 호출하지 않고 바로 반환하면 코어 실행을 건너뛰고 응답을 완전히 대체할 수 있습니다.

```js
// 예 1) GET /api/limits — 사내 게이트웨이/Bedrock 한도로 교체 (장애 시 코어 응답 폴백)
api.interceptApi('GET', '/api/limits', async (ctx, next) => {
  const data = await next();
  if (Array.isArray(data)) return data;
  try {
    const custom = await fetchCustomClaudeLimit(ctx.user);
    if (custom) return { ...data, claude: custom };
  } catch { /* 사내 API 일시 장애 시 원래 응답 유지 */ }
  return data;
});

// 예 2) GET /api/mcp/presets — 사내 MCP 프리셋을 상단에 추가 (또는 교체)
api.interceptApi('GET', '/api/mcp/presets', async (ctx, next) => {
  const data = await next();
  if (Array.isArray(data)) return data;
  return { ...data, presets: [CORP_WIKI_PRESET, ...(data.presets || [])] };
});

// 예 3) POST /api/runs — 비동기 토큰 갱신, 정책 검사, 기본 모델 보정
api.interceptApi('POST', '/api/runs', async (ctx, next) => {
  const b = await ctx.body();
  if (b?.model === 'blocked-model') return [403, { error: 'This model is disabled by policy.' }];
  await refreshCorpTokenIfNeeded(ctx.user);
  if (!b?.model) ctx.setBody({ ...b, model: 'corp-default-model' });
  return next();
});
```

### ② 인증 & 사내 전용 신규 API
- **`api.registerAuth(handler)`**
  - `handler(req, ctx)` — `ctx = { url, isLocal, isLoopback, defaultAuthorized, allowed }`
  - 반환값:
    - `null` / `undefined`: 다음 핸들러 또는 기본 로컬/Tailscale 인증(`authorized`)으로 위임
    - `{ ok: true, user: { id, name, email } }`: 요청 허용 + `req.batonUser` 및 `/api/state`의 `extensions.user`에 사용자 정보 주입
    - `{ ok: false, status?: 401, redirect?: '/api/ext/company/auth/login', body?, headers? }`: 차단 또는 SSO 로그인 리다이렉트
- **`api.registerRoute(method, subpath, handler, opts?)`**
  - `/api/ext/<id>/<subpath>`에 사내 전용 라우트 등록 (`:param` 지원).
  - `handler(req, url, params, { res, body, send, user })` — 일반 객체(`200 JSON`), `[status, obj, headers?]`, 또는 `res` 직접 응답.
  - `opts = { public: true }`: 로그인 전에도 접근 가능한 공개 경로(SSO 로그인/콜백). 기본으로 로컬/프록시(`isLoopback`)만 허용하며 원격 직접 접속은 `{ public: true, allowRemote: true }` 명시.
- **`api.allowHost(matcher)`**
  - 사내 도메인(예: `'.corp.local'`)을 same-site 검사에서 허용합니다.

### ③ CLI 실행 (HTTP 바깥의 OS 프로세스 영역)
- **`api.overrideTool(id, patch)`** / **`api.registerTool(def)`**
  - 기존 `'claude' | 'codex' | 'agy' | 'opencode'`의 `bins`, `loggedIn`, `install`, `note` 등을 덮어쓰거나 새 도구 ID를 등록합니다.
- **`api.beforeRun((ctx) => ...)`**
  - 모든 CLI 실행(채팅·루틴·예약·핸드오프) 직전 `server/runner.js`에서 동기로 호출됩니다.
  - `ctx = { tool, sessionId, cwd, prompt, model, effort, perm, user, bin, args, env }`
  - 반환 `{ bin?, args?, env?, abort? }`로 바이너리·인자·환경변수를 동적으로 조정합니다.
- **`api.on(event, listener)` / `api.onEvent(listener)`**
  - 이벤트: `'run_start'`, `'run_end'`, `'server_ready'` (또는 `'*'`).
  - `run_end` payload: `{ event, run, user, result, cwd }` → 사용자별 사용 통계·감사 로그 수집에 활용합니다.

### ④ 화면 자산 · 저장소 · 오프라인 모드
- **`api.registerClientAssets({ js: ['ui/company.js'], css: ['ui/company.css'], publicDir: 'ui' })`**
  - 등록된 파일만 `/ext/<id>/...` 경로로 안전하게 서빙되며, 브라우저가 Baton 부팅 시 자동으로 로드합니다.
- **`api.store.get(key, fallback)` / `api.store.set(key, value)`**
  - Baton SQLite DB의 `kv` 테이블에 `ext:<id>:<key>`로 격리 저장합니다 (스키마 변경 없음).
- **`api.setOffline(true)`**
  - 폐쇄망/온프렘 환경에서 외부 토큰·업데이트 HTTP 확인을 비활성화합니다.

---

## 3. 프론트엔드 확장 API (`window.BatonExt`)

`registerClientAssets({ js: ['ui/company.js'] })`로 등록된 ES 모듈은 첫 화면이 그려지기 전에 로드되며 `window.BatonExt`를 사용할 수 있습니다.

```js
const ext = window.BatonExt;

// 1. 상단 바 우측에 사용자 배지 / 버튼 추가
ext.registerSlot('topbar-right', () => {
  const user = ext.getUser();
  if (!user) return '';
  return `<a class="btn sm ghost" href="#/ext/company">${ext.esc(user.name || user.id)}</a>`;
});

// 2. 홈 화면 상단 배너 (예: 사내 공지 / SSO 로그인 안내)
ext.registerSlot('home-banner', () => ({
  html: `<div class="banner" id="corp-notice"><span>사내 LLM 게이트웨이 안내</span><button class="btn sm" data-go>열기</button></div>`,
  onMount(el) {
    el.querySelector('#corp-notice [data-go]')?.addEventListener('click', () => { location.hash = '#/ext/company'; });
  },
}));

// 3. 설정 / 도구 화면에 사내 섹션 추가
ext.registerSlot('settings-section', () => `
  <div class="section"><div class="section-h"><h2>사내 연동</h2></div>
    <div class="card"><a class="setting" href="#/ext/company"><div class="l"><b>사내 계정 · LLM 설정</b><span>SSO 및 사내 프리셋</span></div><span class="muted">›</span></a></div>
  </div>
`);

// 4. 사내 전용 화면 등록 (#/ext/company)
ext.registerRoute('#/ext/company', async () => {
  const v = ext.shell({ title: '사내 연동', fab: false });
  const info = await ext.api('/api/ext/company/status');
  v.innerHTML = `<div class="card"><pre>${ext.esc(JSON.stringify(info, null, 2))}</pre></div>`;
}, 'settings');
```

**지원 UI 슬롯 목록**: `'topbar-right'`, `'home-banner'`, `'settings-section'`, `'tools-section'`

---

## 4. 실전 예제: 4가지 사내 요구사항을 일관된 구조로 연결하기

```js
// extensions/company/index.js
export const meta = { id: 'company', name: 'Company Extension', version: '0.1.0', apiVersion: 1 };

export default function register(api) {
  api.setOffline(true);

  // 1) On-prem CLI 바이너리 / 로그인 체크 (OS 프로세스 영역)
  api.overrideTool('opencode', {
    bins: ['opencode-onprem', 'opencode'],
    optionalLogin: true,
    note: { ko: '사내 On-prem OpenCode CLI를 사용합니다.', en: 'Uses the internal On-prem OpenCode CLI.' },
  });

  api.beforeRun((ctx) => ({
    env: { ...ctx.env, CORP_USER_ID: ctx.user?.id || '' },
  }));

  // 2) 기존 API 데이터 교체/추가 — 전부 interceptApi 하나로 통일
  api.interceptApi('GET', '/api/limits', async (ctx, next) => {
    const data = await next();
    if (Array.isArray(data)) return data;
    // 사내 게이트웨이/Bedrock 한도 조회 후 claude 항목만 교체 (실패 시 원래 응답 유지)
    return data;
  });

  api.interceptApi('GET', '/api/mcp/presets', async (ctx, next) => {
    const data = await next();
    if (Array.isArray(data)) return data;
    const corpPreset = {
      id: 'corp-wiki',
      name: '사내 위키 MCP',
      icon: 'book',
      cat: 'work',
      transport: 'http',
      target: 'https://mcp.corp.internal/wiki',
      desc: '사내 위키 문서를 검색합니다.',
      fields: [],
      form: { name: 'corp-wiki', transport: 'http', target: 'https://mcp.corp.internal/wiki', pairs: '', inputs: [], oauth: false },
    };
    return { ...data, presets: [corpPreset, ...(data.presets || [])] };
  });

  // 3) SSO 인증 + 사내 전용 API + 사용 이벤트 수집
  api.registerAuth((req, ctx) => {
    const ssoUser = req.headers['x-corp-sso-user'];
    if (ssoUser) return { ok: true, user: { id: String(ssoUser) } };
    if (ctx.isLocal()) return { ok: true, user: api.store.get('sso_user', null) };
    return { ok: false, status: 401, redirect: '/api/ext/company/auth/login' };
  });

  api.registerRoute('GET', '/auth/login', (req, url, params, { res }) => {
    res.writeHead(302, { Location: 'https://sso.corp.internal/authorize' });
    res.end();
  }, { public: true });

  api.registerRoute('GET', '/status', (req, url, params, { user }) => ({
    ok: true,
    offline: api.offline,
    user,
  }));

  api.on('run_end', ({ run, user }) => {
    // 사내 수집 엔드포인트로 비동기 전송 (실패해도 Baton 실행에 영향 없음)
    void run; void user;
  });
}
```

---

## 5. 사내 GitHub(Downstream) 셋업 · 동기화 · 운영 주의사항

### 5-1. 최초 1회 셋업 (사외 → 사내 GitHub)

```bash
# 1. 사외 Baton을 로컬에 클론
git clone https://github.com/SongKye/baton.git baton-corp
cd baton-corp

# 2. 원격 이름 정리: 사외=upstream, 사내=origin
git remote rename origin upstream
git remote add origin https://<사내-github-도메인>/<조직>/baton.git

# 3. 읽기 전용 upstream-main 브랜치와 운영 main 브랜치 생성 후 사내에 푸시
git checkout -b upstream-main
git push -u origin upstream-main
git checkout -b main
git push -u origin main
```

> **권장**: 사내 GitHub 설정에서 `upstream-main` 브랜치에 Branch Protection(직접 커밋 금지)을 걸어 두세요.

### 5-2. 사외 업데이트를 사내로 가져오기 (주 1회 또는 릴리스 태그마다)

```bash
# 외부망 연결이 되는 환경:
git fetch upstream
git checkout upstream-main
git reset --hard upstream/main
git push origin upstream-main

# main으로 머지 PR 생성 (코어를 건드리지 않았으므로 충돌 거의 0)
git checkout -b chore/sync-upstream-$(date +%Y%m%d) main
git merge upstream-main
git push -u origin HEAD
```

외부망이 단절된 환경에서는 사외 PC에서 `git bundle create baton-upstream.bundle main`으로 번들 파일을 만들어 반입한 뒤, 사내에서 `git fetch ./baton-upstream.bundle main:upstream-main`으로 동일하게 갱신합니다.

### 5-3. 사내 레포용 AI 가드레일 (`AGENTS.md` / `CLAUDE.md` 템플릿)

```markdown
## Downstream Rules (사내 레포 작업 규칙)
1. `server/` 및 `public/` 코어 파일은 직접 수정하지 마세요.
2. 사내 전용 기능(On-prem CLI, 사내 LLM, 내장 MCP/Skill, 사내 SSO, 사내 UI)은 모두 `extensions/<name>/` 안에 작성하세요.
3. 확장 작성 방법은 `docs/extensions.md`를 따르세요.
4. 기존 `/api/*` 응답 가공·교체나 요청 정책 검사는 전부 `api.interceptApi(...)` 하나로 통일해 `extensions/` 안에서 직접 구현하세요. (사외에 기능별 전용 훅을 요청하지 마세요.)
5. `interceptApi` 안에서 사내 외부 API를 호출할 때는 반드시 `try/catch`로 감싸 장애 시 `await next()`의 코어 응답으로 폴백되게 작성하세요.
6. 사외 Upstream(`SongKye/baton`)에 이슈를 올리는 경우는 Baton 자체의 범용 버그/기능으로 한정하며, 반드시 회사명·내부 주소·사내 수치를 제거한 뒤 작성하세요.
```

### 5-4. 사내 레포용 코어 수정 방지 CI (`.github/workflows/downstream-guard.yml` 예시)

```yaml
name: Downstream Core Guard
on: [pull_request]
jobs:
  check-core-unchanged:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - name: Verify core files match upstream-main
        run: |
          CHANGED=$(git diff --name-only origin/upstream-main...HEAD -- server/ public/)
          if [ -n "$CHANGED" ]; then
            echo "::warning::Core files differ from upstream-main (move to extensions/):"
            echo "$CHANGED"
            exit 1
          fi
```

### 5-5. Wrapper(`interceptApi`) 중심 운영 시 꼭 챙겨야 할 주의사항

1. **업스트림 동기화 시 스모크 테스트가 핵심 안전망입니다**
   - `interceptApi`는 사외 Baton의 `/api/*` 응답 JSON 모양에 직접 의존합니다.
   - 사외 새 버전(`upstream-main`)을 머지할 때 사내에서 래핑한 엔드포인트(`/api/limits`, `/api/mcp/presets`, `/api/state` 등)의 응답 구조를 검증하는 **사내 스모크 테스트**를 사내 CI에 두세요. 구조가 바뀌었으면 사내 `extensions/`의 해당 래퍼만 새 버전에 맞춰 수정하면 됩니다.
2. **제거된 기능별 훅을 참조하지 않도록 사내 `AGENTS.md`·초기 템플릿을 최신화하세요**
   - 이전 훅 방식(`registerMcpPresets`, `registerConnectPresets`, `registerSkillCatalog`, `prepareRun`)은 일관성을 위해 제거되고 모두 `api.interceptApi`로 통일되었습니다.
3. **래퍼 내부 장애 격리 (Fail-open)**
   - `interceptApi` 안에서 사내 외부 API 호출이 예외를 던지면 해당 코어 API가 `500`을 반환합니다. 반드시 `try/catch`로 감싸 일시 장애 시 `await next()`의 원래 코어 응답이 정상 표시되게 작성하세요.
4. **역할 경계 기억하기**
   - `interceptApi`는 HTTP `/api/*` 데이터에 대한 만능 래퍼이지만, **CLI 프로세스 실행 자체**는 `overrideTool`/`beforeRun`을 쓰고, **Baton UI 자체의 버그**는 사외 코어에서 고쳐야 합니다.
