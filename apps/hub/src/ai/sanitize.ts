const FORBIDDEN_PUNCTUATION_REGEX = /\s*[\u00b7\u2014]\s*/g;

const SECRET_REDACTION_PATTERNS: ReadonlyArray<{
  regex: RegExp;
  replacement: string;
}> = [
  {
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
    replacement: '$1[REDACTED]',
  },
  {
    regex: /github_pat_[A-Za-z0-9_]+/gi,
    replacement: '[REDACTED]',
  },
  {
    regex: /\bgh[pousr]_[A-Za-z0-9]{10,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /\bsk-[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /\bAIza[0-9A-Za-z_-]{16,}\b/g,
    replacement: '[REDACTED]',
  },
  {
    regex: /((?:token|secret|password|passwd|api[_-]?key|authorization)\s*[:=]\s*["']?)[^\s"',;}{]{6,}/gi,
    replacement: '$1[REDACTED]',
  },
];

/**
 * Strips forbidden punctuation (middle dot and em dash) that may slip into AI output,
 * replacing them with clean comma separation.
 */
export function sanitizeForbiddenPunctuation(text: string): string {
  if (!text.includes('\u00b7') && !text.includes('\u2014')) {
    return text;
  }

  return text
    .replace(FORBIDDEN_PUNCTUATION_REGEX, ', ')
    .replace(/,\s*,+/g, ', ')
    .replace(/^,\s*/, '')
    .replace(/\s*,\s*$/, '')
    .trim();
}

export function deepSanitizeStrings<T>(value: T): T {
  if (typeof value === 'string') {
    return sanitizeForbiddenPunctuation(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => deepSanitizeStrings(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(
      value as Record<string, unknown>,
    )) {
      out[key] = deepSanitizeStrings(entry);
    }
    return out as T;
  }
  return value;
}

/**
 * Redacts known secret token patterns and explicit credential values from diagnostic text
 * before persisting into SQLite or returning over HTTP.
 */
export function redactSecrets(
  text: string,
  extraSecrets?: ReadonlyArray<string | null | undefined>,
): string {
  let masked = text;

  if (extraSecrets) {
    for (const rawSecret of extraSecrets) {
      const secret = typeof rawSecret === 'string' ? rawSecret.trim() : '';
      if (secret.length >= 6) {
        masked = masked.split(secret).join('[REDACTED]');
      }
    }
  }

  for (const pattern of SECRET_REDACTION_PATTERNS) {
    masked = masked.replace(pattern.regex, pattern.replacement);
  }

  return masked;
}
