import { beforeEach, describe, expect, it } from 'vitest';
import {
  VERIFIED_TTL_MS,
  clearVerifiedCopies,
  copyKey,
  forgetVerifiedCopy,
  recallVerifiedCopy,
  rememberVerifiedCopy,
} from '../server/verified-cache.mjs';

const peticion = { platform: 'wyy', songid: '35847388', expectedDurationSeconds: 296 };

const copia = {
  platform: 'kuwo',
  songid: '6686351',
  time: 1795905137,
  sign: '548dfebccaa1ee4be65721eade16bb4c',
  format: 'flac',
  bitrate: '2000',
  cutoffHz: 22045,
};

describe('copia verificada compartida', () => {
  beforeEach(() => {
    clearVerifiedCopies();
  });

  it('identifica la petición por plataforma, pista y duración', () => {
    expect(copyKey(peticion)).toBe('wyy:35847388:296');
    expect(copyKey({ ...peticion, platform: 'kuwo' })).not.toBe(copyKey(peticion));
    expect(copyKey({ ...peticion, expectedDurationSeconds: 0 })).toBe('wyy:35847388:0');
  });

  it('devuelve la copia recordada con su origen y su corte', () => {
    rememberVerifiedCopy(peticion, copia);
    const guardada = recallVerifiedCopy(peticion);
    expect(guardada?.platform).toBe('kuwo');
    expect(guardada?.songid).toBe('6686351');
    expect(guardada?.bitrate).toBe('2000');
    expect(guardada?.cutoffHz).toBe(22045);
  });

  it('no inventa copias para peticiones distintas', () => {
    rememberVerifiedCopy(peticion, copia);
    expect(recallVerifiedCopy({ ...peticion, songid: '999' })).toBeNull();
  });

  it('caduca la copia pasada la vigencia', () => {
    rememberVerifiedCopy(peticion, copia);
    expect(recallVerifiedCopy(peticion, Date.now() + VERIFIED_TTL_MS + 1)).toBeNull();
    expect(recallVerifiedCopy(peticion)).toBeNull();
  });

  it('olvida la copia cuando la descarga la descarta', () => {
    rememberVerifiedCopy(peticion, copia);
    forgetVerifiedCopy(peticion);
    expect(recallVerifiedCopy(peticion)).toBeNull();
  });

  it('reemplaza la copia anterior al recordar una nueva', () => {
    rememberVerifiedCopy(peticion, copia);
    rememberVerifiedCopy(peticion, { ...copia, songid: '111', cutoffHz: 22050 });
    const guardada = recallVerifiedCopy(peticion);
    expect(guardada?.songid).toBe('111');
    expect(guardada?.cutoffHz).toBe(22050);
  });

  it('ignora peticiones sin identificador', () => {
    rememberVerifiedCopy({ platform: 'wyy', expectedDurationSeconds: 10 }, copia);
    expect(recallVerifiedCopy({ platform: 'wyy', expectedDurationSeconds: 10 })).toBeNull();
    rememberVerifiedCopy(peticion, { platform: 'kuwo', songidCause: 'sin id' } as never);
    expect(recallVerifiedCopy(peticion)).toBeNull();
  });
});
