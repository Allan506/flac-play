import { describe, expect, it } from 'vitest';
import { directSchema } from '../server/validation.mjs';

const base = {
  platform: 'kuwo',
  songid: '86626563',
  format: 'flac',
  bitrate: '2000',
  time: '1796067935',
  sign: 'fbce3fc37809ac19993040716979fd94',
  title: 'bad guy',
  artist: 'Billie Eilish',
  expectedDurationSeconds: '192',
};

describe('directSchema', () => {
  it('convierte los parámetros de la URL a sus tipos reales', () => {
    const parsed = directSchema.parse(base);
    expect(parsed.time).toBe(1796067935);
    expect(parsed.expectedDurationSeconds).toBe(192);
    expect(parsed.bitrate).toBe('2000');
  });

  it('no arrastra el token de descarga al resto del flujo', () => {
    const parsed = directSchema.parse({ ...base, token: 'secreto' });
    expect(parsed).not.toHaveProperty('token');
  });

  it('rechaza identificadores que no son números reales', () => {
    expect(directSchema.safeParse({ ...base, songid: '0000' }).success).toBe(false);
    expect(directSchema.safeParse({ ...base, songid: '../etc/passwd' }).success).toBe(false);
  });

  it('rechaza catálogos que ya no existen', () => {
    expect(directSchema.safeParse({ ...base, platform: 'archive' }).success).toBe(false);
  });
});
