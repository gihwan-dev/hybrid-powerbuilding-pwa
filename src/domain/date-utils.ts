/**
 * Strict template-literal type for local calendar date keys (`YYYY-MM-DD`).
 *
 * Blocks arbitrary free-form strings or full ISO timestamps
 * (`2026-12-29T00:00:00.000Z`) from accidentally entering date keys at compile
 * time while remaining assignable to `string` for backwards compatibility.
 */
export type LocalDateISO = `${number}-${number}-${number}`;

const LOCAL_DATE_ISO_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Runtime type guard verifying strict `YYYY-MM-DD` format and real calendar
 * validity (rejects timestamps, `2026-02-30`, `2026-13-01`, etc.).
 */
export function isLocalDateIso(value: unknown): value is LocalDateISO {
  if (typeof value !== 'string') return false;
  const match = LOCAL_DATE_ISO_PATTERN.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

/**
 * Formats a `Date` into local `YYYY-MM-DD` using local calendar fields,
 * preventing UTC date drift around KST 00:00-09:00.
 */
export function toLocalDateIso(now: Date = new Date()): LocalDateISO {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}` as LocalDateISO;
}

/**
 * Returns today's local calendar date as a typed `LocalDateISO` (`YYYY-MM-DD`).
 */
export function getLocalTodayIso(now: Date = new Date()): LocalDateISO {
  return toLocalDateIso(now);
}

/**
 * Narrows a runtime string to `LocalDateISO`, throwing if invalid.
 */
export function assertLocalDateIso(value: string): LocalDateISO {
  if (!isLocalDateIso(value)) {
    throw new Error(`Invalid LocalDateISO date string: ${value}`);
  }
  return value;
}

/**
 * Returns `value` narrowed to `LocalDateISO` when valid, or `fallback`
 * (defaulting to local today) otherwise.
 */
export function parseLocalDateIso(
  value: unknown,
  fallback: LocalDateISO = getLocalTodayIso(),
): LocalDateISO {
  return isLocalDateIso(value) ? value : fallback;
}
