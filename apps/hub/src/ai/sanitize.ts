const FORBIDDEN_PUNCTUATION_REGEX = /\s*[\u00b7\u2014]\s*/g;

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
