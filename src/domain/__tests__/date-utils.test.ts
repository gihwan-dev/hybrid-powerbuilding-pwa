import { describe, expect, it } from 'vitest';
import {
  assertLocalDateIso,
  getLocalTodayIso,
  isLocalDateIso,
  parseLocalDateIso,
  toLocalDateIso,
  type LocalDateISO,
} from '../date-utils';

describe('date-utils (LocalDateISO compile-time and runtime date safety)', () => {
  it('returns typed LocalDateISO without UTC drift around KST 00:00-09:00', () => {
    const kstAfterMidnight = new Date(2026, 11, 29, 0, 15, 0);
    const today: LocalDateISO = getLocalTodayIso(kstAfterMidnight);
    expect(today).toBe('2026-12-29');
    expect(toLocalDateIso(kstAfterMidnight)).toBe('2026-12-29');
    expect(isLocalDateIso(today)).toBe(true);
  });

  it('validates real calendar dates and rejects timestamps or invalid days', () => {
    expect(isLocalDateIso('2026-12-29')).toBe(true);
    expect(isLocalDateIso('2024-02-29')).toBe(true); // leap year
    expect(isLocalDateIso('2026-02-29')).toBe(false); // non-leap year
    expect(isLocalDateIso('2026-02-30')).toBe(false);
    expect(isLocalDateIso('2026-13-01')).toBe(false);
    expect(isLocalDateIso('2026-12-29T00:00:00.000Z')).toBe(false);
    expect(isLocalDateIso('2026/12/29')).toBe(false);
    expect(isLocalDateIso('today')).toBe(false);
    expect(isLocalDateIso(null)).toBe(false);
    expect(isLocalDateIso(20261229)).toBe(false);
  });

  it('asserts or falls back cleanly with assertLocalDateIso and parseLocalDateIso', () => {
    expect(assertLocalDateIso('2026-12-29')).toBe('2026-12-29');
    expect(() => assertLocalDateIso('2026-12-29T09:00:00Z')).toThrow(
      /Invalid LocalDateISO/,
    );

    const fallback: LocalDateISO = '2026-01-01';
    expect(parseLocalDateIso('2026-12-29', fallback)).toBe('2026-12-29');
    expect(parseLocalDateIso('2026-12-29T09:00:00Z', fallback)).toBe(
      '2026-01-01',
    );
  });
});
