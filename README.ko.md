<div align="center">

<img src="public/baton-mark.svg" width="64" height="64" alt="Baton 로고">

# Baton

### 모든 AI 코딩 CLI를 하나의 워크스페이스에서 — 바이브 코딩부터 병렬 개발까지.

**Claude Code · Codex · Antigravity · OpenCode**

여러 AI 코딩 세션을 한곳에 모으고, **프로젝트 공유 메모리**, **Git Worktree 병렬 작업**,<br>
**실시간 권한 승인**, **멀티-CLI 루틴**, **모바일 원격 제어**까지 로컬 브라우저 하나로 이어가세요.

[![CI](https://github.com/SongKye/baton/actions/workflows/ci.yml/badge.svg)](https://github.com/SongKye/baton/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/SongKye/baton?include_prereleases)](https://github.com/SongKye/baton/releases)
[![Node](https://img.shields.io/badge/node-22.13%2B-339933)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[빠른 시작](#빠른-시작) · [왜 Baton인가요?](#왜-baton인가요) · [다른 도구와 비교](#다른-도구와-비교) · [지원하는 CLI](#지원하는-cli) · [폰에서 쓰기](#폰에서-쓰기) · [아키텍처 문서](https://songkye.github.io/baton/)

[English](README.md) · **한국어**

</div>

---

Baton은 **내 컴퓨터에서 바로 실행하는 로컬 우선(Local-first)·Zero-build AI 코딩 워크스페이스**예요. 각 CLI가 남긴 세션을 그대로 불러오고, 대화를 이어가거나 작업 공간을 나눌 때도 쓰던 CLI를 직접 실행합니다. **바이브 코더**에게는 터미널·설정 걱정 없는 직관적인 화면을, **전문 개발자**에게는 병렬 멀티 에이전트 작업 환경을 제공합니다.

[![Baton 인터랙티브 데모: 홈 답변 필요 인박스, 분할 화면 Claude 실시간 권한 승인 및 Codex 질문 카드, 프로젝트 공유 메모리, Git Worktree와 Diff 뷰어](docs/images/demo-ko.gif)](docs/images/demo-ko.gif)

<sub>실제 Baton UI에 예시 데이터를 넣은 데모입니다(Forest 테마): 홈 답변 필요 인박스 → 분할 화면 실시간 Claude 권한 승인 & Codex 질문 카드 → 프로젝트 공유 메모리 · Git Worktree · Diff 뷰어.</sub>

---

## 바이브 코더에게는 쉽게, 전문 개발자에게는 강력하게.

Baton은 처음에 **바이브 코더**들이 복잡한 설치 명령이나 설정 파일 없이 여러 AI 코딩 CLI를 편하게 같이 쓸 수 있도록 출발했어요. 지금은 실제 개발 흐름에 필요한 기능을 꾸준히 다듬어 **전문 개발자**의 병렬 작업까지 매끄럽게 지원합니다.

| 빠르게 만들고 싶을 때 (바이브 코딩) | 프로젝트가 커질 때 (전문 개발) |
|---|---|
| **원클릭 CLI 셋업** — 설치 명령을 찾아 헤매지 않고 클릭으로 CLI 설치·로그인·API/로컬 모델 연결 | **Git Worktree 병렬 격리** — 한 저장소에서 여러 AI를 충돌 없이 동시에 실행(`.env` 자동 복사 · 대화 도중 작업 공간 분리) |
| **한눈에 보는 채팅 UI** — 터미널·백그라운드 세션을 Diff, 사진 첨부, 구조화된 질문 카드로 편하게 이어가기 | **CLI 간 프로젝트 공유 메모리** — 결정사항·컨벤션·실행 중인 개발 서버를 Claude Code·Codex·Antigravity·OpenCode가 자동 공유 |
| **간편한 MCP & 스킬 관리** — MCP 연결 테스트·CLI 간 복사, 말로 설명하면 AI가 `SKILL.md`를 만들어 중복 없이 배치 | **실시간 권한 승인 & 안전장치** — Claude Code가 권한을 요청하면 명령어·Diff를 보고 채팅에서 바로 승인/거부 |
| **폰에서 어디서나 이어가기** — 완료·질문·승인 알림을 푸시로 받고, 답장부터 개발 서버 미리보기까지 | **멀티-CLI 루틴 & 확장 구조** — 비주얼 플로우 편집기·조건부 루프·커밋 고정 승인 게이트, 코어 무수정 `extensions/` 지원 |

---

## 지원하는 CLI

기존 구독 계정뿐만 아니라 **API 키, AWS Bedrock, Google Vertex AI, Azure OpenAI, 사내 게이트웨이, 로컬 모델**(Ollama, LM Studio, vLLM, LiteLLM 등)을 모두 쓸 수 있어요. 터미널에 이미 맞춰둔 회사 환경도 자동으로 인식합니다.

| CLI | 기존 세션 · 대화 · 새 세션 | 사진 | 실시간 한도 | 토큰 사용량 | 인터랙티브 카드 | 지원 백엔드 |
|---|:---:|:---:|:---:|:---:|---|---|
| **Claude Code** | ✓ | ✓ | ✓ | ✓ | 실시간 도구 승인 · 질문 카드 | 구독 · API 키 · Bedrock · Vertex · 게이트웨이/직접 연결 |
| **Codex** | ✓ | ✓ | ✓ | ✓ | 구조화된 질문 카드 | ChatGPT · API 키 · Azure OpenAI · 게이트웨이/직접 연결 |
| **Antigravity** | ✓ | ✓ | ✓ | ✓ | 인라인 계획서(Plan) | Google 계정 |
| **OpenCode** | ✓ | ✓ | — | ✓ | 구조화된 질문 카드 | 무료 모델 · OpenAI 호환 서버 · 로컬 모델 |

<sub>세부 기능은 CLI와 연결 방식에 따라 달라요(OpenCode는 구독 한도가 없어 한도 표시가 없어요). [검증된 CLI 버전](docs/compatibility.md#supported-versions) · [모델 연결 안내](docs/guide.ko.md#내-모델-연결하기)</sub>

---

## 다른 도구와 비교

멀티 에이전트 도구들은 각기 다른 방식으로 같은 문제를 풀어요. [**Orca**](https://github.com/stablyai/orca), [**Herdr**](https://herdr.dev)와 비교했을 때 **Baton**의 강점은 다음과 같습니다.

| 항목 | **Baton** | **Orca** | **Herdr** |
|---|---|---|---|
| **형태 및 런타임** | 로컬 Node.js 서버 + 브라우저 UI (Electron 없음, Zero-build) | 네이티브 데스크톱 앱 (WebGL 터미널 분할) | Rust TUI 멀티플렉서 (`tmux` 스타일) + 클라이언트 |
| **핵심 강점** | 올인원 비주얼 워크스페이스 & CLI 간 컨텍스트 공유 | Worktree 중심 데스크톱 ADE & 터미널 분할 | 에이전트 상태를 인식하는 영속 `tmux` & 소켓 오케스트레이션 |
| **원클릭 CLI 설치 · 온보딩** | **내장 마법사** (CLI 설치·로그인·API/로컬 모델) | 사전 설치된 CLI 사용 | 사전 설치된 CLI 사용 |
| **기존 CLI 세션 허브** | **네이티브 세션 자동 수집 & 리치 채팅 UI로 이어가기** | 터미널 중심 + 대화 보기 | 터미널 중심 (TUI 패널) |
| **CLI 간 프로젝트 공유 메모리** | **자동 3단계 공유 메모리** (BM25 리콜, 캐시 보존 델타, Dream 정리) | 에이전트별 / 수동 마크다운 파일 | 개별 CLI에 위임 |
| **Git Worktree 병렬 작업 & Diff** | **작업 공간**, `.env` 자동 복사, 대화 중 분리, Diff에서 **AI에게 질문**, 안전 정리 | **Worktree 네이티브** 병렬 브랜치 & Diff 리뷰 | **내장** Worktree 명령 |
| **실시간 한도 · 리셋 예약 · 핸드오프** | **실시간 한도**, 리셋 시각 자동 전송 예약, 다른 CLI로 맥락 요약 넘기기 | — | — |
| **CLI 통합 MCP & 스킬 관리** | **MCP 추가·테스트·CLI 간 복사**, AI 스킬 생성 및 중복 없는 배치 | 디스패치 / CLI 설정 | 개별 CLI에서 관리 |
| **멀티-CLI 워크플로우 / 루틴** | **비주얼 플로우 편집기**, 반복 루프, 커밋 고정 승인 게이트 (Beta) | CLI 스크립팅 | 에이전트 간 CLI / 소켓 API |
| **실시간 권한 승인 & 질문 UI** | **Claude 실시간 승인 카드**(명령/Diff) & 구조화된 질문 카드 | 터미널 프롬프트 | 터미널 프롬프트 + 대기 상태 사이드바 |
| **모바일 접속 & 푸시 알림** | **Tailscale 기반 PWA** (앱 설치 불필요, 웹 푸시, 사진 전송) | **모바일 컴패니언 앱** (iOS / Android) | **모바일 앱** / SSH |
| **내장 터미널 & 개발 서버** | **내장 웹 터미널**(모바일 단축키) + 실행 중인 개발 서버 자동 감지 | **WebGL 터미널 분할** + 브라우저 프리뷰 | **영속 터미널 패널** |
| **라이선스 & 무게** | **MIT** · Zero-build, 런타임 의존성 5개 | MIT · 데스크톱 앱 | Apache 2.0 · 단일 Rust 바이너리 |

<sub>Orca와 Herdr의 공개 문서 기준 비교입니다. 터미널 중심 데스크톱 ADE가 맞다면 **Orca**, `tmux` 스타일의 빠른 Rust TUI가 맞다면 **Herdr**, 그리고 CLI 설치부터 공유 메모리·사용 한도·MCP/스킬·Worktree·모바일 제어까지 브라우저 하나로 묶어 쓰고 싶다면 **Baton**이 가장 잘 맞습니다.</sub>

---

## 왜 Baton인가요?

### 1. 분할 화면 멀티 에이전트 · 실시간 권한 승인 · CLI 간 공유 메모리
PC에서 Claude Code, Codex, Antigravity, OpenCode 세션을 나란히 열어두고 동시에 작업하세요. Baton이 프로젝트별 **결정사항·선호 규칙·주의사항·진행 상태·개발 서버**를 정리해 다른 CLI에도 자동 공유합니다(BM25 스마트 리콜 + 캐시 보존 델타 + 주기적 **Dream** 정리). Claude Code가 작업 중 권한을 요청하면 **실시간 승인 카드**(명령어·Diff·허용 범위)가 뜨고, Codex·OpenCode는 **구조화된 질문 카드**로 바로 답할 수 있어요.

[![Baton 분할 화면: Claude Code 실시간 권한 승인 카드와 CLI 간 공유 메모리 전달, 옆 창 Codex 구조화된 질문 카드](docs/images/workspace-ko.png)](docs/images/workspace-ko.png)

<sub>실제 Baton UI에 예시 데이터를 넣은 화면입니다. 이미지를 누르면 크게 볼 수 있어요.</sub>

### 2. 충돌 없는 Git Worktree 병렬 작업 · Diff 뷰어 · 개발 서버
**새 작업 공간**으로 세션을 열면 `<project>-worktrees/<name>` 폴더와 브랜치를 만들고 `.env` 파일도 안전하게 복사해 줍니다. 원래 폴더에서 시작했던 대화를 **작업 도중에 새 Worktree로 분리**할 수도 있어요. 프로젝트의 **Git 탭**에서 Worktree 전환, 변경 Diff 확인 → **AI에게 질문**, **VS Code로 바로 열기**, 개발 서버 관리, PR 머지된 작업 공간의 안전한 정리까지 한 번에 끝납니다.

[![Baton 프로젝트 화면: Git Worktree 병렬 관리, 변경 파일과 AI에게 질문, VS Code 열기, 개발 서버 제어](docs/images/project-ko.png)](docs/images/project-ko.png)

<sub>실제 Baton UI에 예시 데이터를 넣은 화면입니다. 이미지를 누르면 크게 볼 수 있어요.</sub>

### 3. 홈 "답변 필요" 인박스 · 실시간 한도 · 리셋 예약 · 핸드오프
여러 에이전트가 동시에 돌아갈 때도 질문·권한 승인·사용 한도 도달·실패가 발생한 세션만 홈 상단의 **답변 필요** 인박스에 모아줍니다. 4대 CLI의 실시간 사용 한도를 한눈에 확인하고, 한도에 도달하면 **리셋 시각에 자동 전송 예약**을 걸거나 지금까지의 맥락을 요약해 **다른 CLI로 바로 이어가기(Handoff)** 할 수 있어요.

[![Baton PC 대시보드: 답변 필요 인박스, 진행 중인 세션, 4대 CLI 사용 한도, 최근 프로젝트](docs/images/desktop-ko.png)](docs/images/desktop-ko.png)

<sub>실제 Baton UI에 예시 데이터를 넣은 화면입니다. Forest 테마 · PC 화면. 이미지를 누르면 크게 볼 수 있어요.</sub>

### 4. 멀티-CLI 루틴 (Beta)
"PR 교차 리뷰", "이슈 분석 후 보고서 작성" 같은 반복 워크플로우를 말로 설명해 초안을 만들거나 **비주얼 플로우 편집기**로 조립하세요. 단계 간 출력 자동 전달, 조건부 반복 루프, 커밋 고정 사람 승인 게이트까지 지원하며, 채팅에서 `@` 멘션으로 바로 실행할 수 있어요.

### 5. MCP · 스킬 · 권한 설정 · 내장 웹 터미널을 한곳에서
- **MCP**: 프리셋·JSON 붙여넣기·URL·터미널로 추가하고 저장 전 연결 테스트, 기존 설정을 다른 CLI로 복사까지 지원해요.
- **스킬**: 원하는 스킬을 말로 설명하면 AI가 `SKILL.md`를 작성하고, 선택한 CLI 폴더들에 중복 없이 자동 배치해요.
- **내장 웹 터미널 & 설정 편집기**: Baton 하단에서 바로 열리는 진짜 웹 터미널(모바일용 Esc/Tab/Ctrl+C/방향키 버튼 포함)과 각 CLI 권한 설정 편집기를 제공합니다.

---

## 빠른 시작

**설치 명령 한 줄 → 브라우저에서 AI 연결 → 바로 작업 시작.** 별도 빌드나 데이터베이스 설치는 필요 없어요.

### 1. 설치하기

**macOS · Linux · WSL** — 터미널에 붙여넣으세요.

```bash
curl -fsSL https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.sh | bash
```

**Windows** — PowerShell에 붙여넣으세요.

```powershell
irm https://raw.githubusercontent.com/SongKye/baton/main/scripts/install.ps1 | iex
```

Git과 **Node.js 22.13 이상**이 필요해요. Node.js가 없으면 설치 스크립트가 설치를 도와줘요. macOS·Linux·WSL은 Git을 먼저 준비하고, Windows는 `winget`이 있으면 Git 설치도 안내해요. [설치 도움말 · WSL · ZIP](docs/guide.ko.md#빠른-시작)

### 2. 클릭으로 코딩 도구 셋업하기

대시보드의 **시작하기 → AI 연결**에서 쓸 도구를 고르고 **설치**를 누르세요. 각 도구의 공식 설치 방식으로 설치하고 로그인과 연결 테스트까지 안내해요. 구독 계정 외에 API 키·로컬 모델도 연결할 수 있고, 터미널에 설정한 회사 환경(Bedrock·Vertex·사내 게이트웨이 등)도 그대로 인식합니다.

이미 쓰고 있던 CLI가 있다면 기존 세션이 바로 나타나요.

### 3. 이어서 작업하기

**세션**에서 기존 대화를 열거나, **새 세션**에서 원래 폴더 또는 격리된 새 작업 공간(Worktree)을 골라 시작하세요. PC에서는 **분할 화면**으로 여러 대화를 나란히 띄워 작업할 수 있어요.

| 다시 열기 | 방법 |
|---|---|
| macOS · Linux · WSL | 터미널에서 `baton` |
| Windows | 시작 메뉴 또는 바탕화면의 **Baton** 아이콘 |
| 로그인할 때 자동 실행 | **시작하기 → 자동 시작** 켜기 |

<sub>기본 설치 위치는 <code>~/baton</code>이에요. 기본 주소는 macOS·Linux·WSL에서 <a href="http://localhost:7420">localhost:7420</a>, Windows에서 <a href="http://localhost:7421">localhost:7421</a>이며, 포트가 사용 중이면 빈 포트를 자동으로 고릅니다. Codex·Antigravity를 Windows에서 쓴다면 <a href="docs/guide.ko.md#windows-wsl에-설치하기-단계별">WSL 설치 안내</a>를 확인하세요.</sub>

---

## 폰에서 쓰기

<table>
<tr>
<td width="300" align="center">
<img src="docs/images/mobile-ko.png" width="280" alt="Baton 모바일 화면: 여러 CLI의 세션 검색과 진행 상태">
</td>
<td valign="top">
<h3>PC의 AI 에이전트를, 손안에서 이어가세요.</h3>
<p>도구 권한 승인, AI 질문 응답, 사진 전송, 로컬 개발 서버 원격 미리보기, 내장 터미널 조작까지 폰에서 그대로 할 수 있어요. 에이전트가 나를 찾을 때 웹 푸시 알림으로 바로 확인하세요.</p>
<ol>
<li>PC와 폰에 <b>Tailscale</b>을 설치하고 같은 계정으로 로그인</li>
<li><b>시작하기 → 폰 연결 → 내 기기에 공유</b>에서 QR 코드 스캔</li>
<li>폰의 <b>홈 화면에 추가</b>하고 알림 켜기</li>
</ol>
<p>내 개인 Tailscale 네트워크 안에서만 통신합니다. 작업을 이어가려면 <b>PC와 Baton이 켜져 있어야 해요.</b> iOS 푸시 알림은 홈 화면에 추가한 앱에서 동작합니다.</p>
<p><a href="docs/guide.ko.md#폰에서-쓰기">폰 연결 자세히 →</a></p>
<sub>실제 모바일 UI · 예시 데이터</sub>
</td>
</tr>
</table>

---

## 아키텍처 · 보안 · 확장성

- **Zero-build & 가벼운 구조**: 런타임 의존성 단 5개의 Node.js 서버 + 바닐라 브라우저 UI로 동작하며, 설정·고정·공유 메모리·Worktree 메타데이터·루틴을 로컬 SQLite(`data/baton.db`) 하나에 보관합니다. 별도 클라우드 중계 없이 AI 요청은 선택한 CLI와 공급자로 직접 전달돼요.
- **로컬 우선 보안**: 기본 접속 주소는 `127.0.0.1`이며, 모든 API에 Host/Origin·CSRF 검증을 적용하고 원격 접속에는 개인 Tailscale 네트워크를 사용합니다. [접근 제어와 보안 →](SECURITY.md)
- **코어 무수정 확장**: `extensions/<id>/`와 통합 `api.interceptApi` 훅으로 커스텀 인증, API 정책, 카탈로그 프리셋, UI 슬롯을 코어 수정 없이 추가할 수 있어요. [확장 개발 가이드 →](docs/extensions.md)
- **시각 아키텍처 문서**: 런타임, 공유 메모리, Worktree, 루틴, 보안, MCP/스킬, 확장 구조를 다이어그램과 표로 정리한 [**Baton 문서 허브**](https://songkye.github.io/baton/)를 살펴보세요.

---

## 더 알아보기

| 필요한 내용 | 안내 |
|---|---|
| 설치 · WSL · ZIP · 다시 실행 | [설치 가이드](docs/guide.ko.md#빠른-시작) |
| 공유 메모리 · 내 모델 · MCP · 터미널 | [사용 가이드](docs/guide.ko.md) |
| 검증된 CLI 버전 및 호환성 | [CLI 호환성](docs/compatibility.md) |
| 아키텍처 다이어그램 & 설계 문서 | [Baton 문서 허브](https://songkye.github.io/baton/) |
| 커스텀 확장 & 셀프 호스팅 | [확장 가이드](docs/extensions.md) |
| 업데이트 · 문제 해결 | [업데이트](docs/guide.ko.md#업데이트) · [문제 해결](docs/guide.ko.md#문제-해결) |
| 개발 참여 · 변경 내역 | [기여 안내](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) |

[MIT 라이선스](LICENSE) · 자유롭게 사용·수정·배포할 수 있어요. 저작권 표시를 유지해주세요.
