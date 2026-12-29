# LiftLog

> **고정된 루틴과 식단표는 하루만 틀어져도 무너집니다.**
> LiftLog는 내 개인 AI 구독으로 매일 운동과 식단 시간표를 동적으로 짜고, 채팅 한 마디로 즉시 조정해 폰과 Mac을 실시간 동기화하는 개인용 AI 파워빌딩 OS입니다.

<p align="center">
  <img src="docs/screenshots/desktop-workspace-today.png" alt="LiftLog 데스크톱 3컬럼 메인 워크스페이스" width="100%" />
</p>

<p align="center">
  <em>좌측 내비게이션과 허브 상태, 중앙 오늘의 AI 운동 및 식단 시간표, 우측 리사이즈 가능한 AI 코치 채팅과 1탭 제안 카드</em>
</p>

---

## 왜 LiftLog인가요?

기존 운동 기록 앱과 식단 앱은 미리 고정해 둔 4분할 표나 2주 식단표를 그대로 따르도록 설계되어 있습니다. 회식이 생기거나, 수면이 부족하거나, 특정 관절이 뻐근한 날에는 계획 전체가 어긋나고 결국 기록을 멈추게 됩니다.

LiftLog v3는 **하드코딩된 루틴과 식단표를 모두 없애고**, 매일의 컨디션과 대화를 중심으로 훈련과 영양을 실시간 재설계합니다.

| 기존 트래커 앱의 한계 | LiftLog v3의 해결 방식 |
| --- | --- |
| 고정된 분할 루틴과 정적 식단표 | **하드코딩 제로 동적 루틴**: 매일 아침 `06:30` 최근 14일 훈련, 체중, 수면, 관절 상태를 반영해 오늘의 운동과 식단 시간표를 자동 생성합니다. |
| 계획을 바꾸려면 매번 수동 계산 | **채팅 1줄 수정과 1탭 적용**: `"오늘 저녁 고구마 대신 귀리분말로 바꿔줘"`라고 말하면 실시간 AI 작업 과정을 보여주고 제안 카드를 띄웁니다. 버튼 한 번으로 적용하고 언제든 되돌릴 수 있습니다. |
| 통증을 무시한 무리한 증량 추천 | **A2UI 동적 폼과 14일 관절 안전 게이트**: 부위별 통증(NRS)을 추적하는 동적 폼을 채팅으로 즉시 화면에 추가하고, 최근 14일 중등도 이상 통증이 감지되면 고부하 중량 제안을 자동으로 차단합니다. |
| 매달 별도로 쌓이는 AI API 과금 | **개인 AI CLI 구독 활용**: 이미 사용 중인 개인 구독 CLI(`Antigravity CLI`, `Gemini CLI`, `Codex CLI`)를 내 Mac 데스크톱 허브에서 직접 실행해 추가 API 키 비용 없이 코칭을 받습니다. |
| 앱 고칠 때마다 APK 재설치 번거로움 | **APK 재설치 없는 모바일 OTA**: Android APK를 한 번만 설치하면 이후 기능 업데이트는 `ota-manifest/latest.json`과 GitHub Releases 번들로 자동 반영됩니다. |

### 이런 분께 잘 맞습니다

- 파워빌딩(고중량 3대 리프트 + 근비대 볼륨)과 식단을 한 화면에서 함께 관리하고 싶은 분
- 컨디션이나 일정이 바뀔 때마다 AI 코치와 대화해 남은 끼니와 운동 강도를 바로 조정하고 싶은 분
- 외부 클라우드에 내 모든 기록을 맡기기보다, 내 Mac SQLite에 원본을 보관하며 스마트폰과 실시간 동기화하고 싶은 분

---

## 실제 화면으로 보는 사용 흐름

모바일에서는 한 손 조작에 맞춘 하단 4탭(`오늘`, `식단`, `AI 코치`, `대시보드`)으로 빠르게 기록하고, 데스크톱에서는 넓은 3컬럼 워크스페이스에서 타임라인과 AI 코치를 나란히 띄워 관리합니다.

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-today.png" alt="모바일 오늘 화면" width="260" /><br />
      <sub><strong>오늘 탭</strong>: AI 운동과 식단 요약</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-workout-session.png" alt="모바일 운동 실행 화면" width="260" /><br />
      <sub><strong>운동 세션</strong>: 세트 기록과 휴식 타이머</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-ai-coach.png" alt="모바일 AI 코치 화면" width="260" /><br />
      <sub><strong>AI 코치</strong>: 작업 추적과 1탭 제안 적용</sub>
    </td>
  </tr>
</table>

### Step 1. 매일 아침 `06:30` 자동 준비되는 오늘의 운동과 식단 시간표

기상 전 Mac 허브의 아침 스케줄러가 현재 사이클 주차, 전날 훈련 볼륨, 최근 체중 추세를 종합해 오늘의 운동과 시간대별 식단 시간표를 미리 만들어 스마트폰으로 동기화합니다.

- 남은 열량과 탄수화물, 단백질, 지방 게이지가 끼니 완료에 따라 실시간으로 줄어듭니다.
- 이미 먹은 끼니는 `완료`, 지금 먹을 차례는 `지금 식사`, 남은 끼니는 `예정` 상태로 하루 흐름을 한눈에 보여줍니다.
- `어제 / 오늘 / 내일` 전환과 `조정하기` 시트로 계획이 틀어진 끼니만 가볍게 수정할 수 있습니다.

<p align="center">
  <img src="docs/screenshots/desktop-diet-timeline.png" alt="데스크톱 식단 시간표 전체 화면" width="100%" />
</p>

### Step 2. 채팅 한 마디로 루틴과 식단 수정, 실시간 AI 작업 추적, 1탭 적용과 되돌리기

`@assistant-ui/react` 기반의 AI 코치 채팅은 데스크톱 우측 사이드바(드래그로 폭 조절 가능)와 모바일 `AI 코치` 탭에서 동일하게 동작합니다.

- **실시간 작업 과정 추적 (`AiActivityTrace`)**: AI가 식단 기록 확인, 14일 관절 안전 게이트 점검, 매크로 재계산, 스키마 검증을 거치는 단계를 투명하게 펼쳐 볼 수 있습니다.
- **1탭 적용과 안전한 되돌리기**: AI가 만든 운동 계획, 식단 시간표, 식단 프로필, 사이클 방향, A2UI 동적 폼 제안은 구조화된 카드로 표시되며 `오늘 식단에 바로 적용하기` 버튼 한 번으로 상태에 반영됩니다. 적용 직후 하단 알림의 `되돌리기`로 이전 상태로 복구할 수 있습니다.
- **영구 코치 메모리와 자동 컴팩션**: 선호 음식, 운동 시간대, 부상 이력은 **코치 메모리**에 누적 저장되고, 대화가 길어지면 이전 대화를 자동 요약(컴팩션)해 토큰 낭비 없이 장기 맥락을 유지합니다.

### Step 3. 헬스장에서 한 손으로 기록하는 운동 세션과 A2UI 동적 체크인

`오늘 운동 시작하기`를 누르면 AI가 제안한 중량, 세트, 반복 수, 목표 RIR이 바로 채워진 동적 운동 세션이 열립니다.

- 세트를 완료 체크하면 자동으로 휴식 타이머(`+30초`, `건너뛰기` 지원)가 시작되며, 앱이 백그라운드로 내려가도 정확한 경과 시간을 유지합니다.
- 운동 중 기구가 붐비거나 관절이 불편하면 상단 `AI 종목 교체` 버튼으로 대체 종목을 즉시 추천받을 수 있습니다.
- 채팅으로 `"어깨도 아파서 체크인 폼 추가해줘"`처럼 요청하면 Zod로 검증된 **A2UI 동적 폼**이 화면에 추가되어 나만의 컨디션과 통증 항목을 곧바로 기록할 수 있습니다.

### Step 4. 데이터로 보는 성장과 14일 관절 안전 게이트

`사이클과 신체` 대시보드에서는 현재 진행 중인 메조사이클 방향, 7일 평균 체중 변화, 허리 신장비(WHtR), 3대 상대 근력, 식단 준수율, 그리고 세부 운동 분석(0~100 신경계 피로도 CNS, 주간 부위별 볼륨)을 한곳에서 확인합니다.

- 코어 신체 체크인과 A2UI 동적 폼의 통증 기록(`safetyTag: 'joint_pain'`)을 통합해 **14일 관절 안전 상태**를 상시 모니터링합니다.
- 통증 위험이 감지되면 AI 코치 파이프라인의 안전 게이트가 무리한 중량 제안을 자동 제거하고 보호 배지를 표시합니다.

<p align="center">
  <img src="docs/screenshots/desktop-dashboard.png" alt="데스크톱 대시보드 화면" width="100%" />
</p>

### Step 5. 내 Mac에서 돌리는 개인 AI 허브와 6자리 기기 페어링

Mac 데스크톱 허브(`http://127.0.0.1:4318`)는 모든 동기화 이벤트를 로컬 SQLite에 저장하고, 개인 AI CLI 실행과 모바일 기기 페어링을 제어하는 컨트롤 타워입니다.

- 설치된 개인 CLI(`Antigravity`, `Gemini CLI`, `Codex CLI`, `사용자 지정`)를 클릭 한 번으로 전환하고 모델 이름을 지정할 수 있습니다.
- **매일 아침 자동 식단/운동 생성** 시각(예: `06:30`)과 범위(`식단 + 운동`, `식단만`, `운동만`)를 설정합니다.
- 1회용 **6자리 페어링 코드**를 발급해 스마트폰 앱 설정에 입력하면 30초 안에 양방향 실시간 동기화가 연결됩니다.

<p align="center">
  <img src="docs/screenshots/desktop-hub-console.png" alt="데스크톱 허브 관리 콘솔" width="100%" />
</p>

---

## 설치 및 시작 방법

사용 환경에 따라 3가지 방식으로 바로 시작할 수 있습니다.

### 옵션 A. 웹/PWA 체험 모드로 1분 만에 써보기

별도의 서버나 Cloudflare 설정 없이 브라우저 저장소(`localStorage`)만으로 모든 UI와 로컬 데모 상태를 즉시 체험할 수 있습니다.

- **배포된 웹 앱 바로 열기**: https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/
  - iPhone (Safari): 공유 버튼 -> 홈 화면에 추가
  - Android (Chrome): 메뉴 -> 앱 설치 또는 홈 화면에 추가

로컬에서 직접 실행하려면:

```bash
git clone https://github.com/gihwan-dev/hybrid-powerbuilding-pwa.git
cd hybrid-powerbuilding-pwa
npm ci
npm run dev
```

브라우저에서 `http://localhost:5173`을 열면 바로 사용할 수 있습니다.

### 옵션 B. Android APK 설치 및 자동 OTA 업데이트

1. GitHub Releases에서 최신 서명된 APK를 다운로드해 1회 설치합니다.
   - https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest/download/power-hybrid-release.apk
2. 이후 `main` 브랜치에 새 웹 기능이 배포되면, 앱이 `ota-manifest/latest.json`과 GitHub Releases의 SHA-256 검증된 OTA 번들(`ota-bundle-<version>.zip`)을 확인해 APK 재설치 없이 자동 업데이트합니다.

### 옵션 C. Mac 데스크톱 허브 + Cloudflare Workers Relay 연동 (개인 AI 코치 풀 기능)

스마트폰과 Mac 간 실시간 양방향 동기화, 매일 아침 `06:30` 자동 계획 생성, 개인 AI CLI 코칭을 모두 쓰려면 Relay와 Mac 허브를 1회 설정합니다.

#### 1. 사전 요구사항

- **Node.js 24 이상** (`node:sqlite` 내장 모듈 사용)
- **Cloudflare 계정** (Workers + Durable Objects SQLite 무료 티어 사용 가능)
- **개인 AI CLI 중 1개 이상 설치 및 로그인**: `agy` (Antigravity CLI), `gemini` (Gemini CLI), 또는 `codex` (Codex CLI)

#### 2. Cloudflare Relay 배포 (`apps/relay`)

```bash
cd apps/relay
npx wrangler login

# 허브 최초 인증에 사용할 임의의 비밀 문자열 등록
npx wrangler secret put RELAY_BOOTSTRAP_SECRET

# Workers + Durable Object 배포
npx wrangler deploy
```

배포가 끝나면 출력되는 Workers 주소(예: `https://your-relay.workers.dev`)를 기록해 둡니다.

#### 3. Mac 데스크톱 허브 빌드 및 실행 (`apps/hub`)

저장소 루트에서 웹 번들과 허브 데몬을 빌드합니다.

```bash
npm ci
npm run build
npm run build -w @liftlog/hub
```

최초 1회 Relay의 `POST /hub/bootstrap` 엔드포인트에 `X-Bootstrap-Secret` 헤더로 요청해 허브용 `deviceToken`을 발급받고, Mac 로컬 자격 증명 파일(`~/Library/Application Support/liftlog-hub/credentials.json`)에 `0600` 권한으로 저장합니다.

```bash
# 1) Relay에서 허브용 deviceToken 발급 (응답 JSON의 deviceToken 값 확인)
curl -sS -X POST "https://your-relay.workers.dev/hub/bootstrap" \
  -H "X-Bootstrap-Secret: <설정한-부트스트랩-시크릿>" \
  -H "Content-Type: application/json" \
  -d '{"label":"Mac Hub"}'

# 2) 자격 증명 디렉터리 생성 및 credentials.json 저장 (소유자 전용 600 권한)
HUB_DIR="$HOME/Library/Application Support/liftlog-hub"
mkdir -p "$HUB_DIR" && chmod 700 "$HUB_DIR"
cat <<'EOF' > "$HUB_DIR/credentials.json"
{
  "deviceToken": "<발급받은-deviceToken>"
}
EOF
chmod 600 "$HUB_DIR/credentials.json"
```

자격 증명 파일을 저장한 뒤 로컬에서 바로 허브를 실행할 수 있습니다. (파일 저장 대신 임시 테스트를 하려면 `LIFTLOG_RELAY_DEVICE_TOKEN="<발급받은-deviceToken>"` 환경변수로 덮어쓸 수도 있습니다.)

```bash
LIFTLOG_RELAY_URL="https://your-relay.workers.dev" \
node apps/hub/dist/index.mjs
```

Mac을 켤 때마다 허브가 백그라운드에서 자동 실행되도록 `launchd`에 등록하려면:

```bash
npm run install-launchd -w @liftlog/hub -- \
  --relay-url "https://your-relay.workers.dev"

launchctl bootstrap "gui/$(id -u)" \
  "$HOME/Library/LaunchAgents/dev.gihwan.liftlog-hub.plist"
```

#### 4. 6자리 코드로 스마트폰 페어링

1. Mac 브라우저에서 `http://127.0.0.1:4318`을 열고 좌측 메뉴의 **허브 관리** 탭으로 이동합니다.
2. **모바일 기기 페어링** 카드에서 **6자리 코드 발급**을 누릅니다.
3. 스마트폰 LiftLog 앱의 **설정**에서 Relay 주소(`https://your-relay.workers.dev`)와 6자리 코드를 1회 입력하거나 페어링 링크를 열면 실시간 동기화가 완료됩니다.

---

## 개발 및 품질 검증

LiftLog는 레이아웃 회귀, 오버레이 스크롤바 규약, 로컬 날짜 안전성, 보안(시크릿/위험 DOM 차단), 워크스페이스 전체 타입 및 테스트를 3계층 하네스로 검증합니다. 자세한 규칙은 [docs/harness.md](docs/harness.md)를 참고하세요.

```bash
# 전체 품질 검증 (AST 하네스 린트 + 전 워크스페이스 typecheck + 테스트 + PWA 및 허브 빌드)
npm run check:all

# 빠른 AST 및 정적 하네스 검사만 실행
npm run lint:harness
```

---

## 시스템 아키텍처

LiftLog는 **오프라인 우선 클라이언트(PWA / Capacitor Android)**, **Cloudflare Workers Durable Object Relay**, **Mac 로컬 데스크톱 허브(Node 24 + SQLite + 개인 AI CLI)**의 3-Tier 구조로 동작합니다.

```mermaid
flowchart TB
  subgraph Client["클라이언트 (Mobile Capacitor PWA / Desktop Web)"]
    Mobile["Android Capacitor 앱 / 모바일 PWA"]
    Desktop["데스크톱 브라우저 (3컬럼 워크스페이스)"]
    LocalState["로컬 저장소 (Zod 검증 상태 및 오프라인 큐)"]
    Mobile --> LocalState
    Desktop --> LocalState
  end

  subgraph Relay["Cloudflare Workers Relay (apps/relay)"]
    Worker["HTTP 및 WebSocket 게이트웨이"]
    HubDO["LiftlogHubDO (Durable Object SQLite)"]
    Worker --> HubDO
  end

  subgraph MacHub["Mac 데스크톱 허브 (apps/hub, Node 24)"]
    HubApi["로컬 HTTP 서버 (127.0.0.1:4318)"]
    HubDb["로컬 SQLite (이벤트 로그 및 코치 메모리)"]
    Scheduler["아침 06:30 자동 생성 스케줄러"]
    SafetyGate["14일 관절 통증(NRS) 안전 게이트"]
    AiRunner["개인 AI CLI 실행기 (agy / gemini / codex)"]
    HubApi <--> HubDb
    Scheduler --> AiRunner
    HubDb <--> SafetyGate
    SafetyGate <--> AiRunner
  end

  subgraph Release["CI/CD 및 모바일 OTA (GitHub)"]
    Actions["GitHub Actions (하네스 린트, 테스트, 타입체크 및 APK/OTA 빌드)"]
    Releases["GitHub Releases (APK 및 SHA-256 OTA 번들)"]
    Manifest["ota-manifest 브랜치 (latest.json)"]
    Actions --> Releases
    Actions --> Manifest
  end

  Mobile <-->|"6자리 페어링 후 HTTPS / WSS 양방향 동기화"| Worker
  Desktop <-->|"로컬 허브 API 또는 Relay 동기화"| HubApi
  HubApi <-->|"실시간 WebSocket 브리지 및 이벤트 동기화"| Worker
  Manifest -->|"업데이트 확인"| Mobile
  Releases -->|"APK 설치 및 무중단 OTA 번들 적용"| Mobile
```

### 모노레포 디렉터리 구조

| 경로 | 역할 |
| --- | --- |
| `src/` | React 19 + Tailwind CSS v4 + Zustand + `@assistant-ui/react` 프론트엔드 앱 (모바일/데스크톱 반응형 UI, A2UI 렌더러, 도메인 엔진) |
| `packages/sync-protocol/` | 클라이언트, Relay, 허브가 공유하는 동기화 이벤트, 채팅, 제안 카드, A2UI, 동적 폼 Zod 스키마 및 시크릿 검사기 |
| `apps/relay/` | Cloudflare Workers + Durable Object SQLite 기반 실시간 동기화 중계 서버 및 6자리 페어링 인증 |
| `apps/hub/` | Mac용 Node 24 로컬 데스크톱 허브 데몬 (SQLite 저장소, 개인 AI CLI 파이프라인, 14일 관절 안전 게이트, 아침 `06:30` 스케줄러, 컴팩션, `launchd` 설치기) |
| `scripts/harness-lint.mjs` | TypeScript Compiler API 기반 3계층 AST 회귀 방지 린터 |
| `docs/` | 하네스 설계 문서(`docs/harness.md`) 및 README 제품 스크린샷(`docs/screenshots/`) |
