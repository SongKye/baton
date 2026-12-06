# Baton Shared Memory Architecture & Methodology

이 문서는 Baton의 프로젝트 공유 메모리(**Shared Memory**) 설계 배경, 업계 코딩 에이전트 메모리 구현 동향과 실증 평가, 그리고 Baton이 채택한 **3-Speed Write / 3-Layer Read** 아키텍처와 세부 메커니즘을 정리합니다.

---

## 1. 문제 정의: 왜 멀티 CLI 공유 메모리가 필요한가

터미널 기반 AI 코딩 CLI는 기본적으로 **세션이 끝나면 맥락이 초기화**됩니다. 여기에 Baton처럼 하나의 저장소에서 여러 AI CLI(Claude Code, Codex, Antigravity, OpenCode 등)와 병렬 작업 공간(`git worktree`)을 함께 사용하는 환경에서는 두 가지 문제가 추가로 발생합니다.

1. **도구 간 기억 단절**: 각 CLI가 자체 메모리나 세션 로그를 갖더라도 저장 위치와 형식이 달라 다른 CLI는 이를 볼 수 없습니다(예: Claude Code의 `~/.claude/projects/<repo>/memory/`는 Codex·Antigravity·OpenCode에서 접근하지 못함).
2. **병렬 세션 간 맥락 충돌**: 다른 세션에서 이미 확정된 설계 결정, 사용자가 교정한 규칙·취향, 비직관적인 버그 원인, 현재 실행 중인 개발 서버 포트 등이 공유되지 않으면 같은 설명을 반복하거나 서로 충돌하는 수정을 하게 됩니다.

Baton Shared Memory는 이 문제를 해결하기 위해 **특정 CLI에 종속되지 않으면서도, 토큰·프롬프트 캐시 효율을 해치지 않고, 시간이 지나도 스스로 정리되는 프로젝트 단위 기억 계층**을 목표로 설계되었습니다.

---

## 2. 업계 구현 동향과 실증 평가

Baton의 설계를 이해하려면 기존 코딩 에이전트 생태계의 메모리 구현 방식과, 학계·실무 벤치마크에서 확인된 **메모리의 실제 효용 및 실패 패턴**을 함께 볼 필요가 있습니다.

### 2.1 Claude Code: Auto Memory + Auto Dream
* **이원화 구조**: 개발자가 직접 관리하는 정적 지침(`CLAUDE.md`)과, 에이전트가 작업 중 스스로 기록하는 동적 메모리(`~/.claude/projects/<repo>/memory/`)를 분리합니다.
* **파일 기반 + 인덱스 하드캡**: 별도 벡터 DB 없이 마크다운 파일을 사용합니다. 루트 파일인 `MEMORY.md`를 목차로 두고 **200줄·25KB 하드캡**을 걸어 세션 시작 시 인덱스만 가볍게 읽으며, 세부 내용은 주제별 파일로 분리하는 점진적 공개(Progressive Disclosure) 방식을 취합니다.
* **Auto Dream(백그라운드 통합)**: 세션이 누적되며 생기는 중복·모순·오래된 메모리를 정리하기 위해 백그라운드 서브에이전트가 **Orient(기존 메모리 파악) → Gather Signal(최근 `.jsonl` 로그 신호 수집) → Consolidate(병합·모순 해소·상대 날짜 절대화) → Prune & Index(가지치기 및 200줄 이내 재정렬)** 4단계를 수행합니다. 이때 소스 코드 수정은 차단되고 메모리 디렉터리만 접근하며, 동시 실행 방지를 위해 파일 락을 사용합니다.

### 2.2 OpenCode & Oh My OpenCode (OmO)
OpenCode 생태계에서는 **작업 연속성 하네스**와 **대화 회상 메모리 플러그인**이 역할이 나뉘어 발전했습니다.
* **Oh My OpenCode (OmO / oh-my-openagent)**:
  * 범용 사용자 기억보다는 **긴 멀티스텝 작업의 상태 유지**에 초점이 있습니다.
  * `boulder.json`(`.sisyphus/` 또는 `.omo/`)에 진행 중인 플랜·세션·서브에이전트 상태를 영속화해 다음 세션에서 `/start-work`로 이어받습니다.
  * **Notepad 시스템**(`.sisyphus/notepads/{plan}/`)으로 작업 중 얻은 지식을 `learnings.md`, `decisions.md`, `issues.md`, `verification.md`, `problems.md` 등으로 구조화해 컨텍스트 폭증을 억제합니다.
  * 실행 계획(`.sisyphus/plans/`), 감사 로그(`ledger.jsonl`), `/handoff` 등을 통해 세션 경계를 넘깁니다.
* **OpenCode 메모리 플러그인 (`opencode-mem`, `opencode-working-memory`, MCP 메모리 등)**:
  * 세션이 유휴(idle) 상태이거나 컴팩션이 일어날 때 백그라운드 LLM이 요약을 추출해 로컬 벡터 DB 또는 `.opencode/` 마크다운 블록(전역/프로젝트 스코프 분리)에 저장하고, 다음 세션 프롬프트에 자동 주입합니다.

### 2.3 실증 연구와 벤치마크가 보여주는 현실
"메모리를 붙이면 에이전트가 무조건 더 똑똑해진다"는 기대와 달리, 최근 제어된 벤치마크와 학계 연구는 **명확한 효용 범위와 실패 조건**을 보여줍니다.

| 관점 | 실증 결과 및 시사점 |
|---|---|
| **코드 품질 vs 탐색 효율** | 실무 저장소 벤치마크(Stompy 등)에서 메모리는 모델의 최종 코드 품질 상한 자체를 끌어올리지는 못함. 대신 여러 파일에 걸친 복잡한 작업에서 저장소를 매번 재탐색하지 않게 해 **턴 수 28~40%, 완료 비용 22~32% 절감** 효과를 보임. 단순 작업에서는 오히려 오버헤드로 작용. |
| **자동 생성 요약의 역효과** | **ETH Zurich 연구**(`AGENTS.md`/`CLAUDE.md`, 438개 태스크 평가)에서 LLM이 코드베이스를 훑어 자동 생성한 컨텍스트 파일은 **작업 성공률을 약 3% 하락**시키고 **추론 비용을 19~23% 증가**시킴. 개발자가 직접 쓴 파일도 **+4% 소폭 개선**에 그침. |
| **Context Rot (문맥 부패)** | 코드에서 바로 읽을 수 있는 장황한 구조 설명이나 규칙을 주입하면, 에이전트가 불필요하게 과탐색(over-exploration)하거나 잡음에 주의력을 분산시켜 성능이 떨어짐. |
| **Stale Memory (오래된 기억)** | 코드가 변경돼 과거 규칙이 무효화되었는데 메모리가 남으면(STALE 벤치마크), 일반 메모리 도구는 **90~100%의 오래된 사실을 현재 사실처럼** 주입해 에이전트가 잘못된 전제로 자신감 있게 오동작함. |

### 2.4 방식별 비교

| 항목 | Claude Code (Auto Memory) | Oh My OpenCode / OpenCode 플러그인 | Baton Shared Memory |
|---|---|---|---|
| **핵심 목적** | 단일 CLI 내 프로젝트 장기 기억 | 작업 플랜 상태 유지(OmO) / 세션 요약 회상(플러그인) | **멀티 CLI·병렬 Worktree 간 프로젝트 맥락 공유** |
| **저장소** | `~/.claude/projects/.../memory/*.md` | `.sisyphus/` 마크다운·JSON / 로컬 벡터 DB(플러그인) | **SQLite(원본) + `.baton/` 마크다운 미러** |
| **멀티 CLI 공유** | 불가 (Claude Code 전용) | OpenCode 중심 | **지원** (Claude/Codex/agy/OpenCode 공통 + Claude 메모리 읽기 전용 브리지) |
| **정리·수명주기** | Auto Dream 4단계 (200줄·25KB 캡) | 플랜 단위 Notepad / 플러그인별 상이 | **L0/L1/L2 + 코드 강제 상한(30/5) + `gh` 이슈 상태 연동 아카이브** |
| **프롬프트 주입** | 세션 시작 시 인덱스 로드 | 시스템/워크스페이스 블록 주입 | **첫 턴 전체 / 후속 턴 `seq` 델타만(변경 없으면 0토큰), 4,000자 캡** |
| **검색 방식** | 인덱스 키워드 기반 | 파일 탐색 또는 벡터 검색(플러그인) | **외부 DB 없는 <1ms 한/영 하이브리드 BM25 Smart Recall** |

---

## 3. Baton Shared Memory 설계 원칙

업계 실증 결과에서 드러난 실패 모드(Context Rot, 토큰 폭증, 프롬프트 캐시 무효화, Stale Memory)를 구조적으로 피하기 위해 Baton은 다섯 가지 설계 원칙을 따릅니다.

1. **코드와 git에 없는 정보만 저장한다**: 디렉터리 트리, 기술 스택 요약, "PR 머지됨·테스트 통과" 같은 단순 작업 이력은 저장을 금지하고, **결정 이유(`decision`), 사용자 교정·선호(`feedback`), 비직관적 함정(`gotcha`), 미완료 진행 상태(`state`), 외부 참조(`reference`)** 5종류만 추출합니다.
2. **프롬프트 캐시를 깨지 않고 크기를 엄격히 통제한다**: 첫 턴에만 전체 메모리 블록(최대 4,000자)을 주입하고, 같은 세션의 후속 턴에는 **다른 세션이 만든 변경분(delta)만** 전달합니다. 변경이 없으면 프롬프트를 전혀 수정하지 않습니다(0토큰 추가). 또한 블록을 사용자 요청 *뒤*에 붙여 CLI의 대화 프리뷰·자동 제목 생성을 방해하지 않습니다.
3. **크기 제한과 만료를 AI에게만 맡기지 않는다**: LLM 통합(Auto-Dream)에 더해 **코드 자체가 활성 항목 상한과 만료를 강제**합니다.
4. **외부 벡터 DB 의존성 없이 가볍게 동작한다**: 로컬 SQLite와 디스크 마크다운 미러, <1ms 인메모리 한/영 BM25 검색만으로 완결되어 별도 인프라·임베딩 비용이 들지 않습니다.
5. **멀티 CLI·Worktree·보안 제약을 기본 전제로 한다**: CLI별 입력 길이 제한(예: Windows argv 한계), worktree별 파일 접근 범위 제한, dev server 포트 충돌, API 키 유출, CLI 레이트 리밋을 모두 코어 파이프라인에서 방어합니다.

---

## 4. 전체 아키텍처

Baton Shared Memory(`server/memory.js`)는 **쓰기 경로(3-Speed Lifecycle)**와 **읽기 경로(3-Layer Progressive Disclosure)**로 구성됩니다.

```mermaid
flowchart TD
    subgraph Write["쓰기 경로 (3-Speed Lifecycle)"]
        RunEnd["CLI 턴 종료 (run_end)"] --> L0["L0: 즉시 기록 (0토큰) · project_activity + sessions/*.md"]
        L0 --> Debounce["세션별 10초 디바운스 + 프로젝트 직렬 큐"]
        Debounce --> Filter{"0토큰 프리필터 · isWorthExtracting"}
        Filter -- "단순 확인/잡담" --> Skip["L1 스킵"]
        Filter -- "결정·교정·함정 신호" --> L1["L1: 경량 AI 증분 추출 · JSON add(최대2)/update/remove"]
        L1 --> Trigger{"Dream 조건 충족? (12회+6h 또는 25건 초과+30m)"}
        Trigger -- "Yes" --> L2["L2: Auto-Dream 통합 · 병합·모순 해소·아카이브"]
        Trigger -- "No" --> Cap["코드 레벨 상한 강제 · enforceMemoryLimits"]
        L2 --> Cap
    end

    Cap --> DB[("SQLite · project_memory / project_activity")]
    DB --> Mirror["디스크 미러링 · .baton/memory.md & memory/*.md"]

    subgraph Read["읽기 경로 (3-Layer Progressive Disclosure)"]
        Prompt["새 사용자 요청 (withMemory)"] --> Mode{"세션 첫 턴?"}
        Mode -- "Yes (Full)" --> Layer1F["Layer 1 Full (최대 4,000자) · Pinned → Feedback → Recall → Core → State → Activity → Servers"]
        Mode -- "No (Delta)" --> Layer1D["Layer 1 Delta (seen.seq 이후 변경분 + 고신뢰 Recall, 변경 없으면 0토큰)"]
        Layer1F --> Layer2["Layer 2: .baton/memory.md (필요 시 직접 열람)"]
        Layer1D --> Layer2
        Layer2 --> Layer3["Layer 3: .baton/sessions/*.md (타 세션 상세 참조 로그)"]
    end

    DB -. "조회 / BM25 Recall" .-> Prompt
    Mirror -. "Worktree 복사 동기화" .-> Layer2
```

---

### 4.1 쓰기 경로: 3-Speed Lifecycle

#### L0 — 즉시 기록 (0토큰, 디스크 레이스 없음)
* CLI 실행이 끝나면(`recordTurn`) 런타임 이벤트 스트림(`run.events`)에서 사용자 프롬프트, 편집 파일 목록, `AskUserQuestion` 선택 결과, 응답 요약을 즉시 추출합니다.
* `project_activity` 테이블(프로젝트당 최근 60건 유지)에 기록하고 단조 증가 시퀀스(`seq`)를 갱신합니다.
* 아직 L1 추출이 끝나지 않은 직전 턴이라도, 다른 세션이 바로 시작되면 `extracted_turn_seq` 비교를 통해 L0의 상세 요약을 즉시 전달받아 작업 공백을 메웁니다.
* 디바운스 플러시 시점마다 해당 세션의 중립 참조 로그(`.baton/sessions/<tool>-<id8>.md`, 최대 16,000자)를 갱신해 어떤 CLI에서든 이전 대화 맥락을 직접 읽을 수 있게 합니다.

#### L1 — 디바운스 증분 추출 (경량 AI)
* **직렬화 & 디바운스**: 같은 세션에서 연속 대화가 이어지면 10초 디바운스로 턴을 묶고, 같은 프로젝트의 쓰기 작업은 `projectQueues`로 직렬화해 충돌을 방지합니다.
* **0토큰 프리필터 (`isWorthExtracting`)**: 아래 조건 중 하나를 만족하는 턴만 AI 추출을 호출합니다.
  * `AskUserQuestion`으로 사용자가 명시적 선택을 한 경우
  * 사용자 발화에 결정·규칙·금지·원인·주의·아키텍처 등의 한/영 신호어가 포함된 경우 (영문은 단어 경계를 적용해 `support`가 `port`로, `author`가 `auth`로 오탐되지 않게 함)
  * 응답에 `root cause`, `gotcha`, `workaround`, `원인`, `함정` 같은 교훈 신호가 있는 경우
  * 파일 편집이 있고 대화 길이가 400자 이상이거나, 전체 턴이 1,500자 이상인 경우
* **보수적 추출 제약**:
  * 기본 추출 도구는 경량 모델(`memoryTool: claude`, `memoryModel: haiku`, 게이트웨이/미설치 환경 자동 폴백)을 사용하며, 해당 도구의 레이트 리밋 사용률이 **90% 이상이면 추출을 자동 건너뜁니다**.
  * 한 번의 호출당 신규 `add`는 **최대 2건**(`MAX_ADDS_PER_EXTRACTION = 2`)으로 제한하고, 동일 주제는 새 항목 추가보다 기존 항목 `update`를 우선하도록 유도합니다.
  * 항목당 목표 길이는 300자, 하드캡은 400자이며, 초과 시 파일명(`memory.js`)이나 목록 번호(`1.`)를 오인하지 않는 문장 경계 절단(`clipItemText`)을 적용합니다.
* **수동 저장**: 사용자가 채팅 메뉴에서 "이 대화 기억하기"를 누르면(`saveSessionToMemory`) 전체 세션의 첫 목표와 최근 9턴을 묶어 L1 추출을 즉시 실행할 수 있습니다.

#### L2 — Auto-Dream 통합 + 코드 레벨 상한 강제
* **실행 조건 (`afterExtraction`)**:
  * 정기 실행: L1 추출 12회 누적 + 마지막 Dream으로부터 6시간 경과
  * 크기 기반 조기 실행: 미고정 활성 지식이 목표치(25개)를 초과 + 마지막 Dream으로부터 30분 경과
  * 수동 실행: 프로젝트 메모리 화면 또는 API(`POST /api/projects/:pid/memory/dream`)
* **Dream 통합 내용**: 최근 git 커밋 10건과 최근 활동 15건을 함께 보고 (1) 중복·동일 이슈 항목 병합, (2) 완료된 `state` 및 단순 git 이력 제거, (3) 모순 해소(`PINNED` > `feedback` > 최신 순 우선), (4) 잘린 문장 복구 및 상대 날짜 절대화, (5) 여전히 참이지만 일상 주입이 불필요한 항목을 `archive`로 이동합니다.
* **코드 레벨 안전망 (`enforceMemoryLimits`)**:
  * **진행 상태(`state`, 상한 5개)**: 텍스트·태그에서 `#이슈번호`를 추출해 `gh api`로 실제 GitHub 이슈 상태를 조회합니다(10분 캐시, `gh` 미사용 시 자동 우회).
    * 연결된 이슈가 `open` → 14일이 지나도 유지
    * 연결된 이슈가 모두 `closed` → 기간과 무관하게 즉시 아카이브
    * 이슈 참조가 없는 `state` → 14일 미갱신 시 아카이브
  * **활성 지식(상한 30개)**: `ACTIVE_HARD_CAP(30)`을 넘으면 `KIND_WEIGHT × 0.5^(경과일 / 7)` 점수로 하위 항목을 코드가 직접 아카이브합니다(`feedback: 1.5`, `decision/gotcha: 1.0`, `reference: 0.9`).

---

### 4.2 3단 기억 계층 (Memory Tiers)

| 계층 | DB 표현 | 기본 주입 | `.baton/memory.md` | AI 수정/삭제 | 특징 |
|---|---|---|---|---|---|
| **Rule (고정)** | `pinned = 1` | 최우선 (전용 1,200자) | 최상단 표시 | **금지** | 사용자가 확정한 핵심 규칙 |
| **Active (활성)** | `tier = 'active'` | 우선순위·예산 내 주입 | 주제별 미러링 | 허용 | 지식 최대 30개, `state` 최대 5개 |
| **Archived (보관)** | `tier = 'archived'` | 기본 미주입 | 숨김 | 미노출 | **아카이브 시 `seq`를 올리지 않아** 실행 중 세션에 취소 알림을 보내지 않음. 180일 이내에는 Smart Recall에서 높은 점수(+1.0 임계치)일 때만 소환 |

---

### 4.3 읽기 경로: 3-Layer Progressive Disclosure

#### Layer 1 — `<baton-memory>` 인라인 블록 (`withMemory`, 최대 4,000자)

**① 첫 턴 (Full Mode) 예산 배분**
최신성만으로 정렬하면 중요한 사용자 규칙이 밀려나기 때문에, 예산(4,000자)을 역할별로 나누어 고정 순서로 채웁니다. 동시에 하단 활동·개발 서버 영역을 위해 항상 최소 `TAIL_RESERVE(600자)`를 확보합니다.

| 순서 | 섹션 | 예산 상한 | 목적 |
|---:|---|---|---|
| 1 | `Pinned rules (follow strictly)` | 1,200자 | 사용자가 고정한 절대 규칙 |
| 2 | `User preferences & conventions` | 1,400자 | 미고정 `feedback` (사용자 교정·선호 보호) |
| 3 | `Relevant past context` | 1,100자 | 현재 프롬프트에 매칭된 Smart Recall (아카이브 포함, 최대 4건) |
| 4 | `Decisions & gotchas` | 잔여의 52% | 최신 `decision`·`gotcha`·`reference` |
| 5 | `Current state` | 잔여 내 | 활성 `state` (최대 5건) |
| 6 | `Recent activity in other sessions` | 최소 600자 보장 영역 | 다른 세션의 최근 활동(최대 5건) 및 `.baton/sessions/*.md` 경로 |
| 7 | `Dev servers` | 잔여 내 | 현재 worktree의 실행 중 서버(재사용 안내) vs 타 worktree 서버(중단·재사용 금지) |
| 8 | `Claude Code auto-memory` | 최대 900자 | 비-Claude CLI에 Claude 자체 자동 메모리 읽기 전용 브리지 |

**② 후속 턴 (Delta Mode)**
세션별 마지막 확인 지점(`kv` 테이블의 `mem_seen:<tool>:<sessionId>`)의 `seq` 이후 **다른 세션·사용자·Dream이 변경한 항목만** 주입합니다.
* `New / updated decisions & notes`: 새로 추가되거나 수정된 활성 항목
* `No longer applies / revoked`: 삭제(`removed = 1`)된 항목 (아카이브는 제외)
* `Recent activity in other sessions`: 새로 발생한 타 세션 활동
* `Dev servers`: 실행 중인 포트 시그니처(`serversSig`)가 바뀐 경우에만 주입
* `Relevant past project memory`: 아직 이 세션에 보여준 적 없는 과거 항목 중 고신뢰 매칭(`minScore: 4.5`, 최대 2건)
* 위 항목이 하나도 없으면 **아무 블록도 붙이지 않아** 추가 토큰 소비가 0이고 프롬프트 캐시가 그대로 유지됩니다.

#### Layer 2 & Layer 3 — 디스크 미러 및 세션 상세 로그
* **Layer 2**: `.baton/memory.md`(전체 인덱스)와 `.baton/memory/{decisions,feedback,gotchas,state}.md`를 최신 상태로 유지합니다. `.baton/.gitignore`에 `*`를 자동 작성해 저장소의 `git status`를 오염시키지 않습니다.
* **Layer 3**: `.baton/sessions/<tool>-<id8>.md`에 세션별 중립 핸드오프 참조 로그를 기록합니다. Layer 1에서는 파일 경로만 힌트로 제공하고, 깊이 있는 맥락이 필요할 때만 CLI가 직접 파일을 읽습니다.

---

## 5. 세부 기술 메커니즘 및 안전장치

### 5.1 한/영 하이브리드 BM25 Smart Recall (`recallRelevant`)
별도의 임베딩 모델이나 벡터 DB 없이 1ms 미만으로 한국어·영어·코드 식별자를 함께 검색합니다.
* **토크나이저 (`tokenizeSearch`)**:
  * 파일 경로·`snake_case`·`kebab-case`·`camelCase`를 모두 하위 토큰으로 분해하고 원본 경로도 함께 보존합니다.
  * 한국어 단어는 자주 붙는 조사(예: `에서는`, `으로부터`, `으로`, `은/는/이/가/을/를` 등)를 제거한 어간을 함께 인덱싱합니다.
  * 한/영 불용어(`STOP_WORDS`)와 `<baton-memory>`/`<baton-workspace>` 메타 태그를 제거합니다.
* **점수 계산 (`scoreDocument`)**:
  * 프로젝트 내 메모리·활동 전체 코퍼스에서 문서 빈도(DF)를 계산해 IDF 가중치를 적용합니다.
  * 완전 토큰 일치(`3.0 × idf`), 부분 문자열 일치(`2.0 × idf`), 태그 일치(`1.2 × idf`)를 합산하고, 2개 이상의 서로 다른 쿼리 토큰이 함께 출현하면 공출현 보너스(`× (1 + 0.25 × min(matched - 1, 3))`)를 부여합니다.
  * 최신성 보정(`1 + 0.15 / (1 + ageDays / 14)`)을 가볍게 더해 동일 적합도에서 최신 항목을 우대합니다.

### 5.2 데이터 모델 (SQLite)
* `project_memory`: 메모리 항목 본문(`kind`, `text`, `tags`, `source_key`, `branch`, `pinned`, `tier`, `archived_at`, `seq`, `removed`, `removed_reason`).
* `project_activity`: L0 턴 활동 로그(`key`, `tool`, `branch`, `ts`, `seq`, `line`, `detail`, `files`).
* `project_memory_state`: 프로젝트별 단조 증가 `seq`, Dream 카운터(`extractions_since_dream`, `last_dream_at`), L0↔L1 워터마크(`pending_turn_seq`, `extracted_turn_seq`).
* `kv`: 세션별 수신 상태(`mem_seen:<tool>:<sessionId>` → `{ project, seq, serversSig, recalledIds }`).

### 5.3 격리·보안·운영 안전장치
* **프로젝트 자격 검사 (`memoryProject`)**: `HOME`, `~/workspace`, 설정된 `workspaceRoots`, `/tmp`, `.claude/worktrees`, `.codex` 같은 비프로젝트·임시 폴더는 자동 제외합니다. 반면 Baton이 생성한 작업 공간(worktree)은 원본 프로젝트의 메모리를 공유합니다.
* **Worktree 파일 동기화 (`copyMemoryFilesTo`)**: Antigravity처럼 현재 작업 폴더 밖의 파일을 읽지 못하는 CLI를 위해, 프롬프트 주입 시 원본 프로젝트의 `.baton/memory.md`, `.baton/memory/*.md`, 참조된 `.baton/sessions/*.md`를 해당 worktree의 `.baton/`으로 자동 복사합니다.
* **시크릿 마스킹 (`redactSecrets`)**: Anthropic/OpenAI(`sk-...`), GitHub(`ghp_...`, `github_pat_...`), Google(`AIza...`), AWS(`AKIA...`), Slack(`xox...`), `Bearer` 토큰, `API_KEY/SECRET_KEY/PASSWORD` 할당 패턴을 L0·L1·수동 입력·Claude 브리지 전 경로에서 마스킹합니다.
* **프롬프트 오염 방지**: `cleanPrompt()`가 `<baton-memory>` 및 `<baton-workspace>` 블록을 제거해 UI 표시와 후속 L0/L1 추출에 메모리 블록이 재귀적으로 섞이지 않도록 차단합니다.
* **세밀한 제어**: 전역 설정(`sharedMemory`) 및 프로젝트별 `memory_off` 토글로 언제든 끌 수 있습니다.

---

## 6. 현재 한계와 향후 개선 방향

운영 중 관찰된 트레이드오프와 후속 개선 과제는 아래 이슈들로 추적하고 있습니다.

* **Stale 항목 정리 시차 및 Smart Recall 정밀도 개선 ([#221](https://github.com/SongKye/baton/issues/221))**:
  * 이슈 번호 없이 브랜치/PR만 언급된 `state`의 머지 후 조기 아카이브.
  * 특정 파일·라인의 버그를 가리키는 `gotcha`가 코드 수정 이후에도 남는 문제를 줄이기 위해, 최근 변경 파일 기반 Dream 재검증 힌트 도입 검토.
  * 이미 머지된 기능의 상세 스펙형 항목을 근거·제약 중심으로 더 압축하고 조기 아카이브.
  * 부분 문자열 매칭에 의한 우연 일치 잡음을 줄이기 위한 `minScore`·불용어 튜닝.
* **CLI/모델 전용 지시 분리 ([#156](https://github.com/SongKye/baton/issues/156))**:
  * 특정 CLI나 모델에만 해당하는 지시(예: 서명, 특정 도구 전용 옵션)가 프로젝트 공통 규칙으로 저장되어 다른 CLI에 잘못 적용되는 문제 방지.
* **후속 단계 확장 ([#140](https://github.com/SongKye/baton/issues/140))**:
  * 보관함(archived) 탐색·복원 UI, 회상 적중 기반 활용도 추적 등.

---

## 7. 관련 파일 및 검증

* 핵심 구현: `server/memory.js`
* Claude 자동 메모리 브리지·세션 참조 로그: `server/handoff.js`
* 프롬프트 주입 및 API 연동: `server/index.js`, `server/routines.js`, `server/schedule.js`
* 결정론적 단위·통합 검증: `scripts/memory-check.mjs`

```bash
node scripts/memory-check.mjs
```
