# Strict 3-Layer Regression Harness

LiftLog enforces layout, scrollbar, local date, security, and UI consistency invariants through a 3-layer defense architecture so regressions are blocked structurally before merge or release.

## Layer 1: Structural Components and TypeScript Types

1. **`FullHeightPage` (`src/components/ui/FullHeightPage.tsx`)**
   - Single layout shell required for all 5 top-level tab views (`TodayView`, `DietView`, `DashboardView`, `HubView`, `WorkoutHistoryView`).
   - Enforces `w-full min-h-full lg:h-full lg:min-h-0 flex flex-col` on `<main data-layout-shell="full-height-page">`, with a fixed `shrink-0` header slot and an expanding `flex-1 min-h-0 flex flex-col` body slot.
   - Prevents dead space on desktop while keeping the `< 1024px` mobile layout and 4-tab bottom navigation unchanged.

2. **`LocalDateISO` (`src/domain/date-utils.ts`)**
   - Template-literal type ``type LocalDateISO = `${number}-${number}-${number}` `` paired with runtime calendar guard `isLocalDateIso`, `toLocalDateIso`, `getLocalTodayIso`, `assertLocalDateIso`, and `parseLocalDateIso`.
   - Blocks arbitrary strings or full UTC timestamps (`2026-12-29T00:00:00.000Z`) from mixing into local date keys at compile time while staying compatible with existing `string` callers.

3. **Strict TypeScript Compiler Settings**
   - All workspace `tsconfig` files (`tsconfig.json`, `tsconfig.node.json`, `apps/hub/tsconfig.json`, `apps/relay/tsconfig.json`, `apps/relay/tsconfig.test.json`, `packages/sync-protocol/tsconfig.json`) maintain `strict: true`, `noFallthroughCasesInSwitch: true`, and `noUncheckedIndexedAccess: true` (including inherited `extends` chains).

## Layer 2: TypeScript Compiler AST Static Analyzer (`scripts/harness-lint.mjs`)

Uses the TypeScript Compiler API (`ts.createSourceFile`, AST traversal, and `ts.readConfigFile`) to enforce 9 rules with exact `file:line:column [ruleId] reason -> fix` diagnostics and non-zero exit code on any violation:

| Rule ID | Scope | Enforced Invariant |
| --- | --- | --- |
| `ast-overlay-scrollbar` | `src/` production `.ts`/`.tsx` (excluding `OverlayScrollArea.tsx`) | Forbids raw `overflow-(x-\|y-)?(auto\|scroll)` classes; requires `OverlayScrollArea`. |
| `ast-full-height-page` | 5 top-level tab views | Requires `<FullHeightPage>` on every JSX return branch (including separated exports and `memo`/`forwardRef` wrappers) and forbids narrow root `max-w-xs`..`max-w-3xl` without `lg:max-w-none` or desktop-prefixed `lg/xl/2xl:max-w-*`. |
| `ast-no-banned-css` | `src/` production `.ts`/`.tsx` | Forbids `transition-all` and `border-l` / `border-l-*` utilities in JSX `className` AST (including variable and object indirection). |
| `ast-no-utc-date-slice` | `src/` production `.ts`/`.tsx` | Blocks `*.toISOString().slice(0, 10)`, `*.toISOString().substring(0, 10)`, and `*.toISOString().split('T')` (direct, parenthesized, or via local variables); requires `getLocalTodayIso()`. |
| `ast-no-unsafe-dom-eval` | `src/`, `apps/`, `packages/` | Blocks `dangerouslySetInnerHTML`, `eval(...)`, `Function(...)`, `new Function(...)`, and bracket/parenthesized forms (`window['eval']`, `globalThis['Function']`, `(eval)(...)`). |
| `no-forbidden-punctuation` | `src/`, `apps/`, `packages/` | Blocks literal middle dot (`U+00B7`) and em dash (`U+2014`) in production code. |
| `no-forbidden-brand-or-provider` | `src/`, `apps/`, `packages/` | Blocks third-party brand references and company-account CLI provider entries in `AI_PROVIDERS` or UI code. |
| `no-hardcoded-secrets` | `src/`, `apps/`, `packages/` | Blocks hardcoded token and private key strings (`github_pat_`, `ghp_`, `gho_`, Google API keys, `sk-` keys, `PRIVATE KEY`) while ignoring regex sanitizers and comments. |
| `protected-apk-and-tsconfig` | `.github/workflows/deploy-and-apk.yml` and workspace tsconfigs | Verifies `power-hybrid-release.apk`, OTA bundle step, `npm run lint:harness` CI gate, and strict tsconfig flags remain intact. |

## Layer 3: DOM Layout Contract Tests, Linter Unit Tests, and CI Gate

- **DOM contract suite**: `src/components/ui/__tests__/layout-harness-contract.test.tsx` renders all 5 top-level views in desktop mode and verifies `data-layout-shell="full-height-page"`, `lg:h-full`, fixed header + expanding body slots, zero raw overflow scroll classes, and intact mobile 4-tab navigation.
- **Linter proof suite**: `scripts/__tests__/harness-lint.test.ts` proves both valid pass and violation detection for all 9 AST/static rules.
- **CI Gate**: `.github/workflows/deploy-and-apk.yml` runs `npm run lint:harness` inside `test-and-typecheck` before Android APK and GitHub Pages builds.

## Running Locally

```sh
# Fast AST + static harness check
npm run lint:harness

# Full verification pipeline (harness + typecheck + tests + PWA build + Hub build)
npm run check:all
```
