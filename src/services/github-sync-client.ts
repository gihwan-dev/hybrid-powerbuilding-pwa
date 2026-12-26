import {
  AiCoachReportSchema,
  type AiCoachReport,
} from '../domain/ai-coach';
import { AiPlanSchema, type AiPlan } from '../domain/ai-plan';
import type { GitHubSyncConfig } from './github-sync-storage';
import { AI_COACH_PATH, AI_PLAN_PATH } from './sync-payloads';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_API_VERSION = '2022-11-28';
const MAX_CONFLICT_RETRIES = 2;

export class GitHubSyncError extends Error {
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = 'GitHubSyncError';
    if (status !== undefined) {
      this.status = status;
    }
  }
}

export function encodeUtf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    let part = '';
    for (let j = 0; j < chunk.length; j += 1) {
      part += String.fromCharCode(chunk[j] ?? 0);
    }
    binary += part;
  }
  return btoa(binary);
}

export function decodeBase64ToUtf8(base64: string): string {
  const cleaned = base64.replace(/[\r\n\s]/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function encodeContentsPath(path: string): string {
  return path
    .split('/')
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function buildRepoUrl(config: GitHubSyncConfig): string {
  return `${GITHUB_API_BASE}/repos/${encodeURIComponent(config.owner)}/${encodeURIComponent(config.repo)}`;
}

function buildContentsUrl(
  config: GitHubSyncConfig,
  path: string,
  includeRef: boolean,
): string {
  const base = `${buildRepoUrl(config)}/contents/${encodeContentsPath(path)}`;
  if (!includeRef) return base;
  return `${base}?ref=${encodeURIComponent(config.branch)}`;
}

function buildHeaders(
  config: GitHubSyncConfig,
  includeContentType: boolean,
): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${config.token}`,
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    ...(includeContentType ? { 'Content-Type': 'application/json' } : {}),
  };
}

function describeHttpError(status: number, context: string): string {
  if (status === 401) {
    return 'GitHub 토큰 인증에 실패했어요. PAT를 다시 확인해 주세요.';
  }
  if (status === 403) {
    return 'GitHub 저장소 접근 권한이 없어요. Contents 읽기/쓰기 권한을 확인해 주세요.';
  }
  if (status === 404) {
    return `${context} 대상을 찾지 못했어요. 사용자명, 저장소, 브랜치를 확인해 주세요.`;
  }
  if (status === 409) {
    return '저장소 파일 충돌이 반복되어 업로드를 마치지 못했어요. 잠시 후 다시 시도해 주세요.';
  }
  if (status === 422) {
    return '요청 형식이 저장소 브랜치 상태와 맞지 않아요. 브랜치 이름을 확인해 주세요.';
  }
  return `${context} 중 오류가 발생했어요 (HTTP ${status}).`;
}

export type ReadJsonResult<T = unknown> =
  | { status: 'not_found' }
  | { status: 'ok'; sha: string; data: T; rawText: string };

export type ReadAiPlanResult =
  | { status: 'not_found'; plan: null }
  | { status: 'ok'; plan: AiPlan; sha: string };

export type ReadAiCoachReportResult =
  | { status: 'not_found'; report: null }
  | { status: 'ok'; report: AiCoachReport; sha: string };

export type TestConnectionResult =
  | { ok: true; isPrivate: boolean; defaultBranch: string }
  | { ok: false; status?: number; error: string };

export interface WriteJsonResult {
  sha: string;
  attempts: number;
}

export interface GitHubSyncClient {
  testConnection: (config: GitHubSyncConfig) => Promise<TestConnectionResult>;
  readJsonFile: <T = unknown>(
    config: GitHubSyncConfig,
    path: string,
  ) => Promise<ReadJsonResult<T>>;
  writeJsonFile: (
    config: GitHubSyncConfig,
    path: string,
    payload: unknown,
    commitMessage: string,
  ) => Promise<WriteJsonResult>;
  readAiPlan: (config: GitHubSyncConfig) => Promise<ReadAiPlanResult>;
  readAiCoachReport: (
    config: GitHubSyncConfig,
  ) => Promise<ReadAiCoachReportResult>;
}

interface GitHubContentGetResponse {
  sha?: string;
  content?: string;
  encoding?: string;
}

interface GitHubContentPutResponse {
  content?: {
    sha?: string;
  };
}

interface GitHubRepoResponse {
  private?: boolean;
  default_branch?: string;
}

export function createGitHubSyncClient(
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args),
): GitHubSyncClient {
  async function lookupFileSha(
    config: GitHubSyncConfig,
    path: string,
  ): Promise<string | undefined> {
    let response: Response;
    try {
      response = await fetchImpl(buildContentsUrl(config, path, true), {
        method: 'GET',
        headers: buildHeaders(config, false),
      });
    } catch {
      throw new GitHubSyncError(
        '네트워크 연결이 원활하지 않아 GitHub에 접속하지 못했어요.',
      );
    }

    if (response.status === 404) {
      return undefined;
    }

    if (!response.ok) {
      throw new GitHubSyncError(
        describeHttpError(response.status, '파일 상태 확인'),
        response.status,
      );
    }

    const body = (await response.json()) as GitHubContentGetResponse;
    return typeof body.sha === 'string' ? body.sha : undefined;
  }

  async function testConnection(
    config: GitHubSyncConfig,
  ): Promise<TestConnectionResult> {
    let response: Response;
    try {
      response = await fetchImpl(buildRepoUrl(config), {
        method: 'GET',
        headers: buildHeaders(config, false),
      });
    } catch {
      return {
        ok: false,
        error: '네트워크 연결을 확인한 뒤 다시 시도해 주세요.',
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: describeHttpError(response.status, '저장소 연결 테스트'),
      };
    }

    try {
      const body = (await response.json()) as GitHubRepoResponse;
      return {
        ok: true,
        isPrivate: Boolean(body.private),
        defaultBranch:
          typeof body.default_branch === 'string'
            ? body.default_branch
            : config.branch,
      };
    } catch {
      return {
        ok: false,
        error: '저장소 응답을 해석하지 못했어요.',
      };
    }
  }

  async function readJsonFile<T = unknown>(
    config: GitHubSyncConfig,
    path: string,
  ): Promise<ReadJsonResult<T>> {
    let response: Response;
    try {
      response = await fetchImpl(buildContentsUrl(config, path, true), {
        method: 'GET',
        headers: buildHeaders(config, false),
      });
    } catch {
      throw new GitHubSyncError(
        '네트워크 연결이 원활하지 않아 데이터를 불러오지 못했어요.',
      );
    }

    if (response.status === 404) {
      return { status: 'not_found' };
    }

    if (!response.ok) {
      throw new GitHubSyncError(
        describeHttpError(response.status, '파일 읽기'),
        response.status,
      );
    }

    const body = (await response.json()) as GitHubContentGetResponse;
    if (typeof body.content !== 'string' || typeof body.sha !== 'string') {
      throw new GitHubSyncError('GitHub 파일 응답에 내용이 비어 있어요.');
    }

    let rawText: string;
    try {
      rawText = decodeBase64ToUtf8(body.content);
    } catch {
      throw new GitHubSyncError('GitHub 파일의 UTF-8 디코딩에 실패했어요.');
    }

    let data: T;
    try {
      data = JSON.parse(rawText) as T;
    } catch {
      throw new GitHubSyncError('GitHub JSON 파일 형식이 올바르지 않아요.');
    }

    return {
      status: 'ok',
      sha: body.sha,
      data,
      rawText,
    };
  }

  async function writeJsonFile(
    config: GitHubSyncConfig,
    path: string,
    payload: unknown,
    commitMessage: string,
  ): Promise<WriteJsonResult> {
    const jsonText = `${JSON.stringify(payload, null, 2)}\n`;
    const encodedContent = encodeUtf8ToBase64(jsonText);

    const maxAttempts = MAX_CONFLICT_RETRIES + 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const sha = await lookupFileSha(config, path);

      let response: Response;
      try {
        response = await fetchImpl(buildContentsUrl(config, path, false), {
          method: 'PUT',
          headers: buildHeaders(config, true),
          body: JSON.stringify({
            message: commitMessage,
            content: encodedContent,
            branch: config.branch,
            ...(sha ? { sha } : {}),
          }),
        });
      } catch {
        throw new GitHubSyncError(
          '네트워크 연결이 원활하지 않아 업로드에 실패했어요.',
        );
      }

      if (response.ok) {
        const body = (await response.json()) as GitHubContentPutResponse;
        return {
          sha: body.content?.sha ?? sha ?? '',
          attempts: attempt,
        };
      }

      if (response.status === 409 && attempt < maxAttempts) {
        continue;
      }

      throw new GitHubSyncError(
        describeHttpError(response.status, '파일 업로드'),
        response.status,
      );
    }

    throw new GitHubSyncError(describeHttpError(409, '파일 업로드'), 409);
  }

  async function readAiPlan(
    config: GitHubSyncConfig,
  ): Promise<ReadAiPlanResult> {
    const result = await readJsonFile<unknown>(config, AI_PLAN_PATH);
    if (result.status === 'not_found') {
      return { status: 'not_found', plan: null };
    }

    const parsed = AiPlanSchema.safeParse(result.data);
    if (!parsed.success) {
      throw new GitHubSyncError(
        'AI 조정안(ai/plan.json) 스키마가 현재 앱 버전과 맞지 않아요.',
      );
    }

    return {
      status: 'ok',
      plan: parsed.data,
      sha: result.sha,
    };
  }

  async function readAiCoachReport(
    config: GitHubSyncConfig,
  ): Promise<ReadAiCoachReportResult> {
    const result = await readJsonFile<unknown>(config, AI_COACH_PATH);
    if (result.status === 'not_found') {
      return { status: 'not_found', report: null };
    }

    const parsed = AiCoachReportSchema.safeParse(result.data);
    if (!parsed.success) {
      throw new GitHubSyncError(
        'AI 코칭 리포트(ai/coach.json) 스키마가 현재 앱 버전과 맞지 않아요.',
      );
    }

    return {
      status: 'ok',
      report: parsed.data,
      sha: result.sha,
    };
  }

  return {
    testConnection,
    readJsonFile,
    writeJsonFile,
    readAiPlan,
    readAiCoachReport,
  };
}
