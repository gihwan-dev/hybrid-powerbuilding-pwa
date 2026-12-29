import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_PROVIDERS,
  DEFAULT_AI_PROVIDER,
  validateCustomCommand,
  validateModelName,
  type AiProvider,
  type HubAiConfig,
} from '../db';
import { writeAiPipelineOutputJsonSchemaFile } from './output-json-schema';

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
  stdinInput: string | null;
  cleanup?: () => void;
}

export interface BuildProviderInvocationOptions {
  currentPath?: string;
  homeDir?: string;
  nodeExecPath?: string;
  jsonSchemaPath?: string;
  tempDir?: string;
}

export interface RunCliOptions {
  timeoutMs?: number;
  killGraceMs?: number;
  maxOutputBytes?: number;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
  nodeExecPath?: string;
  signal?: AbortSignal;
  onStdoutLine?: (line: string) => void;
  onStderrLine?: (line: string) => void;
}

export interface RunCliResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  aborted: boolean;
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

const SENSITIVE_HUB_ENV_KEYS = new Set([
  'LIFTLOG_RELAY_DEVICE_TOKEN',
  'LIFTLOG_RELAY_BOOTSTRAP_SECRET',
]);

const SENSITIVE_LIFTLOG_ENV_PATTERN =
  /^LIFTLOG_.*(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY)$/i;

/**
 * Removes hub/relay secret environment variables before spawning external AI CLIs.
 */
export function sanitizeChildProcessEnv(
  baseEnv: NodeJS.ProcessEnv,
  augmentedPath: string,
): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (
      SENSITIVE_HUB_ENV_KEYS.has(key) ||
      SENSITIVE_LIFTLOG_ENV_PATTERN.test(key)
    ) {
      continue;
    }
    childEnv[key] = value;
  }
  childEnv.PATH = augmentedPath;
  return childEnv;
}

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
  config: Pick<HubAiConfig, 'provider' | 'model' | 'customCommand'> &
    Partial<HubAiConfig>,
  prompt: string,
  options?: BuildProviderInvocationOptions,
): CliInvocation {
  const searchDirs = buildAugmentedPathDirs(options);
  const rawModel = config.model?.trim() || null;
  const model = rawModel ? validateModelName(rawModel) : null;

  if (config.provider === 'custom') {
    if (!config.customCommand || config.customCommand.length === 0) {
      throw new Error(
        'Custom AI provider requires a non-empty customCommand argv array',
      );
    }
    const validatedCmd = validateCustomCommand(config.customCommand);
    const [rawCmd, ...args] = validatedCmd;
    const resolved = resolveExecutablePath(rawCmd!, searchDirs);
    if (!resolved) {
      throw new Error(
        `Custom AI executable not found or not executable: ${rawCmd}`,
      );
    }
    return {
      provider: 'custom',
      command: resolved,
      args: [...args],
      stdinInput: prompt,
    };
  }

  const resolved = resolveExecutablePath(config.provider, searchDirs);
  if (!resolved) {
    throw new Error(
      `AI CLI provider "${config.provider}" was not found in augmented PATH`,
    );
  }

  if (config.provider === 'agy') {
    let schemaPath = options?.jsonSchemaPath;
    let cleanup: (() => void) | undefined;
    if (!schemaPath) {
      const tempSchema = writeAiPipelineOutputJsonSchemaFile(options?.tempDir);
      schemaPath = tempSchema.filePath;
      cleanup = tempSchema.cleanup;
    }

    // agy requires --output-format json (or stream-json) when enforcing --json-schema,
    // expects the prompt via --print=<prompt> (not stdin), and uses --sandbox.
    const args = [
      '--output-format',
      'json',
      '--json-schema',
      schemaPath,
      '--disable-slash-commands',
      '--sandbox',
    ];
    if (model) {
      args.push('--model', model);
    }
    args.push(`--print=${prompt}`);
    return {
      provider: 'agy',
      command: resolved,
      args,
      stdinInput: null,
      ...(cleanup ? { cleanup } : {}),
    };
  }

  if (config.provider === 'gemini') {
    const args = ['-p', '', '-o', 'text', '--approval-mode', 'plan'];
    if (model) {
      args.push('-m', model);
    }
    return {
      provider: 'gemini',
      command: resolved,
      args,
      stdinInput: prompt,
    };
  }

  // codex
  const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only'];
  if (model) {
    args.push('-m', model);
  }
  args.push('-');
  return {
    provider: 'codex',
    command: resolved,
    args,
    stdinInput: prompt,
  };
}

/**
 * Executes an AI CLI process directly without a shell (`shell: false`),
 * strips relay secrets from child env, writes stdinInput when present,
 * and enforces SIGTERM -> SIGKILL cleanup on timeout or AbortSignal.
 */
export function runCliProcess(
  invocation: CliInvocation,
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

  if (options?.signal?.aborted) {
    return Promise.resolve({
      stdout: '',
      stderr: '',
      exitCode: null,
      signal: null,
      timedOut: false,
      aborted: true,
      durationMs: 0,
    });
  }

  const baseEnv = options?.env ?? process.env;
  const augmentedPath = buildAugmentedPath({
    currentPath: baseEnv.PATH,
    homeDir: options?.homeDir ?? baseEnv.HOME,
    nodeExecPath: options?.nodeExecPath,
  });

  const childEnv = sanitizeChildProcessEnv(baseEnv, augmentedPath);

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
    let stdoutLineBuffer = '';
    let stderrLineBuffer = '';
    let timedOut = false;
    let aborted = false;
    let settled = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;

    const emitBufferedLines = (
      chunkText: string,
      buffer: string,
      callback?: (line: string) => void,
    ): string => {
      if (!callback) return '';
      const combined = buffer + chunkText;
      const parts = combined.split(/\r?\n/);
      const tail = parts.pop() ?? '';
      for (const line of parts) {
        if (line.trim().length > 0) {
          try {
            callback(line);
          } catch {
            // Listener failures must never disrupt CLI capture
          }
        }
      }
      return tail;
    };

    const triggerGracefulKill = (): void => {
      try {
        child.kill('SIGTERM');
      } catch {
        // Process may already have exited
      }

      if (forceKillTimer === null) {
        forceKillTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // Process already dead
          }
        }, killGraceMs);
        forceKillTimer.unref?.();
      }
    };

    const onAbort = (): void => {
      aborted = true;
      triggerGracefulKill();
    };

    const clearAllTimers = (): void => {
      clearTimeout(timeoutTimer);
      if (forceKillTimer !== null) {
        clearTimeout(forceKillTimer);
        forceKillTimer = null;
      }
      options?.signal?.removeEventListener('abort', onAbort);
    };

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      triggerGracefulKill();
    }, timeoutMs);
    timeoutTimer.unref?.();

    options?.signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdoutBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stdoutBytes;
      const slice =
        chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      stdoutChunks.push(slice);
      stdoutBytes += slice.byteLength;
      if (options?.onStdoutLine) {
        stdoutLineBuffer = emitBufferedLines(
          slice.toString('utf8'),
          stdoutLineBuffer,
          options.onStdoutLine,
        );
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes >= maxOutputBytes) return;
      const remaining = maxOutputBytes - stderrBytes;
      const slice =
        chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
      stderrChunks.push(slice);
      stderrBytes += slice.byteLength;
      if (options?.onStderrLine) {
        stderrLineBuffer = emitBufferedLines(
          slice.toString('utf8'),
          stderrLineBuffer,
          options.onStderrLine,
        );
      }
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
      if (options?.onStdoutLine && stdoutLineBuffer.trim().length > 0) {
        try {
          options.onStdoutLine(stdoutLineBuffer);
        } catch {
          // Ignore listener errors
        }
      }
      if (options?.onStderrLine && stderrLineBuffer.trim().length > 0) {
        try {
          options.onStderrLine(stderrLineBuffer);
        } catch {
          // Ignore listener errors
        }
      }
      resolve({
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        exitCode,
        signal,
        timedOut,
        aborted,
        durationMs: Date.now() - startedAtMs,
      });
    });

    try {
      if (invocation.stdinInput !== null) {
        child.stdin.end(invocation.stdinInput, 'utf8');
      } else {
        child.stdin.end();
      }
    } catch {
      // Handled by stdin error/close events
    }
  });
}
