import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const DEFAULT_RELEASE_DOWNLOAD_BASE_URL =
  'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/download';
const DEFAULT_RELEASE_BASE_URL =
  'https://github.com/gihwan-dev/hybrid-powerbuilding-pwa/releases/tag';
const FORBIDDEN_SUBPATH_MARKER = '/hybrid-powerbuilding-pwa/';
const NUMERIC_VERSION_REGEX = /^\d+(?:\.\d+)*$/;
const SHA256_LOWER_HEX_REGEX = /^[0-9a-f]{64}$/;

export function readPackageVersion(repoRoot = REPO_ROOT) {
  const pkgPath = path.join(repoRoot, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return String(pkg.version);
}

export function readMinNativeVersion(
  compatFilePath = path.join(REPO_ROOT, 'ota-native-compat.json'),
) {
  const raw = JSON.parse(fs.readFileSync(compatFilePath, 'utf8'));
  const value = String(raw?.minNativeVersion ?? '').trim();
  if (!NUMERIC_VERSION_REGEX.test(value)) {
    throw new Error(
      `Invalid minNativeVersion in ${compatFilePath}: "${value}"`,
    );
  }
  return value;
}

function createZipFromDirectory(sourceDir, zipFilePath) {
  if (fs.existsSync(zipFilePath)) {
    fs.unlinkSync(zipFilePath);
  }

  try {
    execFileSync(
      'zip',
      [
        '-r',
        '-q',
        zipFilePath,
        '.',
        '-x',
        'ota/*',
        '-x',
        'sw.js',
        '-x',
        'workbox-*.js',
        '-x',
        '*.DS_Store',
        '-x',
        '__MACOSX/*',
      ],
      { cwd: sourceDir, stdio: 'pipe' },
    );
    return;
  } catch (zipError) {
    if (zipError && typeof zipError === 'object' && zipError.code !== 'ENOENT') {
      throw zipError;
    }
  }

  const pyScript = [
    'import os, sys, zipfile',
    'src, dst = sys.argv[1], sys.argv[2]',
    'with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zf:',
    '  for root, dirs, files in os.walk(src):',
    '    rel_root = os.path.relpath(root, src)',
    '    if rel_root == "ota" or rel_root.startswith("ota" + os.sep):',
    '      continue',
    '    dirs[:] = [d for d in sorted(dirs) if not (rel_root == "." and d == "ota") and d != "__MACOSX"]',
    '    for name in sorted(files):',
    '      if name == ".DS_Store":',
    '        continue',
    '      if rel_root == "." and (name == "sw.js" or (name.startswith("workbox-") and name.endswith(".js"))):',
    '        continue',
    '      full = os.path.join(root, name)',
    '      arc = name if rel_root == "." else os.path.join(rel_root, name)',
    '      zf.write(full, arc.replace(os.sep, "/"))',
  ].join('\n');

  execFileSync('python3', ['-c', pyScript, sourceDir, zipFilePath], {
    stdio: 'pipe',
  });
}

export function computeFileSha256(filePath) {
  const hash = createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

export function buildOtaBundle(options = {}) {
  const distDir = path.resolve(options.distDir ?? path.join(REPO_ROOT, 'dist'));
  const outDir = path.resolve(
    options.outDir ?? path.join(REPO_ROOT, 'ota-dist'),
  );
  const version = String(
    options.version ?? process.env.VITE_APP_VERSION ?? readPackageVersion(),
  ).trim();

  if (!NUMERIC_VERSION_REGEX.test(version)) {
    throw new Error(`Invalid OTA bundle version: "${version}"`);
  }

  const minNativeVersion = String(
    options.minNativeVersion ??
      readMinNativeVersion(
        options.compatFile
          ? path.resolve(options.compatFile)
          : path.join(REPO_ROOT, 'ota-native-compat.json'),
      ),
  ).trim();

  if (!NUMERIC_VERSION_REGEX.test(minNativeVersion)) {
    throw new Error(`Invalid minNativeVersion: "${minNativeVersion}"`);
  }

  const indexHtmlPath = path.join(distDir, 'index.html');
  if (!fs.existsSync(indexHtmlPath)) {
    throw new Error(`Missing index.html in dist directory: ${indexHtmlPath}`);
  }

  const indexHtml = fs.readFileSync(indexHtmlPath, 'utf8');
  if (indexHtml.includes(FORBIDDEN_SUBPATH_MARKER)) {
    throw new Error(
      `Refusing to package subpath build (${FORBIDDEN_SUBPATH_MARKER}) as Capacitor OTA bundle. Build with VITE_BASE_PATH=./ or root base path.`,
    );
  }

  fs.mkdirSync(outDir, { recursive: true });

  const bundleFilename = `ota-bundle-${version}.zip`;
  const zipFilePath = path.join(outDir, bundleFilename);
  createZipFromDirectory(distDir, zipFilePath);

  const checksum = computeFileSha256(zipFilePath);
  if (!SHA256_LOWER_HEX_REGEX.test(checksum)) {
    throw new Error(`Invalid SHA-256 checksum generated: "${checksum}"`);
  }
  const baseUrl = String(
    options.baseUrl ?? `${DEFAULT_RELEASE_DOWNLOAD_BASE_URL}/v${version}`,
  ).replace(/\/+$/, '');
  const publishedAt = options.publishedAt ?? new Date().toISOString();
  const releaseUrl =
    options.releaseUrl ?? `${DEFAULT_RELEASE_BASE_URL}/v${version}`;

  const manifest = {
    schemaVersion: 1,
    version,
    minNativeVersion,
    bundleUrl: `${baseUrl}/${bundleFilename}`,
    checksum,
    publishedAt,
    releaseUrl,
    ...(options.notes ? { notes: String(options.notes) } : {}),
  };

  const manifestPath = path.join(outDir, 'latest.json');
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    'utf8',
  );

  return {
    zipFilePath,
    manifestPath,
    manifest,
  };
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = argv[i + 1];
    if (!token || !token.startsWith('--')) continue;
    const key = token.slice(2);
    if (next && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = 'true';
    }
  }
  return {
    distDir: args['dist-dir'],
    outDir: args['out-dir'],
    version: args.version,
    minNativeVersion: args['min-native-version'],
    compatFile: args['compat-file'],
    baseUrl: args['base-url'],
    releaseUrl: args['release-url'],
    publishedAt: args['published-at'],
    notes: args.notes,
  };
}

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const parsed = parseCliArgs(process.argv.slice(2));
  const result = buildOtaBundle(parsed);
  process.stdout.write(
    `${JSON.stringify(
      {
        zipFilePath: result.zipFilePath,
        manifestPath: result.manifestPath,
        version: result.manifest.version,
        minNativeVersion: result.manifest.minNativeVersion,
        checksum: result.manifest.checksum,
        bundleUrl: result.manifest.bundleUrl,
      },
      null,
      2,
    )}\n`,
  );
}
