import { describe, expect, it } from 'vitest';
import {
  baseTitle,
  normalizeRescueTitle,
  rankTwinCandidates,
  rescueQueries,
  twinPlatform,
} from '../server/rescue.mjs';

const pista = (extra: Record<string, unknown> = {}) => ({
  id: '1',
  name: 'Hello',
  artist: 'Adele',
  duration: 295,
  minfo: [{ format: 'flac', bitrate: '2000' }],
  ...extra,
});

describe('catálogo gemelo', () => {
  it('empareja Kuwo con NetEase y viceversa', () => {
    expect(twinPlatform('kuwo')).toBe('wyy');
    expect(twinPlatform('wyy')).toBe('kuwo');
    expect(twinPlatform('otro')).toBeNull();
  });

  it('normaliza títulos sin perder caracteres chinos', () => {
    expect(normalizeRescueTitle('Hello (Live)')).toBe('hello');
    expect(normalizeRescueTitle('黃昏 [Remastered]')).toBe('黃昏');
  });
});

describe('rankTwinCandidates', () => {
  it('descarta copias sin FLAC, con otro título o con otra duración', () => {
    const lista = [
      pista({ id: 'ok', duration: 296 }),
      pista({ id: 'sin-flac', minfo: [{ format: 'mp3', bitrate: '320' }] }),
      pista({ id: 'otro-titulo', name: 'Someone Like You' }),
      pista({ id: 'otra-duracion', duration: 420 }),
    ];
    expect(rankTwinCandidates({ name: 'Hello' }, lista, { expectedDuration: 295 }).map((t) => t.id)).toEqual([
      'ok',
    ]);
  });

  it('ordena por cercanía de duración y limita los intentos', () => {
    const lista = [
      pista({ id: 'lejos', duration: 300 }),
      pista({ id: 'exacta', duration: 295 }),
      pista({ id: 'cerca', duration: 296 }),
    ];
    const orden = rankTwinCandidates({ name: 'Hello' }, lista, { expectedDuration: 295, limit: 2 });
    expect(orden.map((t) => t.id)).toEqual(['exacta', 'cerca']);
  });

  it('acepta variantes con el título contenido (remaster, live)', () => {
    const lista = [pista({ id: 'variante', name: 'Hello - Remastered 2015' })];
    expect(rankTwinCandidates({ name: 'Hello' }, lista, { expectedDuration: 295 })).toHaveLength(1);
  });

  it('descarta karaokes y homenajes aunque el título coincida', () => {
    const lista = [
      pista({ id: 'karaoke', name: 'Hello(Karaoke tribute version originally performed by Adele)' }),
      pista({ id: 'real', duration: 295 }),
    ];
    expect(rankTwinCandidates({ name: 'Hello' }, lista, { expectedDuration: 295 }).map((t) => t.id)).toEqual([
      'real',
    ]);
  });

  it('prefiere la coincidencia exacta de título antes que una variante', () => {
    const lista = [
      pista({ id: 'variante', name: 'Hello - Remastered 2015', duration: 295 }),
      pista({ id: 'exacta', name: 'Hello', duration: 295 }),
    ];
    expect(rankTwinCandidates({ name: 'Hello' }, lista, { expectedDuration: 295 }).map((t) => t.id)).toEqual([
      'exacta',
      'variante',
    ]);
  });

  it('no propone la misma pista que se está comprobando', () => {
    const lista = [pista({ id: '7' }), pista({ id: '8', duration: 294 })];
    expect(
      rankTwinCandidates({ name: 'Hello' }, lista, { expectedDuration: 295, excludeId: '7' }).map((t) => t.id),
    ).toEqual(['8']);
  });

  it('no devuelve nada sin título de referencia o sin lista', () => {
    expect(rankTwinCandidates({ name: '' }, [pista()], { expectedDuration: 295 })).toEqual([]);
    expect(rankTwinCandidates({ name: 'Hello' }, undefined as never)).toEqual([]);
  });
});

describe('rescueQueries', () => {
  it('barre del título completo al título a secas, sin repetir', () => {
    expect(rescueQueries({ name: 'Hello', artist: 'Adele' })).toEqual([
      'Adele Hello',
      'Hello Adele',
      'Hello',
    ]);
  });

  it('quita coletillas para encontrar el single original', () => {
    expect(baseTitle('Hello (Live at the Royal Albert Hall)')).toBe('Hello');
    expect(baseTitle('Viva La Vida - Remastered 2023')).toBe('Viva La Vida');
    expect(rescueQueries({ name: 'Viva La Vida (Remastered)', artist: 'Coldplay' })).toEqual([
      'Coldplay Viva La Vida',
      'Coldplay Viva La Vida (Remastered)',
      'Viva La Vida Coldplay',
      'Viva La Vida',
    ]);
  });

  it('conserva feat. dentro del título porque cambia la grabación', () => {
    expect(baseTitle('Stay (feat. Justin Bieber)')).toBe('Stay (feat. Justin Bieber)');
  });

  it('funciona con títulos en chino y sin artista', () => {
    expect(rescueQueries({ name: '我只在乎你', artist: '邓丽君' })).toEqual([
      '邓丽君 我只在乎你',
      '我只在乎你 邓丽君',
      '我只在乎你',
    ]);
    expect(rescueQueries({ name: 'Rayando el Sol', artist: '' })).toEqual(['Rayando el Sol']);
  });

  it('no inventa consultas sin título', () => {
    expect(rescueQueries({ name: '   ', artist: 'Adele' })).toEqual(['Adele']);
  });
});
