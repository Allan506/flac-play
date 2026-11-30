import { describe, expect, it } from 'vitest';
import { createDailyQuota, downloadTokenMatches } from '../server/download-guard.mjs';

describe('downloadTokenMatches', () => {
  it('deja pasar todo cuando no hay token configurado', () => {
    expect(downloadTokenMatches(undefined, '')).toBe(true);
    expect(downloadTokenMatches('lo-que-sea', '')).toBe(true);
  });

  it('acepta el token exacto', () => {
    expect(downloadTokenMatches('clave-secreta', 'clave-secreta')).toBe(true);
  });

  it('rechaza un token distinto o vacío', () => {
    expect(downloadTokenMatches('clave-secretx', 'clave-secreta')).toBe(false);
    expect(downloadTokenMatches(undefined, 'clave-secreta')).toBe(false);
    expect(downloadTokenMatches('clave-secreta-extra', 'clave-secreta')).toBe(false);
  });
});

describe('createDailyQuota', () => {
  it('no limita cuando el tope es 0', () => {
    const quota = createDailyQuota({ limit: 0 });
    for (let index = 0; index < 50; index += 1) expect(quota.consume('ip')).toBe(true);
    expect(quota.status('ip').remaining).toBe(Number.POSITIVE_INFINITY);
  });

  it('permite exactamente el límite y después bloquea', () => {
    const quota = createDailyQuota({ limit: 2 });
    expect(quota.consume('ip')).toBe(true);
    expect(quota.consume('ip')).toBe(true);
    expect(quota.consume('ip')).toBe(false);
    expect(quota.status('ip')).toEqual({ used: 2, limit: 2, remaining: 0 });
  });

  it('cuenta por IP de forma independiente', () => {
    const quota = createDailyQuota({ limit: 1 });
    expect(quota.consume('a')).toBe(true);
    expect(quota.consume('b')).toBe(true);
    expect(quota.consume('a')).toBe(false);
    expect(quota.status('b')).toEqual({ used: 1, limit: 1, remaining: 0 });
  });

  it('reinicia el contador al cambiar de día', () => {
    let now = new Date('2026-11-30T10:00:00Z').getTime();
    const quota = createDailyQuota({ limit: 1, now: () => now });
    expect(quota.consume('ip')).toBe(true);
    expect(quota.consume('ip')).toBe(false);
    now = new Date('2026-12-01T00:00:01Z').getTime();
    expect(quota.status('ip')).toEqual({ used: 0, limit: 1, remaining: 1 });
    expect(quota.consume('ip')).toBe(true);
  });
});
