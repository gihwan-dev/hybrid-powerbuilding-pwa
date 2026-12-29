// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  formatViolation,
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

      expect(lintWorkspaceConfigs(validDir)).toEqual([]);

      // Break APK filename and tsconfig strict option -> must detect both
      fs.writeFileSync(
        path.join(wfDir, 'deploy-and-apk.yml'),
        'jobs:\n  test-and-typecheck:\n    steps:\n      - run: npm test\n  build-android-apk:\n    steps:\n      - run: cp app.apk renamed.apk\n',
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

      const broken = lintWorkspaceConfigs(validDir);
      expect(getRuleIds(broken)).toContain('protected-apk-and-tsconfig');
      expect(
        broken.some((v) => v.message.includes('power-hybrid-release.apk')),
      ).toBe(true);
      expect(
        broken.some((v) => v.message.includes('npm run lint:harness')),
      ).toBe(true);
      expect(
        broken.some((v) => v.message.includes('strict mode is disabled')),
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
});
