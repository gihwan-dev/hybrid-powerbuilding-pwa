// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  formatViolation,
  isExecutedAsCli,
  lintSourceText,
  lintWorkspaceConfigs,
} from '../harness-lint.mjs';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..',
);

function getRuleIds(
  violations: Array<{ ruleId: string }>,
): string[] {
  return violations.map((v) => v.ruleId);
}

describe('scripts/harness-lint.mjs (9 AST & static defense rules)', () => {
  it('Rule 1 [ast-overlay-scrollbar]: blocks raw overflow auto/scroll outside OverlayScrollArea and allows OverlayScrollArea', () => {
    const valid = lintSourceText(
      'src/features/demo/CleanPanel.tsx',
      `
      import { OverlayScrollArea } from '../../components/ui';
      export function CleanPanel() {
        return (
          <div className="overflow-hidden flex flex-col">
            <OverlayScrollArea orientation="vertical" className="flex-1 min-h-0">
              <div>Content</div>
            </OverlayScrollArea>
          </div>
        );
      }
      `,
    );
    expect(valid).toEqual([]);

    const validOverlayFile = lintSourceText(
      'src/components/ui/OverlayScrollArea.tsx',
      `export function OverlayScrollArea() { return <div className="overflow-y-auto" />; }`,
    );
    expect(validOverlayFile).toEqual([]);

    const badStatic = lintSourceText(
      'src/features/demo/BadScroll.tsx',
      `export function BadScroll() { return <div className="flex overflow-y-auto p-4" />; }`,
    );
    expect(getRuleIds(badStatic)).toContain('ast-overlay-scrollbar');
    expect(formatViolation(badStatic[0]!)).toMatch(
      /^src\/features\/demo\/BadScroll\.tsx:\d+:\d+ \[ast-overlay-scrollbar\]/,
    );

    const badTemplateAndHelper = lintSourceText(
      'src/features/demo/BadScroll2.tsx',
      `
      export function BadScroll2({ active }: { active: boolean }) {
        return (
          <section className={cn('p-2', active ? 'overflow-x-scroll' : '')}>
            <div className={\`flex \${active ? 'lg:overflow-auto' : ''}\`} />
          </section>
        );
      }
      `,
    );
    const rule1Hits = badTemplateAndHelper.filter(
      (v) => v.ruleId === 'ast-overlay-scrollbar',
    );
    expect(rule1Hits.length).toBeGreaterThanOrEqual(2);
  });

  it('Rule 2 [ast-full-height-page]: enforces <FullHeightPage> and forbids desktop-trapping max-w-* on top-level views', () => {
    const validView = lintSourceText(
      'src/features/today/TodayView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function TodayView() {
        return (
          <FullHeightPage header={<h1>Today</h1>}>
            <div>Body</div>
          </FullHeightPage>
        );
      }
      `,
    );
    expect(validView).toEqual([]);

    const validWithDesktopOverride = lintSourceText(
      'src/features/diet/DietView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function DietView() {
        return (
          <FullHeightPage className="max-w-md lg:max-w-none" header={<h1>Diet</h1>}>
            <div>Body</div>
          </FullHeightPage>
        );
      }
      `,
    );
    expect(validWithDesktopOverride).toEqual([]);

    const missingShell = lintSourceText(
      'src/features/dashboard/DashboardView.tsx',
      `
      export function DashboardView() {
        return <main className="mx-auto max-w-2xl p-4">Dashboard</main>;
      }
      `,
    );
    const missingHits = missingShell.filter(
      (v) => v.ruleId === 'ast-full-height-page',
    );
    expect(missingHits.length).toBeGreaterThanOrEqual(2);

    const trappedWidthOnShell = lintSourceText(
      'src/features/workout/WorkoutHistoryView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function WorkoutHistoryView() {
        return (
          <FullHeightPage className="max-w-3xl" header={<h1>History</h1>}>
            <div>Body</div>
          </FullHeightPage>
        );
      }
      `,
    );
    expect(getRuleIds(trappedWidthOnShell)).toContain('ast-full-height-page');

    const earlyReturnMissingShell = lintSourceText(
      'src/features/hub/HubView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function HubView({ ready }: { ready: boolean }) {
        if (!ready) {
          return <main className="p-4">Offline</main>;
        }
        return (
          <FullHeightPage header={<h1>Hub</h1>}>
            <div>Online</div>
          </FullHeightPage>
        );
      }
      `,
    );
    expect(getRuleIds(earlyReturnMissingShell)).toContain('ast-full-height-page');
  });

  it('Rule 3 [ast-no-banned-css]: forbids transition-all and border-l-* in JSX className AST', () => {
    const valid = lintSourceText(
      'src/components/ui/GoodCard.tsx',
      `export function GoodCard() { return <div className="transition-colors border border-[#E5E8EB]" />; }`,
    );
    expect(valid).toEqual([]);

    const bad = lintSourceText(
      'src/components/ui/BadCard.tsx',
      `
      export function BadCard() {
        return (
          <div className="transition-all duration-200">
            <p className="border-l-4 border-[#0064FF] pl-3">Accent</p>
          </div>
        );
      }
      `,
    );
    const hits = bad.filter((v) => v.ruleId === 'ast-no-banned-css');
    expect(hits).toHaveLength(2);
  });

  it('Rule 4 [ast-no-utc-date-slice]: detects direct and indirect toISOString().slice/substring(0, 10)', () => {
    const valid = lintSourceText(
      'src/features/today/GoodDate.ts',
      `
      import { getLocalTodayIso } from '../../domain/date-utils';
      export function getTimestamps() {
        return { dateISO: getLocalTodayIso(), createdAt: new Date().toISOString() };
      }
      `,
    );
    expect(valid).toEqual([]);

    const badDirect = lintSourceText(
      'src/features/today/BadDate.ts',
      `
      export const a = new Date().toISOString().slice(0, 10);
      export const b = new Date().toISOString().substring(0, 10);
      `,
    );
    expect(
      badDirect.filter((v) => v.ruleId === 'ast-no-utc-date-slice'),
    ).toHaveLength(2);

    const badIndirect = lintSourceText(
      'src/features/today/BadDateIndirect.ts',
      `
      export function bad(now: Date) {
        const iso = now.toISOString();
        return iso.slice(0, 10);
      }
      `,
    );
    expect(getRuleIds(badIndirect)).toContain('ast-no-utc-date-slice');
  });

  it('Rule 5 [ast-no-unsafe-dom-eval]: blocks dangerouslySetInnerHTML, eval(), and new Function()', () => {
    const valid = lintSourceText(
      'src/features/demo/SafeView.tsx',
      `export function SafeView({ text }: { text: string }) { return <div>{text}</div>; }`,
    );
    expect(valid).toEqual([]);

    const bad = lintSourceText(
      'apps/hub/src/unsafe.tsx',
      `
      export function Unsafe({ html }: { html: string }) {
        const a = eval('1 + 1');
        const b = new Function('return 2')();
        const c = Function('return 3')();
        return <div dangerouslySetInnerHTML={{ __html: html }}>{a + b + c}</div>;
      }
      `,
    );
    const hits = bad.filter((v) => v.ruleId === 'ast-no-unsafe-dom-eval');
    expect(hits).toHaveLength(4);
  });

  it('Rule 6 [no-forbidden-punctuation]: blocks literal U+00B7 and U+2014 while allowing escaped regex sanitizers', () => {
    const valid = lintSourceText(
      'src/features/today/CleanCopy.ts',
      `export const clean = (s: string) => s.replace(/[\\u00B7\\u2014]/g, ' ');`,
    );
    expect(valid).toEqual([]);

    const midDot = String.fromCharCode(0x00b7);
    const emDash = String.fromCharCode(0x2014);
    const bad = lintSourceText(
      'src/features/today/BadCopy.ts',
      `export const label = 'A ${midDot} B ${emDash} C';`,
    );
    const hits = bad.filter((v) => v.ruleId === 'no-forbidden-punctuation');
    expect(hits).toHaveLength(2);
  });

  it('Rule 7 [no-forbidden-brand-or-provider]: blocks forbidden brand names and company-account provider in AI_PROVIDERS/UI', () => {
    const valid = lintSourceText(
      'apps/hub/src/providers.ts',
      `
      // Company-account CLIs (such as ${'cl'}${'aude'}) are intentionally excluded.
      export const AI_PROVIDERS = ['agy', 'gemini', 'codex', 'custom'] as const;
      `,
    );
    expect(valid).toEqual([]);

    const brandKo = '\uD1A0\uC2A4';
    const brandEn = `${'To'}${'ss'}`;
    const forbiddenProvider = `${'cl'}${'aude'}`;

    const badBrand = lintSourceText(
      'src/features/demo/BadBrand.tsx',
      `export const title = '${brandKo} / ${brandEn} style';`,
    );
    expect(
      badBrand.filter((v) => v.ruleId === 'no-forbidden-brand-or-provider')
        .length,
    ).toBeGreaterThanOrEqual(2);

    const badProviderArray = lintSourceText(
      'apps/hub/src/bad-providers.ts',
      `export const AI_PROVIDERS = ['agy', '${forbiddenProvider}'] as const;`,
    );
    expect(getRuleIds(badProviderArray)).toContain(
      'no-forbidden-brand-or-provider',
    );

    const badUiProvider = lintSourceText(
      'src/features/hub/BadProviderUi.tsx',
      `export function BadProviderUi() { return <button>${forbiddenProvider} CLI</button>; }`,
    );
    expect(getRuleIds(badUiProvider)).toContain(
      'no-forbidden-brand-or-provider',
    );
  });

  it('Rule 8 [no-hardcoded-secrets]: blocks hardcoded tokens and private keys while ignoring placeholder text and regex literals', () => {
    const valid = lintSourceText(
      'packages/sync-protocol/src/valid-sanitizer.ts',
      `
      export const PATTERN = /${'github'}_${'pat'}_/i;
      export const PEM_RE = /-----BEGIN [A-Z ]*${'PRIVATE'} ${'KEY'}-----/;
      export const PLACEHOLDER = '${'github'}_${'pat'}_로 시작하는 토큰을 입력해요';
      `,
    );
    expect(valid).toEqual([]);

    const fakePat = `${'github'}_${'pat'}_11ABCDEF0123456789`;
    const fakeGhp = `${'gh'}${'p'}_1234567890abcdef`;
    const fakeGho = `${'gh'}${'o'}_1234567890abcdef`;
    const fakeGoogle = `${'AI'}${'za'}${'A'.repeat(24)}`;
    const fakeSk = `${'sk'}-${'a'.repeat(24)}`;
    const fakePem = `-----BEGIN RSA ${'PRIVATE'} ${'KEY'}-----`;

    const bad = lintSourceText(
      'src/services/leaked.ts',
      `
      export const secrets = [
        '${fakePat}',
        '${fakeGhp}',
        '${fakeGho}',
        '${fakeGoogle}',
        '${fakeSk}',
        '${fakePem}',
      ];
      `,
    );
    const hits = bad.filter((v) => v.ruleId === 'no-hardcoded-secrets');
    expect(hits).toHaveLength(6);
  });

  it('Rule 9 [protected-apk-and-tsconfig]: validates APK workflow filename, harness CI gate, and strict tsconfig options', () => {
    // Verify a valid temp workspace passes
    const validDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-valid-'));
    try {
      const wfDir = path.join(validDir, '.github/workflows');
      fs.mkdirSync(wfDir, { recursive: true });
      fs.writeFileSync(
        path.join(wfDir, 'deploy-and-apk.yml'),
        [
          'jobs:',
          '  test-and-typecheck:',
          '    steps:',
          '      - run: npm run lint:harness',
          '  build-android-apk:',
          '    steps:',
          '      - run: node scripts/build-ota-bundle.mjs',
          '      - run: cp app-release.apk power-hybrid-release.apk',
        ].join('\n'),
      );

      const strictConfig = JSON.stringify({
        compilerOptions: {
          strict: true,
          noFallthroughCasesInSwitch: true,
          noUncheckedIndexedAccess: true,
        },
      });
      for (const rel of [
        'tsconfig.json',
        'tsconfig.node.json',
        'apps/hub/tsconfig.json',
        'apps/relay/tsconfig.json',
        'packages/sync-protocol/tsconfig.json',
      ]) {
        const abs = path.join(validDir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, strictConfig);
      }
      fs.writeFileSync(
        path.join(validDir, 'apps/relay/tsconfig.test.json'),
        JSON.stringify({
          extends: './tsconfig.json',
          compilerOptions: { types: ['vitest/globals'] },
        }),
      );

      expect(lintWorkspaceConfigs(validDir)).toEqual([]);

      // Break APK filename (even if kept in a YAML comment) and tsconfig strict option -> must detect all
      fs.writeFileSync(
        path.join(wfDir, 'deploy-and-apk.yml'),
        [
          'jobs:',
          '  test-and-typecheck:',
          '    steps:',
          '      # - run: npm run lint:harness',
          '      - run: npm test # npm run lint:harness',
          '  build-android-apk:',
          '    steps:',
          '      # - run: node scripts/build-ota-bundle.mjs',
          '      # power-hybrid-release.apk',
          '      - run: cp app.apk renamed.apk',
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(validDir, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            strict: false,
            noFallthroughCasesInSwitch: false,
            noUncheckedIndexedAccess: true,
          },
        }),
      );
      fs.writeFileSync(
        path.join(validDir, 'apps/relay/tsconfig.test.json'),
        JSON.stringify({
          extends: './tsconfig.json',
          compilerOptions: { strict: false },
        }),
      );

      const broken = lintWorkspaceConfigs(validDir);
      expect(getRuleIds(broken)).toContain('protected-apk-and-tsconfig');
      expect(
        broken.some((v) => v.message.includes('power-hybrid-release.apk')),
      ).toBe(true);
      expect(
        broken.some((v) => v.message.includes('scripts/build-ota-bundle.mjs')),
      ).toBe(true);
      expect(
        broken.some((v) => v.message.includes('npm run lint:harness')),
      ).toBe(true);
      expect(
        broken.some((v) => v.message.includes('strict mode is disabled')),
      ).toBe(true);
      expect(
        broken.some((v) => v.file === 'apps/relay/tsconfig.test.json'),
      ).toBe(true);
      expect(
        broken.some((v) => v.message.includes('noFallthroughCasesInSwitch')),
      ).toBe(true);
    } finally {
      fs.rmSync(validDir, { recursive: true, force: true });
    }

    // Actual workspace root must also pass once CI workflow is wired
    const repoResult = lintWorkspaceConfigs(REPO_ROOT);
    expect(repoResult).toEqual([]);
  });

  it('Adversarial review regressions (H1-H2, M1-M4, L1-L4)', () => {
    // [H1] window['eval'], globalThis['Function'], (eval)(...), new (Function)(...)
    const h1 = lintSourceText(
      'src/features/demo/H1Bypass.ts',
      `
      export function bypass() {
        const a = window['eval']('1+1');
        const b = globalThis[\`Function\`]('return 2')();
        const c = (eval)('3');
        const d = new (globalThis['Function'])('return 4')();
        const e = (0, window['eval'])('5');
        return [a, b, c, d, e];
      }
      `,
    );
    expect(
      h1.filter((v) => v.ruleId === 'ast-no-unsafe-dom-eval'),
    ).toHaveLength(5);

    // [H2] Variable/object indirection for banned CSS & width traps + lg:max-w-2xl / max-w-xs / max-w-sm + cycle safety
    const h2Css = lintSourceText(
      'src/components/ui/H2CssBypass.tsx',
      `
      const BAD_TRANSITION = 'transition-all duration-150';
      const STYLES = {
        panel: 'rounded-xl border-l-2',
        bareBorder: 'border-l px-2',
      };
      const cyclicA = cyclicB;
      const cyclicB = cyclicA;
      export function H2CssBypass() {
        return (
          <div className={BAD_TRANSITION}>
            <section className={STYLES.panel} />
            <aside className={STYLES['bareBorder']} />
            <span className={cyclicA} />
          </div>
        );
      }
      `,
    );
    expect(
      h2Css.filter((v) => v.ruleId === 'ast-no-banned-css'),
    ).toHaveLength(3);

    const h2WidthTrap = lintSourceText(
      'src/features/today/TodayView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      const ROOT_SM = 'max-w-sm';
      const STYLES = { desktopTrap: 'max-w-md lg:max-w-none lg:max-w-2xl' };
      export function TodayView({ alt }: { alt: boolean }) {
        if (alt) {
          return <FullHeightPage className={ROOT_SM} header={<h1>A</h1>}>A</FullHeightPage>;
        }
        return <FullHeightPage className={STYLES.desktopTrap} header={<h1>B</h1>}>B</FullHeightPage>;
      }
      `,
    );
    expect(
      h2WidthTrap.filter((v) => v.ruleId === 'ast-full-height-page'),
    ).toHaveLength(2);

    const h2XsTrap = lintSourceText(
      'src/features/diet/DietView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function DietView() {
        return <FullHeightPage className="max-w-xs" header={<h1>Diet</h1>}>Body</FullHeightPage>;
      }
      `,
    );
    expect(getRuleIds(h2XsTrap)).toContain('ast-full-height-page');

    // [M1] Symlink CLI execution detection
    const symlinkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-link-'));
    try {
      const realScript = path.join(REPO_ROOT, 'scripts/harness-lint.mjs');
      const linkedScript = path.join(symlinkDir, 'harness-lint-link.mjs');
      fs.symlinkSync(realScript, linkedScript);
      expect(isExecutedAsCli(linkedScript)).toBe(true);
      expect(isExecutedAsCli(path.join(symlinkDir, 'other.mjs'))).toBe(false);
    } finally {
      fs.rmSync(symlinkDir, { recursive: true, force: true });
    }

    // [M2] Allow Korean '토스트' (toast) while blocking brand and claude_cli / claudeCode
    const m2ToastAllowed = lintSourceText(
      'src/features/diet/ToastMeal.tsx',
      `export const MEAL = '통밀 토스트와 스크램블 에그';`,
    );
    expect(m2ToastAllowed).toEqual([]);

    const forbiddenProvider = `${'cl'}${'aude'}`;
    const m2ProviderVariants = lintSourceText(
      'src/features/hub/SneakyProvider.tsx',
      `
      const ${forbiddenProvider}Code = 'enabled';
      export const providers = ['${forbiddenProvider}_cli', '${forbiddenProvider}Code'];
      export const map = { ${forbiddenProvider}_cli: true };
      `,
    );
    expect(
      m2ProviderVariants.filter(
        (v) => v.ruleId === 'no-forbidden-brand-or-provider',
      ).length,
    ).toBeGreaterThanOrEqual(4);

    // [M3] .toISOString().split('T')[0], parenthesized init, and reassigned var
    const m3Utc = lintSourceText(
      'src/features/today/M3UtcBypass.ts',
      `
      export function sneakyDates(now: Date) {
        const a = now.toISOString().split('T')[0];
        const b = (now.toISOString());
        const bDate = b.slice(0, 10);
        let c = '';
        c = (now.toISOString());
        const cDate = c.split('T')[0];
        return [a, bDate, cDate];
      }
      `,
    );
    expect(
      m3Utc.filter((v) => v.ruleId === 'ast-no-utc-date-slice'),
    ).toHaveLength(3);

    // [M4] Separate `export { View }` and `memo(forwardRef(...))` wrapped components
    const m4SeparateExport = lintSourceText(
      'src/features/hub/HubView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      function HubView({ offline }: { offline: boolean }) {
        if (offline) {
          return <main className="p-4">Offline</main>;
        }
        return <FullHeightPage header={<h1>Hub</h1>}>Online</FullHeightPage>;
      }
      export { HubView };
      `,
    );
    expect(getRuleIds(m4SeparateExport)).toContain('ast-full-height-page');

    const m4MemoForwardRef = lintSourceText(
      'src/features/dashboard/DashboardView.tsx',
      `
      import { forwardRef, memo } from 'react';
      import { FullHeightPage } from '../../components/ui';
      const DashboardView = memo(forwardRef<HTMLDivElement, { empty: boolean }>(({ empty }) => {
        if (empty) {
          return <section className="max-w-md">Empty</section>;
        }
        return <FullHeightPage header={<h1>Dashboard</h1>}>Body</FullHeightPage>;
      }));
      export { DashboardView };
      `,
    );
    expect(
      m4MemoForwardRef.filter((v) => v.ruleId === 'ast-full-height-page')
        .length,
    ).toBeGreaterThanOrEqual(2);

    // [L1] FullHeightPage.tsx has no duplicate min-h-0 alongside min-h-full
    const fullHeightSrc = fs.readFileSync(
      path.join(REPO_ROOT, 'src/components/ui/FullHeightPage.tsx'),
      'utf8',
    );
    expect(fullHeightSrc).not.toContain('min-h-full min-h-0');
    expect(fullHeightSrc).toContain('min-h-full');
    expect(fullHeightSrc).toContain('lg:h-full lg:min-h-0');

    // [L2] Arbitrary variant overflow and bare border-l
    const l2Arbitrary = lintSourceText(
      'src/features/demo/L2Arbitrary.tsx',
      `
      export function L2Arbitrary() {
        return (
          <div className="[&>div]:overflow-y-auto">
            <span className="lg:border-l border-[#E5E8EB]" />
          </div>
        );
      }
      `,
    );
    expect(getRuleIds(l2Arbitrary)).toContain('ast-overlay-scrollbar');
    expect(getRuleIds(l2Arbitrary)).toContain('ast-no-banned-css');

    // [L3] sk-proj- / sk-ant- secret detection
    const l3Secrets = lintSourceText(
      'src/services/l3-keys.ts',
      `
      export const k1 = '${'sk'}-proj-${'AbCdEf123456_7890-xyz'}';
      export const k2 = '${'sk'}-ant-api03-${'AbCdEf123456_7890-xyz'}';
      `,
    );
    expect(
      l3Secrets.filter((v) => v.ruleId === 'no-hardcoded-secrets'),
    ).toHaveLength(2);
  });

  it('Adversarial review round-2 regressions (M1, M2, L1, L2)', () => {
    // [R2-M1] Ternary return branches inspected independently + sm:/md: width traps + branch-scoped lg:max-w-none
    const r2M1TernaryReturn = lintSourceText(
      'src/features/today/TodayView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function TodayView({ ready }: { ready: boolean }) {
        return ready ? (
          <FullHeightPage header={<h1>Today</h1>}>Ready</FullHeightPage>
        ) : (
          <main className="p-4">Loading</main>
        );
      }
      `,
    );
    expect(getRuleIds(r2M1TernaryReturn)).toContain('ast-full-height-page');

    const r2M1SmMdTrap = lintSourceText(
      'src/features/diet/DietView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function DietView({ compact }: { compact: boolean }) {
        return (
          <FullHeightPage
            className={compact ? 'md:max-w-2xl' : 'lg:max-w-none'}
            header={<h1>Diet</h1>}
          >
            Body
          </FullHeightPage>
        );
      }
      `,
    );
    expect(getRuleIds(r2M1SmMdTrap)).toContain('ast-full-height-page');

    const r2M1SmTrap = lintSourceText(
      'src/features/workout/WorkoutHistoryView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function WorkoutHistoryView() {
        return (
          <FullHeightPage className="sm:max-w-xl" header={<h1>History</h1>}>
            Body
          </FullHeightPage>
        );
      }
      `,
    );
    expect(getRuleIds(r2M1SmTrap)).toContain('ast-full-height-page');

    // Valid conditional className where BOTH branches include lg:max-w-none still passes
    const r2M1ValidConditional = lintSourceText(
      'src/features/today/TodayView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function TodayView({ alt }: { alt: boolean }) {
        return (
          <FullHeightPage
            className={\`max-w-md \${alt ? 'gap-4' : 'gap-5'} lg:max-w-none\`}
            header={<h1>Today</h1>}
          >
            Body
          </FullHeightPage>
        );
      }
      `,
    );
    expect(r2M1ValidConditional).toEqual([]);

    // [R2-M2] Tailwind v4 ! important modifiers (prefix and suffix) across Rules 1/2/3
    const r2M2Important = lintSourceText(
      'src/features/demo/ImportantMods.tsx',
      `
      export function ImportantMods() {
        return (
          <div className="!overflow-y-auto overflow-x-auto!">
            <section className="transition-all! !transition-all" />
            <aside className="border-l! !border-l-4" />
          </div>
        );
      }
      `,
    );
    expect(getRuleIds(r2M2Important)).toContain('ast-overlay-scrollbar');
    expect(
      r2M2Important.filter((v) => v.ruleId === 'ast-no-banned-css').length,
    ).toBeGreaterThanOrEqual(2);

    const r2M2MaxWImportant = lintSourceText(
      'src/features/hub/HubView.tsx',
      `
      import { FullHeightPage } from '../../components/ui';
      export function HubView() {
        return (
          <FullHeightPage className="max-w-2xl! lg:max-w-xl!" header={<h1>Hub</h1>}>
            Body
          </FullHeightPage>
        );
      }
      `,
    );
    expect(getRuleIds(r2M2MaxWImportant)).toContain('ast-full-height-page');

    // [R2-L1] Exact OverlayScrollArea.tsx exemption path + inline style overflow blocking
    const r2L1SpoofedPath = lintSourceText(
      'src/features/fake/OverlayScrollArea.tsx',
      `export function Fake() { return <div className="overflow-y-auto" />; }`,
    );
    expect(getRuleIds(r2L1SpoofedPath)).toContain('ast-overlay-scrollbar');

    const r2L1InlineStyle = lintSourceText(
      'src/features/demo/InlineScroll.tsx',
      `
      const SCROLL_STYLE = { overflowX: 'scroll' };
      export function InlineScroll() {
        return (
          <div style={{ overflowY: 'auto' }}>
            <section style={{ overflow: 'hidden scroll' }} />
            <aside style={SCROLL_STYLE} />
            <span style={{ overflow: 'hidden' }} />
          </div>
        );
      }
      `,
    );
    expect(
      r2L1InlineStyle.filter((v) => v.ruleId === 'ast-overlay-scrollbar'),
    ).toHaveLength(3);

    // [R2-L2] substr(0, 10), eval.call/apply, Function.call/apply, *.innerHTML = ...
    const r2L2UtcSubstr = lintSourceText(
      'src/features/today/SubstrDate.ts',
      `export const d = new Date().toISOString().substr(0, 10);`,
    );
    expect(getRuleIds(r2L2UtcSubstr)).toContain('ast-no-utc-date-slice');

    const r2L2Unsafe = lintSourceText(
      'src/features/demo/UnsafeCalls.ts',
      `
      export function unsafe(el: HTMLElement, code: string) {
        eval.call(null, code);
        window.eval.apply(window, [code]);
        Function.call(null, code);
        globalThis['Function'].apply(null, [code]);
        el.innerHTML = '<b>x</b>';
        el['innerHTML'] += '<i>y</i>';
      }
      `,
    );
    expect(
      r2L2Unsafe.filter((v) => v.ruleId === 'ast-no-unsafe-dom-eval'),
    ).toHaveLength(6);
  });
});
