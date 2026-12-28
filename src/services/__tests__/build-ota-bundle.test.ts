// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { OtaManifestSchema } from '../ota-updater';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../..',
);
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/build-ota-bundle.mjs');

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'liftlog-ota-test-'));
  tempDirs.push(dir);
  return dir;
}

function listZipEntries(zipPath: string): string[] {
  try {
    const out = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' });
    return out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } catch {
    const out = execFileSync(
      'python3',
      [
        '-c',
        'import sys, zipfile; print("\\n".join(zipfile.ZipFile(sys.argv[1]).namelist()))',
        zipPath,
      ],
      { encoding: 'utf8' },
    );
    return out
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('scripts/build-ota-bundle.mjs', () => {
  it('packages root index.html into ota-bundle-<version>.zip and generates latest.json with GitHub Releases URL and matching SHA-256', () => {
    const workDir = createTempDir();
    const distDir = path.join(workDir, 'dist');
    const outDir = path.join(workDir, 'ota-out');
    fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><script type="module" src="./assets/index.js"></script></head><body><div id="root"></div></body></html>',
      'utf8',
    );
    fs.writeFileSync(
      path.join(distDir, 'assets/index.js'),
      'console.log("liftlog ota test");',
      'utf8',
    );
    fs.writeFileSync(
      path.join(distDir, 'sw.js'),
      'self.addEventListener("fetch", () => {});',
      'utf8',
    );
    fs.writeFileSync(
      path.join(distDir, 'workbox-2ff6bd68.js'),
      '/* workbox runtime */',
      'utf8',
    );

    const stdout = execFileSync(
      'node',
      [
        SCRIPT_PATH,
        '--dist-dir',
        distDir,
        '--out-dir',
        outDir,
        '--version',
        '1.1.0.17',
        '--published-at',
        '2026-12-28T06:00:00Z',
        '--notes',
        'OTA bundle test',
      ],
      { encoding: 'utf8' },
    );

    const summary = JSON.parse(stdout) as {
      zipFilePath: string;
      manifestPath: string;
      checksum: string;
    };
    const expectedZipPath = path.join(outDir, 'ota-bundle-1.1.0.17.zip');
    const expectedManifestPath = path.join(outDir, 'latest.json');

    expect(summary.zipFilePath).toBe(expectedZipPath);
    expect(summary.manifestPath).toBe(expectedManifestPath);
    expect(fs.existsSync(expectedZipPath)).toBe(true);
    expect(fs.existsSync(expectedManifestPath)).toBe(true);

    const entries = listZipEntries(expectedZipPath);
    expect(entries).toContain('index.html');
    expect(entries).toContain('assets/index.js');
    expect(entries).not.toContain('sw.js');
    expect(entries.some((entry) => entry.startsWith('workbox-'))).toBe(false);

    const actualSha256 = createHash('sha256')
      .update(fs.readFileSync(expectedZipPath))
      .digest('hex');

    const manifestJson = JSON.parse(
      fs.readFileSync(expectedManifestPath, 'utf8'),
    );
    const parsed = OtaManifestSchema.safeParse(manifestJson);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.version).toBe('1.1.0.17');
      expect(parsed.data.minNativeVersion).toBe('1.1.0.17');
      expect(parsed.data.checksum).toBe(actualSha256);
      expect(parsed.data.checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.data.bundleUrl).toBe(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/download/v1.1.0.17/ota-bundle-1.1.0.17.zip',
      );
      expect(parsed.data.releaseUrl).toBe(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag/v1.1.0.17',
      );
    }
  });

  it('supports explicit --base-url override while keeping ota-bundle-<version>.zip filename', () => {
    const workDir = createTempDir();
    const distDir = path.join(workDir, 'dist');
    const outDir = path.join(workDir, 'ota-out');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><body></body></html>',
      'utf8',
    );

    execFileSync(
      'node',
      [
        SCRIPT_PATH,
        '--dist-dir',
        distDir,
        '--out-dir',
        outDir,
        '--version',
        '1.1.0.18',
        '--base-url',
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/download/v1.1.0.18/',
      ],
      { encoding: 'utf8' },
    );

    const manifestJson = JSON.parse(
      fs.readFileSync(path.join(outDir, 'latest.json'), 'utf8'),
    );
    const parsed = OtaManifestSchema.safeParse(manifestJson);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.bundleUrl).toBe(
        'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/download/v1.1.0.18/ota-bundle-1.1.0.18.zip',
      );
    }
  });

  it('refuses to package a GitHub Pages subpath build as an OTA bundle', () => {
    const workDir = createTempDir();
    const distDir = path.join(workDir, 'dist');
    const outDir = path.join(workDir, 'ota-out');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(
      path.join(distDir, 'index.html'),
      '<!doctype html><html><head><script type="module" src="/hybrid-powerbuilding-pwa/assets/index.js"></script></head><body></body></html>',
      'utf8',
    );

    expect(() =>
      execFileSync(
        'node',
        [
          SCRIPT_PATH,
          '--dist-dir',
          distDir,
          '--out-dir',
          outDir,
          '--version',
          '1.1.0.17',
        ],
        { stdio: 'pipe' },
      ),
    ).toThrow();
  });
});
