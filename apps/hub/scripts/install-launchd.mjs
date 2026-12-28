import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const LAUNCHD_LABEL = 'dev.gihwan.liftlog-hub';
export const DEFAULT_HUB_PORT = 4318;

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const HUB_ROOT = path.resolve(SCRIPT_DIR, '..');
const REPO_ROOT = path.resolve(HUB_ROOT, '..', '..');

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function buildLaunchdPath(homeDir, nodePath) {
  const dirs = [
    path.join(homeDir, '.local', 'bin'),
    path.dirname(nodePath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ];
  const seen = new Set();
  const unique = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    unique.push(dir);
  }
  return unique.join(':');
}

export function buildLaunchdPlist(options = {}) {
  const homeDir = path.resolve(options.homeDir ?? os.homedir());
  const nodePath = path.resolve(options.nodePath ?? process.execPath);
  const entryPath = path.resolve(
    options.entryPath ?? path.join(HUB_ROOT, 'dist', 'index.mjs'),
  );
  const workingDir = path.resolve(options.workingDir ?? REPO_ROOT);
  const dataDir = path.resolve(
    options.dataDir ??
      path.join(homeDir, 'Library', 'Application Support', 'liftlog-hub'),
  );
  const logDir = path.resolve(
    options.logDir ?? path.join(homeDir, 'Library', 'Logs'),
  );
  const stdoutLogPath = path.join(logDir, 'liftlog-hub.stdout.log');
  const stderrLogPath = path.join(logDir, 'liftlog-hub.stderr.log');
  const port = Number(options.port ?? DEFAULT_HUB_PORT);
  const safePort = Number.isSafeInteger(port) && port > 0 ? port : DEFAULT_HUB_PORT;
  const envPath = buildLaunchdPath(homeDir, nodePath);

  const envEntries = [
    ['HOME', homeDir],
    ['PATH', envPath],
    ['LIFTLOG_HUB_DATA_DIR', dataDir],
    ['LIFTLOG_HUB_PORT', String(safePort)],
  ];

  if (options.relayUrl && String(options.relayUrl).trim()) {
    envEntries.push(['LIFTLOG_RELAY_URL', String(options.relayUrl).trim()]);
  }

  const envXml = envEntries
    .map(
      ([key, value]) =>
        `    <key>${escapeXml(key)}</key>\n    <string>${escapeXml(value)}</string>`,
    )
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(LAUNCHD_LABEL)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(nodePath)}</string>`,
    `    <string>${escapeXml(entryPath)}</string>`,
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${escapeXml(workingDir)}</string>`,
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(stdoutLogPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(stderrLogPath)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    envXml,
    '  </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

export function resolveDefaultPlistPath(homeDir = os.homedir()) {
  return path.join(
    path.resolve(homeDir),
    'Library',
    'LaunchAgents',
    `${LAUNCHD_LABEL}.plist`,
  );
}

export function parseCliArgs(argv) {
  const args = {
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token || !token.startsWith('--')) continue;
    if (token === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) continue;
    const key = token.slice(2);
    if (key === 'node-path') args.nodePath = next;
    else if (key === 'entry-path') args.entryPath = next;
    else if (key === 'working-dir') args.workingDir = next;
    else if (key === 'data-dir') args.dataDir = next;
    else if (key === 'log-dir') args.logDir = next;
    else if (key === 'port') args.port = Number(next);
    else if (key === 'relay-url') args.relayUrl = next;
    else if (key === 'plist-path') args.plistPath = next;
    else if (key === 'home-dir') args.homeDir = next;
    i += 1;
  }
  return args;
}

export function installLaunchdPlist(options = {}) {
  const xml = buildLaunchdPlist(options);
  const plistPath = path.resolve(
    options.plistPath ?? resolveDefaultPlistPath(options.homeDir),
  );

  if (options.dryRun) {
    return {
      dryRun: true,
      plistPath,
      xml,
    };
  }

  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.writeFileSync(plistPath, xml, { encoding: 'utf8', mode: 0o644 });

  return {
    dryRun: false,
    plistPath,
    xml,
  };
}

const isMainModule =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainModule) {
  const parsed = parseCliArgs(process.argv.slice(2));
  const result = installLaunchdPlist(parsed);
  if (result.dryRun) {
    process.stdout.write(result.xml);
  } else {
    process.stdout.write(
      `Installed launchd plist at ${result.plistPath}\n` +
        `Load with: launchctl bootstrap gui/$(id -u) "${result.plistPath}"\n`,
    );
  }
}
