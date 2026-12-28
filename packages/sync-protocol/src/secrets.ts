export interface SecretPayloadIssue {
  path: string;
  reason: string;
}

export class SecretPayloadError extends Error {
  readonly issues: readonly SecretPayloadIssue[];

  constructor(issues: readonly SecretPayloadIssue[]) {
    const summary = issues
      .map((issue) => `${issue.path}: ${issue.reason}`)
      .join('; ');
    super(`Payload contains forbidden secret material (${summary})`);
    this.name = 'SecretPayloadError';
    this.issues = issues;
  }
}

const FORBIDDEN_KEY_WORDS = new Set([
  'token',
  'tokens',
  'pat',
  'secret',
  'secrets',
  'password',
  'passwords',
  'passwd',
  'apikey',
  'apikeys',
  'authorization',
  'privatekey',
  'privatekeys',
  'bearer',
  'cookie',
  'cookies',
  'devicetoken',
  'accesstoken',
  'refreshtoken',
  'authtoken',
  'bootstrapsecret',
]);

const FORBIDDEN_KEY_PHRASES: ReadonlyArray<readonly [string, string]> = [
  ['api', 'key'],
  ['api', 'keys'],
  ['private', 'key'],
  ['private', 'keys'],
  ['access', 'key'],
  ['access', 'keys'],
  ['auth', 'header'],
];

const SECRET_VALUE_PATTERNS: ReadonlyArray<{
  label: string;
  regex: RegExp;
}> = [
  {
    label: 'GitHub fine-grained PAT prefix (github_pat_)',
    regex: /github_pat_/i,
  },
  {
    label: 'GitHub token prefix',
    regex: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  },
  {
    label: 'Google API key prefix',
    regex: /\bAIza[0-9A-Za-z_-]{20,}\b/,
  },
  {
    label: 'Secret API key prefix (sk-)',
    regex: /\bsk-[A-Za-z0-9_-]{16,}\b/,
  },
  {
    label: 'Bearer authorization header value',
    regex: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/i,
  },
  {
    label: 'PEM private key block',
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  },
];

const MAX_TRAVERSAL_DEPTH = 32;

function tokenizeKey(key: string): string[] {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase();
  if (!spaced) return [];
  return spaced.split(/\s+/);
}

function isForbiddenSecretKey(key: string): boolean {
  const words = tokenizeKey(key);
  if (words.length === 0) return false;

  for (const word of words) {
    if (FORBIDDEN_KEY_WORDS.has(word)) {
      return true;
    }
  }

  for (let i = 0; i < words.length - 1; i += 1) {
    const first = words[i];
    const second = words[i + 1];
    for (const [a, b] of FORBIDDEN_KEY_PHRASES) {
      if (first === a && second === b) {
        return true;
      }
    }
  }

  return false;
}

function findForbiddenSecretValueReason(value: string): string | null {
  for (const pattern of SECRET_VALUE_PATTERNS) {
    if (pattern.regex.test(value)) {
      return `Detected ${pattern.label} in string value`;
    }
  }
  return null;
}

export function findSecretIssuesInPayload(
  payload: unknown,
  rootPath: string = 'payload',
): SecretPayloadIssue[] {
  const issues: SecretPayloadIssue[] = [];
  const seen = new WeakSet<object>();

  function visit(node: unknown, path: string, depth: number): void {
    if (node === null || node === undefined) {
      return;
    }

    if (depth > MAX_TRAVERSAL_DEPTH) {
      issues.push({
        path,
        reason: 'Payload nesting exceeds maximum allowed depth',
      });
      return;
    }

    if (typeof node === 'string') {
      const valueReason = findForbiddenSecretValueReason(node);
      if (valueReason) {
        issues.push({ path, reason: valueReason });
      }
      return;
    }

    if (typeof node !== 'object') {
      return;
    }

    if (seen.has(node)) {
      return;
    }
    seen.add(node);

    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }

    const record = node as Record<string, unknown>;
    for (const key of Object.keys(record)) {
      const childPath = `${path}.${key}`;
      if (isForbiddenSecretKey(key)) {
        issues.push({
          path: childPath,
          reason: `Forbidden secret key "${key}"`,
        });
      }
      visit(record[key], childPath, depth + 1);
    }
  }

  visit(payload, rootPath, 0);
  return issues;
}

/**
 * Throws SecretPayloadError when a sync payload contains secret-like keys
 * (e.g. token, pat, apiKey, secret, password) or token prefixes (e.g. github_pat_).
 * Never echoes the secret value in thrown messages.
 */
export function assertNoSecretKeysInPayload(
  payload: unknown,
  rootPath: string = 'payload',
): void {
  const issues = findSecretIssuesInPayload(payload, rootPath);
  if (issues.length > 0) {
    throw new SecretPayloadError(issues);
  }
}
