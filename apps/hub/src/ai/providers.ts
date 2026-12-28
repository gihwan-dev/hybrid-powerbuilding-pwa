import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_PROVIDERS,
  DEFAULT_AI_PROVIDER,
  type AiProvider,
  type HubAiConfig,
} from '../db';

export interface ProviderAvailability {
  id: AiProvider;
  label: string;
  installed: boolean;
  executablePath: string | null;
  isDefault: boolean;
}

export interface CliInvocation {
  provider: AiProvider;
  command: string;
  args: string[];
}

export interface RunCliOptions {
  timeoutMs?: number;
  killGraceMs?: number;
  maxOutputBytes?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  nodeExecPath?: string;
}

export interface RunCliResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  durationMs: number;
}

export const DEFAULT_AI_TIMEOUT_MS = 180_000;
export const DEFAULT_KILL_GRACE_MS = 5_000;
export const DEFAULT_MAX_OUTPUT_BYTES = 4 * 1024 * 1024; // 4 MiB

const PROVIDER_LABELS: Record<AiProvider, string> = {
  agy: 'Antigravity CLI (개인)',
  gemini: 'Gemini CLI (개인)',
  codex: 'Codex CLI (개인)',
  custom: '사용자 지정 CLI',
};

/**
 * Augments PATH for macOS launchd environments where user login shell PATH is absent.
 */
export function buildAugmentedPathDirs(options?: {
  currentPath?: string;
  homeDir?: string;
  nodeExecPath?: string;
}): string[] {
  const homeDir = options?.homeDir ?? os.homedir();
  const nodeExecPath = options?.nodeExecPath ?? process.execPath;
  const currentPath = options?.currentPath ?? process.env.PATH ?? '';

  const candidates = [
    path.join(homeDir, '.local', 'bin'),
    path.dirname(nodeExecPath),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
    ...currentPath.split(path.delimiter),
  ];

  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const rawDir of candidates) {
    const dir = rawDir.trim();
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    dirs.push(dir);
  }
  return dirs;
}

export function buildAugmentedPath(options?: {
  currentPath?: string;
  homeDir?: string;
  nodeExecPath?: string;
}): string {
  return buildAugmentedPathDirs(options).join(path.delimiter);
}

function isExecutableFile(candidatePath: string): boolean {
  try {
    const stat = fs.statSync(candidatePath);
    if (!stat.isFile()) return false;
    fs.accessSync(candidatePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutablePath(
  binaryName: string,
  searchDirs: readonly string[],
): string | null {
  const trimmed = binaryName.trim();
  if (!trimmed) return null;

  if (trimmed.includes(path.sep)) {
    const resolved = path.resolve(trimmed);
    return isExecutableFile(resolved) ? resolved : null;
  }

  for (const dir of searchDirs) {
    const candidate = path.join(dir, trimmed);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function detectAvailableProviders(options?: {
  currentPath?: string;
  homeDir?: string;
  nodeExecPath?: string;
  customCommand?: string[] | null;
}): ProviderAvailability[] {
  const searchDirs = buildAugmentedPathDirs({
    currentPath: options?.currentPath,
    homeDir: options?.homeDir,
    nodeExecPath: options?.nodeExecPath,
  });

  return AI_PROVIDERS.map((id): ProviderAvailability => {
    if (id === 'custom') {
      const cmd = options?.customCommand?.[0] ?? null;
      const resolved = cmd ? resolveExecutablePath(cmd, searchDirs) : null;
      return {
        id,
        label: PROVIDER_LABELS[id],
        installed: Boolean(resolved),
        executablePath: resolved,
        isDefault: false,
      };
    }

    const resolved = resolveExecutablePath(id, searchDirs);
    return {
      id,
      label: PROVIDER_LABELS[id],
      installed: Boolean(resolved),
      executablePath: resolved,
      isDefault: id === DEFAULT_AI_PROVIDER,
    };
  });
}

export function buildProviderInvocation(
  config: HubAiConfig,
  options?: {
    currentPath?: string;
    homeDir?: string;
    nodeExecPath?: string;
  },
): CliInvocation {
  const searchDirs = buildAugmentedPathDirs(options);
  const model = config.model?.trim() || null;

  if (config.provider === 'custom') {
    if (!config.customCommand || config.customCommand.length === 0) {
      throw new Error('Custom AI provider requires a non-empty customCommand argv array');
    }
    const [rawCmd, ...args] = config.customCommand;
    if (!rawCmd || !rawCmd.trim()) {
      throw new Error('Custom AI command executable must not be empty');
    }
    const resolved = resolveExecutablePath(rawCmd, searchDirs);
    if (!resolved) {
      throw new Error(`Custom AI executable not found or not executable: ${rawCmd}`);
    }
    return {
      provider: 'custom',
      command: resolved,
      args: [...args],
    };
  }

  const resolved = resolveExecutablePath(config.provider, searchDirs);
  if (!resolved) {
    throw new Error(
      `AI CLI provider "${config.provider}" was not found in augmented PATH`,
    );
  }

  if (config.provider === 'agy') {
    const args = [
      '--print',
      '--output-format',
      'text',
      '--disable-slash-commands',
    ];
    if (model) {
      args.push('--model', model);
    }
    return { provider: 'agy', command: resolved, args };
  }

  if (config.provider === 'gemini') {
    const args = ['-p', '', '-o', 'text'];
    if (model) {
      args.push('-m', model);
    }
    return { provider: 'gemini', command: resolved, args };
  }

  // codex
  const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only'];
  if (model) {
    args.push('-m', model);
  }
  args.push('-');
  return { provider: 'codex', command: resolved, args };
}

/**
 * Executes an AI CLI process directly without a shell (`shell: false`),
 * piping the prompt over stdin and enforcing SIGTERM -> SIGKILL timeout cleanup.
 */
export function runCliProcess(
  invocation: CliInvocation,
  prompt: string,
  options?: RunCliOptions,
): Promise<RunCliResult> {
  const timeoutMs = Math.max(50, options?.timeoutMs ?? DEFAULT_AI_TIMEOUT_MS);
  const killGraceMs = Math.max(
    50,
    options?.killGraceMs ?? DEFAULT_KILL_GRACE_MS,
  );
  const maxOutputBytes = Math.max(
    1024,
    options?.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES,
  );

  const baseEnv = options?.env ?? process.env;
  const augmentedPath = buildAugmentedPath({
    currentPath: baseEnv.PATH,
    homeDir: options?.homeDir ?? baseEnv.HOME,
    nodeExecPath: options?.nodeExecPath,
  });

  const childEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    PATH: augmentedPath,
  };

  return new Promise<RunCliResult>((resolve, reject) => {
    const startedAtMs = Date.now();
    const child = spawn(invocation.command, invocation.args, {
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: options?.cwd ?? os.tmpdir(),
      env: childEnv,
    });

    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let timedOut = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAllTimers = (): void => {
      clearTimeout(timeoutTimer);
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Process may already have exited
      }

      forceKillTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Process already dead
        }
      }, killGraceMs);
      forceKillTimer.unref?.();
    }, timeoutMs);
    timeoutTimer.unref?.();

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stdoutBytes;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.byteLength;
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stderrBytes;
      const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.byteLength;
    });

    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits before consuming all stdin
    });

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      reject(error);
    });

    child.on('close', (exitCode, signal) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode,
        signal,
        timedOut,
        durationMs: Date.now() - startedAtMs,
      });
    });

    try {
      child.stdin.end(prompt, 'utf8');
    } catch {
      // Handled by stdin error/close events
    }
  });
}
