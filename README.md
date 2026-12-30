<div align="center">

<h1>LiftLog</h1>

<p><strong>어제 회식하고 오늘 어깨가 뻐근한데, 앱은 여전히 4분할을 시킵니다.</strong></p>

<p>매일 아침 내 컨디션에 맞춰 운동과 식단을 새로 짜고, 채팅 한 마디로 바꾸는 개인용 AI 피트니스 앱</p>

<p>
  <a href="https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/">웹에서 바로 체험</a> |
  <a href="https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest/download/power-hybrid-release.apk">Android APK 받기</a> |
  <a href="#설치-방법">설치 방법</a> |
  <a href="#시스템-아키텍처">아키텍처</a>
</p>

</div>

<p align="center">
  <img src="docs/screenshots/desktop-workspace-today.png" alt="LiftLog 데스크톱 메인 워크스페이스" width="100%" />
</p>

<p align="center">
  <em>오늘의 AI 운동과 식단 시간표, 실시간 AI 코치 채팅을 한 화면에서 관리합니다.</em>
</p>

---

## 고정 루틴 대신, 매일 오늘에 맞춥니다

<table>
  <tr>
    <td width="33%" valign="top">
      <strong>고정 루틴은 버렸습니다</strong><br /><br />
      매일 아침 <code>06:30</code>, 최근 14일 운동과 체중, 컨디션을 반영해 오늘 계획만 새로 만듭니다.
    </td>
    <td width="33%" valign="top">
      <strong>채팅 한 마디, 버튼 한 번</strong><br /><br />
      저녁 메뉴 교체도, PT 완료 기록도 말로 전하고 1탭으로 반영합니다.
    </td>
    <td width="33%" valign="top">
      <strong>API 추가 과금 제로</strong><br /><br />
      이미 쓰는 개인 AI 구독과 내 Mac을 그대로 연결해 내 데이터는 내 Mac에 보관합니다.
    </td>
  </tr>
</table>

---

## 실제 화면으로 보는 3가지 장면

### 눈 뜨면 오늘 운동과 식단이 이미 와 있습니다

일어나기 전에 오늘의 운동과 시간대별 식단이 스마트폰에 도착합니다.
헬스장에서는 한 손으로 세트와 휴식 타이머를 기록하고, 먹은 끼니는 탭 한 번으로 넘깁니다.

<table>
  <tr>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-today.png" alt="모바일 오늘 화면" width="260" /><br />
      <sub><strong>오늘 탭</strong>: AI 운동과 식단 요약</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-workout-session.png" alt="모바일 운동 세션 화면" width="260" /><br />
      <sub><strong>운동 세션</strong>: 세트 기록과 휴식 타이머</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/screenshots/mobile-ai-coach.png" alt="모바일 AI 코치 화면" width="260" /><br />
      <sub><strong>AI 코치</strong>: 작업 과정과 1탭 제안</sub>
    </td>
  </tr>
</table>

<p align="center">
  <img src="docs/screenshots/desktop-diet-timeline.png" alt="데스크톱 식단 시간표 전체 화면" width="100%" />
</p>

### 저녁 메뉴 변경도, PT 완료 기록도 채팅 한 마디로

> "오늘 저녁 고구마 대신 귀리분말로 바꿔줘"
> "방금 끝낸 등 PT 5종목, 오늘 운동 완료로 기록해줘"

AI 코치가 취향과 이력을 기억해 제안 카드를 만들고, 버튼 한 번으로 반영하거나 즉시 되돌립니다.

<p align="center">
  <img src="docs/screenshots/desktop-pt-completion.png" alt="채팅으로 PT 5종목 완료 기록을 1탭 반영하는 화면" width="100%" />
</p>

### 어깨가 뻐근한 주에는 알아서 무게를 낮춥니다

최근 14일 관절 통증이 감지되면 무리한 고중량 제안을 자동으로 막아 부상을 예방합니다.
필요한 컨디션이나 통증 체크인 항목도 채팅 한 줄로 바로 화면에 추가할 수 있습니다.

<p align="center">
  <img src="docs/screenshots/desktop-dashboard.png" alt="데스크톱 사이클과 신체 대시보드 화면" width="100%" />
</p>

### 내 Mac에서 돌리고, 6자리 코드로 30초 연결

내 Mac 데스크톱 허브에서 AI 엔진과 아침 자동 생성 시각을 관리하고, 6자리 코드로 스마트폰을 바로 연결합니다.

<p align="center">
  <img src="docs/screenshots/desktop-hub-console.png" alt="데스크톱 허브 관리 콘솔 화면" width="100%" />
</p>

---

## 설치 방법

- **웹/PWA 바로 체험**: [LiftLog 웹 앱 열기](https://gihwan-dev.github.io/hybrid-powerbuilding-pwa/) (별도 서버 없이 브라우저에서 즉시 체험)

```bash
git clone https://github.com/gihwan-dev/hybrid-powerbuilding-pwa.git
cd hybrid-powerbuilding-pwa
npm ci
npm run dev
```

- **Android 앱 설치**: [최신 APK 다운로드](https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/latest/download/power-hybrid-release.apk) (1회 설치 후 기능 업데이트는 재설치 없이 자동 반영)

<details>
<summary><strong>Mac 데스크톱 허브 + Cloudflare Relay 셀프호스팅 가이드 펼치기</strong></summary>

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

자격 증명 파일을 저장한 뒤 로컬에서 바로 허브를 실행할 수 있습니다. (임시 테스트 시에는 `LIFTLOG_RELAY_DEVICE_TOKEN="<발급받은-deviceToken>"` 환경변수로 덮어쓸 수 있습니다.)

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

</details>

<details>
<summary><strong>개발 및 품질 검증 명령 (npm run check:all)</strong></summary>

LiftLog는 레이아웃 회귀, 오버레이 스크롤바 규약, 로컬 날짜 안전성, 보안(시크릿/위험 DOM 차단), 워크스페이스 전체 타입 및 테스트를 3계층 하네스로 검증합니다. 자세한 규칙은 [docs/harness.md](docs/harness.md)를 참고하세요.

```bash
# 전체 품질 검증 (AST 하네스 린트 + 전 워크스페이스 typecheck + 테스트 + PWA 및 허브 빌드)
npm run check:all

# 빠른 AST 및 정적 하네스 검사만 실행
npm run lint:harness
```

</details>

---

## 시스템 아키텍처

오프라인 우선 클라이언트(PWA / Capacitor Android), Cloudflare Workers Relay, Mac 로컬 데스크톱 허브(Node 24 + SQLite + 개인 AI CLI)의 3-Tier 구조로 동작합니다.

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

<details>
<summary><strong>모노레포 디렉터리 구조 펼치기</strong></summary>

| 경로 | 역할 |
| --- | --- |
| `src/` | React 19 + Tailwind CSS v4 + Zustand + `@assistant-ui/react` 프론트엔드 앱 (모바일/데스크톱 반응형 UI, A2UI 렌더러, 도메인 엔진) |
| `packages/sync-protocol/` | 클라이언트, Relay, 허브가 공유하는 동기화 이벤트, 채팅, 제안 카드, A2UI, 동적 폼 Zod 스키마 및 시크릿 검사기 |
| `apps/relay/` | Cloudflare Workers + Durable Object SQLite 기반 실시간 동기화 중계 서버 및 6자리 페어링 인증 |
| `apps/hub/` | Mac용 Node 24 로컬 데스크톱 허브 데몬 (SQLite 저장소, 개인 AI CLI 파이프라인, 14일 관절 안전 게이트, 아침 `06:30` 스케줄러, 컴팩션, `launchd` 설치기) |
| `scripts/harness-lint.mjs` | TypeScript Compiler API 기반 3계층 AST 회귀 방지 린터 |
| `docs/` | 하네스 설계 문서(`docs/harness.md`) 및 README 제품 스크린샷(`docs/screenshots/`) |

</details>
