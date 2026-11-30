import { Buffer } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import {
  audioFormatLabel,
  codecToAudioFormat,
  observedBitrateKbps,
  sniffAudioFormat,
} from './audio-format.mjs';
import { config } from './config.mjs';
import { coverCandidates } from './covers.mjs';
import { HttpError, PreviewOnlyError, UpstreamError } from './errors.mjs';
import { fetchWithRetry, httpFetch } from './http.mjs';
import {
  analyzeFile,
  analyzeRemote,
  audioDigest,
  evaluateFlacDelivery,
  verifyFlacIntegrity,
} from './lossless.mjs';
import { chooseQuality, resolveAudio, searchTracks } from './upstream.mjs';
import { rankTwinCandidates, rescueQueries, twinPlatform } from './rescue.mjs';
import { assertAudioUrl, assertCoverUrl, audioRequestHeaders, sanitizeFilename, sleep } from './utils.mjs';
import {
  forgetVerifiedCopy,
  recallVerifiedCopy,
  rememberVerifiedCopy,
} from './verified-cache.mjs';

const execFileAsync = promisify(execFile);

const AUDIO_MIME = {
  mp3: 'audio/mpeg',
  flac: 'audio/flac',
};

const COVER_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function missingTools() {
  const missing = [];
  if (!config.ffmpegPath) missing.push('ffmpeg');
  if (!config.ffprobePath) missing.push('ffprobe');
  return missing;
}

function toolsUnavailable(missing) {
  return new HttpError(
    503,
    'TOOLS_UNAVAILABLE',
    `El servidor no tiene ${missing.join(' ni ')} disponible, así que no puede preparar la descarga. Instala ffmpeg en el sistema o ejecuta "npm install" permitiendo los scripts de instalación.`,
  );
}

function assertTools() {
  const missing = missingTools();
  if (missing.length) throw toolsUnavailable(missing);
}

async function ensureTempRoot() {
  await fs.mkdir(config.tempDir, { recursive: true });
}

export async function createJobDir() {
  await ensureTempRoot();
  return fs.mkdtemp(path.join(config.tempDir, 'job-'));
}

export async function removeJobDir(dir) {
  if (!dir) return;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

function requestHeaders(url) {
  return audioRequestHeaders(url);
}

const PARALLEL_MIN_BYTES = 6 * 1024 * 1024;

function downloadConnections() {
  const value = Number(process.env.DOWNLOAD_CONCURRENCY ?? 4);
  return Number.isFinite(value) ? Math.max(1, Math.min(8, Math.trunc(value))) : 4;
}

async function downloadRange(url, destination, { start, end, signal }) {
  const response = await httpFetch(url, {
    headers: { ...requestHeaders(url), Range: `bytes=${start}-${end}` },
    redirect: 'follow',
    signal,
  });
  if (response.status !== 206 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error('range-unsupported');
  }
  await pipeline(
    Readable.fromWeb(response.body),
    createWriteStream(destination, { start, flags: 'r+' }),
  );
}

/**
 * El CDN de Kuwo limita la velocidad por conexión. Pedir el archivo en varios
 * rangos simultáneos multiplica el ancho de banda efectivo.
 */
async function tryParallelDownload(url, destination, { maxBytes, timeoutMs }) {
  const connections = downloadConnections();
  if (connections < 2) return null;

  let total = 0;
  let contentType = '';
  try {
    const probe = await httpFetch(url, {
      headers: { ...requestHeaders(url), Range: 'bytes=0-1' },
      redirect: 'follow',
      signal: AbortSignal.timeout(Math.min(20_000, timeoutMs)),
    });
    const ranged = probe.status === 206;
    total = Number((probe.headers.get('content-range') ?? '').match(/\/(\d+)$/)?.[1] ?? 0);
    contentType = probe.headers.get('content-type') ?? '';
    await probe.body?.cancel().catch(() => {});
    if (!ranged || !total) return null;
    if (total > maxBytes) {
      throw new HttpError(413, 'FILE_TOO_LARGE', 'El archivo supera el límite de descarga permitido.');
    }
    if (total < PARALLEL_MIN_BYTES) return null;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const handle = await fs.open(destination, 'w');
    await handle.truncate(total);
    await handle.close();

    const span = Math.ceil(total / connections);
    const tasks = [];
    for (let index = 0; index < connections; index += 1) {
      const start = index * span;
      const end = Math.min(total, start + span) - 1;
      if (start > end) break;
      tasks.push(downloadRange(url, destination, { start, end, signal: controller.signal }));
    }
    await Promise.all(tasks);

    const stats = await fs.stat(destination);
    if (stats.size !== total) return null;
    return { bytes: total, contentType, contentLength: total };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

async function fetchToFile(url, destination, options) {
  const t0 = Date.now();
  const fast = await tryParallelDownload(url, destination, options).catch(() => null);
  if (fast) {
    console.log(
      `[${new Date().toISOString()}] transfer path=parallel chunks=${downloadConnections()} ms=${Date.now() - t0} bytes=${fast.bytes}`,
    );
    return fast;
  }
  const result = await fetchToFileSequential(url, destination, options);
  console.log(
    `[${new Date().toISOString()}] transfer path=sequential ms=${Date.now() - t0} bytes=${result.bytes}`,
  );
  return result;
}

async function fetchToFileSequential(url, destination, { maxBytes, timeoutMs, label }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let received = 0;

  try {
    const response = await fetchWithRetry(url, {
      headers: requestHeaders(url),
      redirect: 'follow',
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new UpstreamError(`${label} respondió HTTP ${response.status}.`, 502);
    }

    assertAudioUrl(response.url || url);

    const declared = Number(response.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new HttpError(413, 'FILE_TOO_LARGE', 'El archivo supera el límite de descarga permitido.');
    }

    if (!response.body) {
      throw new UpstreamError(`${label} no devolvió contenido.`, 502);
    }

    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        received += chunk.length;
        if (received > maxBytes) {
          callback(new HttpError(413, 'FILE_TOO_LARGE', 'El archivo supera el límite de descarga permitido.'));
          return;
        }
        callback(null, chunk);
      },
    });

    await pipeline(
      Readable.fromWeb(response.body),
      limiter,
      createWriteStream(destination),
    );

    return {
      bytes: received,
      contentType: response.headers.get('content-type') ?? '',
      contentLength: Number.isFinite(declared) ? declared : received,
    };
  } catch (error) {
    if (error instanceof HttpError || error instanceof UpstreamError) throw error;
    if (
      error?.name === 'AbortError' ||
      error?.cause?.name === 'ConnectTimeoutError' ||
      error?.cause?.code === 'UND_ERR_CONNECT_TIMEOUT'
    ) {
      throw new UpstreamError(
        'La descarga desde la fuente tardó demasiado. Inténtalo de nuevo.',
        504,
      );
    }
    throw new UpstreamError(
      'No se pudo conectar con el servidor de audio. Inténtalo de nuevo.',
      502,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function probeFile(file) {
  if (!config.ffprobePath) throw toolsUnavailable(['ffprobe']);
  try {
    const { stdout } = await execFileAsync(
      config.ffprobePath,
      [
        '-v',
        'error',
        '-show_entries',
        'format=duration,format_name,bit_rate:stream=codec_name,sample_rate,channels',
        '-of',
        'json',
        file,
      ],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout);
    const format = parsed.format ?? {};
    const stream = Array.isArray(parsed.streams) ? parsed.streams[0] : {};
    return {
      duration: Number(format.duration) || 0,
      formatName: String(format.format_name ?? ''),
      bitRate: Number(format.bit_rate) || 0,
      codec: String(stream.codec_name ?? ''),
      sampleRate: Number(stream.sample_rate) || 0,
      channels: Number(stream.channels) || 0,
    };
  } catch {
    throw new UpstreamError('No se pudo verificar el audio descargado.', 502);
  }
}

async function probeImageSize(file) {
  try {
    const { stdout } = await execFileAsync(
      config.ffprobePath,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'json',
        file,
      ],
      { timeout: 15_000, maxBuffer: 1024 * 1024 },
    );
    const stream = JSON.parse(stdout).streams?.[0] ?? {};
    return {
      width: Number(stream.width) || 0,
      height: Number(stream.height) || 0,
    };
  } catch {
    return { width: 0, height: 0 };
  }
}

async function downloadCover(coverUrl, jobDir) {
  const url = assertCoverUrl(coverUrl);
  const response = await httpFetch(url, {
    headers: requestHeaders(coverUrl),
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    throw new UpstreamError(`La portada respondió HTTP ${response.status}.`, 502);
  }

  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  const extension = COVER_EXT[contentType];
  if (!extension) {
    throw new UpstreamError('La fuente no devolvió una imagen de portada válida.', 502);
  }

  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > config.maxCoverBytes) {
    throw new UpstreamError('La portada es demasiado grande.', 502);
  }

  const filePath = path.join(jobDir, `cover.${extension}`);
  let received = 0;
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      received += chunk.length;
      if (received > config.maxCoverBytes) {
        callback(new UpstreamError('La portada es demasiado grande.', 502));
        return;
      }
      callback(null, chunk);
    },
  });

  await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(filePath));
  return filePath;
}

async function fetchCover(coverUrl, jobDir) {
  let lastError = null;
  for (const candidate of coverCandidates(coverUrl)) {
    try {
      return await downloadCover(candidate, jobDir);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new UpstreamError('No se pudo obtener la portada.', 502);
}

async function transcode({ sourcePath, outputPath, sourceFormat, outputFormat, bitrate, metadata, coverPath }) {
  if (!config.ffmpegPath) throw toolsUnavailable(['ffmpeg']);

  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', sourcePath];
  if (coverPath) args.push('-i', coverPath);

  args.push('-map', '0:a:0');
  if (coverPath) {
    args.push('-map', '1:v:0', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic');
  } else {
    args.push('-vn');
  }

  if (sourceFormat === outputFormat) {
    args.push('-c:a', 'copy');
  } else if (outputFormat === 'flac') {
    args.push('-c:a', 'flac', '-compression_level', '8');
  } else {
    const kbps = Math.min(320, Math.max(96, Number(bitrate) || 320));
    args.push('-c:a', 'libmp3lame', '-b:a', `${kbps}k`);
  }

  if (outputFormat === 'mp3') {
    args.push('-id3v2_version', '3', '-write_id3v1', '1');
  }

  args.push('-map_metadata', '-1');
  for (const [key, value] of Object.entries(metadata)) {
    if (value) args.push('-metadata', `${key}=${value}`);
  }

  if (coverPath) {
    args.push(
      '-metadata:s:v',
      'title=Portada del álbum',
      '-metadata:s:v',
      'comment=Cover (front)',
    );
  }

  args.push(outputPath);

  try {
    await execFileAsync(config.ffmpegPath, args, {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch (error) {
    console.error(
      `[${new Date().toISOString()}] transcode_failed code=${error?.code ?? ''} signal=${error?.signal ?? ''} stderr=${String(error?.stderr ?? '').slice(0, 800)}`,
    );
    if (error?.code === 'ENOENT') throw toolsUnavailable(['ffmpeg']);
    throw new HttpError(
      502,
      'PREPARATION_FAILED',
      'No se pudo preparar el archivo final. Prueba otra calidad.',
    );
  }
}

async function readPrefix(response, maxBytes = 65_536) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;

  try {
    while (received < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - received;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(Buffer.from(slice));
      received += slice.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }

  return Buffer.concat(chunks);
}

async function fetchAudioPrefix(url, maxBytes = 65_536) {
  let response = null;
  for (const range of [null, `bytes=0-${maxBytes - 1}`]) {
    try {
      response = await fetchWithRetry(url, {
        method: 'GET',
        headers: {
          ...requestHeaders(url),
          ...(range ? { Range: range } : {}),
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok || response.status === 206) break;
      await response.body?.cancel().catch(() => {});
      response = null;
    } catch {
      response = null;
    }
  }

  if (!response) {
    throw new UpstreamError('No se pudo comprobar el audio de la fuente.', 502);
  }
  return response;
}

async function measureSource(url, resolved, input) {
  const expected = input.expectedDurationSeconds || resolved.duration || 0;
  const bitrate = Number(input.bitrate) || 0;
  const response = await fetchAudioPrefix(url);
  const contentRange = response.headers.get('content-range');
  const rangeTotal = contentRange?.match(/\/(\d+)$/)?.[1];
  const contentLength = Number(rangeTotal ?? response.headers.get('content-length') ?? 0) || 0;
  const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim();
  const prefix = await readPrefix(response);
  const sniffedFormat = sniffAudioFormat(prefix);
  const declaredFormat = codecToAudioFormat({ codec: resolved.format });
  const actualFormat = sniffedFormat === 'unknown' ? declaredFormat : sniffedFormat;
  const observedKbps = observedBitrateKbps(contentLength, expected);
  const actualBitrate = Math.round(observedKbps) || bitrate;
  const likelyPreview =
    expected > 60 &&
    contentLength > 0 &&
    (actualFormat === 'flac' ? observedKbps < 400 : actualFormat !== 'unknown' && observedKbps < 64);

  const spectrum = actualFormat === 'flac' ? await analyzeRemote(url).catch(() => null) : null;

  return {
    available: true,
    url,
    sourcePlatform: resolved.sourcePlatform ?? input.platform,
    sourceFormat: actualFormat,
    actualFormat,
    actualBitrate,
    formatMismatch:
      actualFormat !== 'unknown' &&
      actualFormat !== input.format &&
      !(input.format === 'mp3' && actualFormat === 'flac'),
    contentType,
    contentLength,
    expectedDurationSeconds: expected,
    likelyPreview,
    spectrum,
    losslessVerified: spectrum ? spectrum.verdict === 'lossless' : false,
    rescued: false,
  };
}

// Una muestra corta puede quedarse por debajo del Nyquist real si la intro es
// tranquila: cuando la medición no da `lossless` se repite con más audio antes
// de descartar la copia.
async function deepenMeasurement(url, medicion) {
  if (!url || !medicion?.spectrum || medicion.losslessVerified || medicion.actualFormat !== 'flac') {
    return medicion;
  }
  const profunda = await analyzeRemote(url, { maxBytes: DEEP_SAMPLE_BYTES }).catch(() => null);
  if (!profunda) return medicion;
  const mejora =
    profunda.verdict === 'lossless' || (profunda.cutoffHz ?? 0) > (medicion.spectrum.cutoffHz ?? 0);
  return mejora
    ? { ...medicion, spectrum: profunda, losslessVerified: profunda.verdict === 'lossless' }
    : medicion;
}

const MAX_COPIAS = 24;
// Muestra ampliada que se usa sólo cuando la primera medición no da `lossless`:
// una intro tranquila puede quedarse por debajo del Nyquist real del archivo.
const DEEP_SAMPLE_BYTES = 24 * 1024 * 1024;
// Por debajo de este porcentaje del Nyquist la muestra ya es prueba razonable de
// recodificación; entre este valor y el listón del 98 % sólo se puede decir que
// la muestra es parcial, porque el corte real se mide con el archivo completo.
const MUESTRA_DUDOSA = 0.94;

function khzLabel(hz) {
  return `${((Number(hz) || 0) / 1000).toFixed(1).replace('.', ',')} kHz`;
}

/**
 * Todas las copias de la pista pedida, en orden de preferencia: primero otras
 * ediciones del mismo catálogo y después el catálogo gemelo, barriendo varias
 * consultas y dos páginas. Es un generador: si la primera copia verifica, no se
 * paga el resto del barrido.
 */
export async function* rescueCandidates(input) {
  const consultas = rescueQueries({ name: input.title, artist: input.artist });
  if (!consultas.length) return;

  const vistas = new Set();
  let emitidas = 0;

  for (const platform of [input.platform, twinPlatform(input.platform)].filter(Boolean)) {
    for (const keyword of consultas) {
      for (const page of [1, 2]) {
        const { list } = await searchTracks({ platform, keyword, page }).catch(() => ({ list: [] }));
        if (!list.length) break;
        const ordenadas = rankTwinCandidates({ name: input.title }, list, {
          expectedDuration: input.expectedDurationSeconds,
          excludeId: platform === input.platform ? input.songid : '',
        });
        for (const track of ordenadas) {
          const clave = `${platform}:${track.id}`;
          if (vistas.has(clave)) continue;
          vistas.add(clave);
          emitidas += 1;
          if (emitidas > MAX_COPIAS) return;
          yield { platform, track };
        }
      }
    }
  }
}

/**
 * Busca la misma pista en todas las copias disponibles hasta dar con una que
 * pase el análisis de espectro. Devuelve la mejor copia verificada que
 * encuentre dentro del presupuesto de tiempo.
 */
export async function findVerifiedTwin(input, { maxAttempts, budgetMs } = {}) {
  const limite = Number(maxAttempts ?? config.rescueAttempts) || 10;
  const presupuesto = Number(budgetMs ?? config.rescueBudgetMs) || 45_000;
  const fin = Date.now() + presupuesto;
  const urls = new Set();
  let intentos = 0;

  for await (const { platform: otra, track: candidata } of rescueCandidates(input)) {
    if (intentos >= limite || Date.now() > fin) break;
    intentos += 1;
    const calidad = chooseQuality(candidata.minfo, 'flac', '2000');
    if (calidad.format !== 'flac') continue;
    try {
      const audio = await resolveAudio({
        platform: otra,
        songid: candidata.id,
        format: calidad.format,
        bitrate: calidad.bitrate,
        time: candidata.time,
        sign: candidata.sign,
        requireLossless: true,
      });
      if (String(audio.format).toLowerCase() !== 'flac') continue;
      const url = assertAudioUrl(audio.url);
      if (urls.has(url)) continue;
      urls.add(url);
      const medicion = await deepenMeasurement(
        url,
        await measureSource(url, audio, { ...input, format: 'flac' }),
      );
      if (medicion.losslessVerified) {
        rememberVerifiedCopy(input, {
          platform: otra,
          songid: String(candidata.id),
          time: candidata.time,
          sign: candidata.sign,
          format: 'flac',
          bitrate: calidad.bitrate,
          cutoffHz: medicion.spectrum?.cutoffHz ?? 0,
        });
        return { medicion, platform: otra, songid: candidata.id, attempts: intentos };
      }
    } catch {
      /* se prueba la siguiente copia */
    }
  }
  return { medicion: null, attempts: intentos };
}

export async function probeSource(input) {
  let lastResult = null;
  let fallo = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const resolved = await resolveAudio({
        ...input,
        requireLossless: String(input.format).toLowerCase() === 'flac',
      });
      lastResult = await measureSource(assertAudioUrl(resolved.url), resolved, input);
    } catch (error) {
      fallo = error;
      break;
    }

    const acceptable =
      lastResult.actualFormat === input.format ||
      lastResult.actualFormat === 'unknown' ||
      (input.format === 'mp3' && lastResult.actualFormat === 'flac');
    if (acceptable || attempt === 2) break;
    await sleep(250);
  }

  const pedidoSinPerdida = String(input.format).toLowerCase() === 'flac';
  const sigueSinVerificar = () =>
    !lastResult || (lastResult.actualFormat === 'flac' && !lastResult.losslessVerified);

  if (pedidoSinPerdida && lastResult?.url) {
    lastResult = await deepenMeasurement(lastResult.url, lastResult);
  }

  // Muestra parcial: el corte medido no llega al listón pero tampoco es prueba
  // de recodificación. Se avisa y se deja que la descarga decida con el archivo
  // completo, en vez de barrer copias y anunciar un rescate que quizá no hace
  // falta.
  const proporcionMuestra =
    lastResult?.spectrum && lastResult.spectrum.limitHz > 0
      ? lastResult.spectrum.cutoffHz / lastResult.spectrum.limitHz
      : 0;
  const muestraDudosa =
    pedidoSinPerdida &&
    !!lastResult?.spectrum &&
    !lastResult.losslessVerified &&
    proporcionMuestra >= MUESTRA_DUDOSA;
  if (muestraDudosa) {
    lastResult = {
      ...lastResult,
      sampled: true,
      spectrum: {
        ...lastResult.spectrum,
        label: `Muestra parcial: ${khzLabel(lastResult.spectrum.cutoffHz)} de ${khzLabel(lastResult.spectrum.limitHz)} posibles en los primeros megabytes. El veredicto definitivo se da al descargar, con el archivo completo.`,
      },
    };
  }

  let copiasProbadas = 0;
  if (config.rescueFlac && pedidoSinPerdida && !muestraDudosa && sigueSinVerificar()) {
    const gemela = await findVerifiedTwin(input).catch(() => null);
    copiasProbadas = gemela?.attempts ?? 0;
    if (gemela?.medicion) {
      return {
        ...gemela.medicion,
        rescued: true,
        rescuedFrom: gemela.platform,
        rescuedSongid: gemela.songid,
        rescueAttempts: gemela.attempts,
        rejectedCutoffHz: lastResult?.spectrum?.cutoffHz ?? null,
      };
    }
  }
  if (lastResult && copiasProbadas) lastResult.rescueAttempts = copiasProbadas;

  if (fallo) throw fallo;
  return lastResult;
}

export async function checkQualities(input) {
  const checks = [];
  for (const quality of input.qualities) {
    try {
      const probe = await probeSource({
        platform: input.platform,
        songid: input.songid,
        format: quality.format,
        bitrate: quality.bitrate,
        time: input.time,
        sign: input.sign,
        title: input.title,
        artist: input.artist,
        expectedDurationSeconds: input.expectedDurationSeconds,
      });
      const { url: _url, ...publicProbe } = probe;
      checks.push({ ...quality, ...publicProbe, error: '' });
    } catch (error) {
      checks.push({
        ...quality,
        available: false,
        sourceFormat: quality.format,
        actualFormat: 'unknown',
        actualBitrate: 0,
        formatMismatch: false,
        contentType: '',
        contentLength: 0,
        expectedDurationSeconds: input.expectedDurationSeconds,
        likelyPreview: false,
        spectrum: null,
        losslessVerified: false,
        error: error instanceof Error ? error.message : 'No se pudo comprobar esta calidad.',
      });
    }
    if (checks.length < input.qualities.length) await sleep(150);
  }

  const rank = (item) => {
    const format = item.actualFormat ?? item.format;
    const bitrate = Number(item.actualBitrate || item.bitrate) || 0;
    if (format === 'flac') return 100_000 + bitrate;
    if (format === 'mp3') return bitrate;
    return 0;
  };
  const full = checks
    .filter(
      (item) =>
        item.available &&
        !item.likelyPreview &&
        !item.formatMismatch &&
        (item.actualFormat ?? item.format) === item.format,
    )
    .sort((a, b) => rank(b) - rank(a));
  // Un FLAC sin espectro completo no se puede entregar: si el catálogo ofrece
  // otra calidad utilizable, se recomienda esa en lugar de una descarga fallida.
  const entregable = (item) =>
    (item.actualFormat ?? item.format) !== 'flac' ||
    !item.spectrum ||
    item.spectrum.verdict === 'lossless';
  const utilizables = full.filter(entregable);
  const verified = utilizables.find((item) => item.losslessVerified) ?? null;
  const recommended = verified ?? utilizables[0] ?? null;

  return {
    qualities: checks,
    recommended: recommended
      ? { format: recommended.format, bitrate: recommended.bitrate }
      : null,
    recommendedVerified: Boolean(verified),
    losslessVerified: Boolean(verified),
    allPreview: checks.length > 0 && checks.every((item) => item.likelyPreview),
  };
}

/**
 * Entrega el audio sin pasar por disco cuando no hay nada que preparar: mismo
 * formato de salida, sin metadatos ni portada y con el FLAC ya verificado. El
 * navegador empieza a recibir bytes mientras el CDN sigue enviando.
 */
export async function streamDirect(input) {
  if (input.embedMetadata || input.embedCover) return null;
  const probe = await probeSource(input);
  if (!probe?.available || !probe.url) return null;
  if (probe.likelyPreview || probe.formatMismatch) return null;
  if (probe.actualFormat !== input.outputFormat) return null;
  if (input.outputFormat === 'flac' && !probe.losslessVerified) return null;
  return {
    url: probe.url,
    size: probe.contentLength,
    mime: AUDIO_MIME[input.outputFormat],
    outputFormat: input.outputFormat,
    sourceFormat: probe.actualFormat,
    actualBitrate: probe.actualBitrate,
    actualDuration: probe.expectedDurationSeconds,
    sourcePlatform: probe.sourcePlatform,
    lossless: probe.spectrum,
    filename: buildFilename(input, input.outputFormat),
    converted: false,
    hasCover: false,
    verified: true,
    direct: true,
  };
}

export function openAudioStream(url) {
  return fetchWithRetry(url, {
    headers: requestHeaders(url),
    redirect: 'follow',
    signal: AbortSignal.timeout(config.downloadTimeoutMs),
  });
}

export function buildFilename(input, outputFormat) {
  const baseName = input.title || 'flacplay-audio';
  const prefix = input.artist && input.artist !== 'Artista no indicado' ? `${input.artist} - ` : '';
  return `${sanitizeFilename(`${prefix}${baseName}`)}.${outputFormat}`;
}

export async function downloadAndPrepare(input, jobDir) {
  assertTools();
  const t0 = Date.now();
  const marks = [];
  const mark = (label) => marks.push(`${label}=${Date.now() - t0}ms`);

  const sourcePath = path.join(jobDir, 'source.bin');
  let resolved = null;
  let transfer = null;
  let actual = 0;
  let actualFormat = 'unknown';
  let sourceProbe = null;

  // Si la comprobación previa ya encontró una copia verificada, se descarga esa
  // misma: lo que anunció el diálogo es lo que llega al archivo.
  const copiaVerificada = recallVerifiedCopy(input);
  const objetivo = (attempt) => {
    if (attempt !== 0 || !copiaVerificada) return input;
    return {
      ...input,
      platform: copiaVerificada.platform,
      songid: copiaVerificada.songid,
      time: copiaVerificada.time ?? input.time,
      sign: copiaVerificada.sign ?? input.sign,
      bitrate: copiaVerificada.bitrate ?? input.bitrate,
    };
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fuente = objetivo(attempt);
      if (fuente !== input) mark('copia-verificada');
      resolved = await resolveAudio({
        ...fuente,
        requireLossless: String(input.format).toLowerCase() === 'flac',
      });
      const sourceUrl = assertAudioUrl(resolved.url);
      transfer = await fetchToFile(sourceUrl, sourcePath, {
        maxBytes: config.maxDownloadBytes,
        timeoutMs: config.downloadTimeoutMs,
        label: 'La fuente de audio',
      });

      mark('descarga');
      const probe = await probeFile(sourcePath);
      const expected = input.expectedDurationSeconds || resolved.duration || 0;
      actual = probe.duration;
      sourceProbe = probe;
      actualFormat = codecToAudioFormat(probe);

      if (actualFormat === 'unknown') {
        throw new HttpError(
          502,
          'UNKNOWN_AUDIO_FORMAT',
          'No se pudo identificar el formato real del audio descargado. No se entrega para evitar un formato falso.',
        );
      }

      if (input.outputFormat === 'flac' && actualFormat !== 'flac') {
        const actualBitrate = probe.bitRate ? Math.round(probe.bitRate / 1000) : 0;
        throw new HttpError(
          422,
          'SOURCE_FORMAT_MISMATCH',
          `La fuente entrega ${audioFormatLabel(actualFormat)}${actualBitrate ? ` ${actualBitrate} kb/s` : ''} en lugar de FLAC. No se convierte a FLAC para no simular audio sin pérdida.`,
          {
            actualFormat,
            actualBitrate,
            requestedFormat: input.outputFormat,
            contentLength: transfer.contentLength,
            codec: probe.codec,
          },
        );
      }

      if (expected > 0 && actual > 0) {
        const short = actual <= 45 && expected > 60;
        const proportionallyShort = actual < expected * 0.8 && expected - actual > 15;
        if (short || proportionallyShort) {
          throw new PreviewOnlyError(
            `La fuente sólo entregó una vista previa de ${Math.round(actual)} s frente a los ${Math.round(expected)} s anunciados. No se guardó un archivo incompleto.`,
            {
              actualDuration: Math.round(actual),
              expectedDuration: Math.round(expected),
              contentLength: transfer.contentLength,
            },
          );
        }
      }

      break;
    } catch (error) {
      const retryable =
        error instanceof PreviewOnlyError ||
        (error instanceof HttpError &&
          error.code === 'SOURCE_FORMAT_MISMATCH' &&
          input.outputFormat === 'flac') ||
        (error instanceof UpstreamError && (error.status === 502 || error.status === 504));
      if (!retryable || attempt === 2) throw error;
      await fs.rm(sourcePath, { force: true });
      await sleep(600);
    }
  }

  if (!resolved || !transfer) {
    throw new UpstreamError('No se pudo obtener el audio de la fuente.', 502);
  }

  mark('sondeo');
  const sourceFormat = actualFormat;
  const outputFormat = input.outputFormat;
  const needsConversion = sourceFormat !== outputFormat;

  let lossless = null;
  let integrity = null;
  let rescue = null;
  let rescueTried = false;
  if (outputFormat === 'flac') {
    lossless = await analyzeFile(sourcePath);
    let entrega = evaluateFlacDelivery(lossless);
    let intentos = 0;
    if (!entrega.deliverable && config.rescueFlac) {
      if (copiaVerificada) forgetVerifiedCopy(input);
      const rechazo = { cutoffHz: lossless.cutoffHz, limitHz: lossless.limitHz };
      rescueTried = true;
      const finRescate = Date.now() + (Number(config.rescueBudgetMs) || 45_000);
      for await (const { platform: otra, track: candidata } of rescueCandidates(input)) {
        if (intentos >= config.rescueAttempts || Date.now() > finRescate) break;
        intentos += 1;
        const calidad = chooseQuality(candidata.minfo, 'flac', '2000');
        if (calidad.format !== 'flac') continue;
        try {
          const gemelo = await resolveAudio({
            platform: otra,
            songid: candidata.id,
            format: calidad.format,
            bitrate: calidad.bitrate,
            time: candidata.time,
            sign: candidata.sign,
            requireLossless: true,
          });
          if (String(gemelo.format).toLowerCase() !== 'flac') continue;
          const gemeloUrl = assertAudioUrl(gemelo.url);
          // Muestra remota antes de bajar la copia completa: descartar una
          // candidata cuesta unos megabytes en vez de 30.
          const muestra = await deepenMeasurement(
            gemeloUrl,
            await measureSource(gemeloUrl, gemelo, {
              ...input,
              platform: otra,
              format: 'flac',
              bitrate: calidad.bitrate,
            }),
          );
          // Sólo se descarta lo que la muestra condena con claridad; en la banda
          // de duda se baja el archivo y decide el análisis completo, que es el
          // que manda.
          const proporcionMuestra =
            muestra.spectrum && muestra.spectrum.limitHz > 0
              ? muestra.spectrum.cutoffHz / muestra.spectrum.limitHz
              : 0;
          if (!muestra.losslessVerified && proporcionMuestra < MUESTRA_DUDOSA) continue;
          const gemeloTransfer = await fetchToFile(gemeloUrl, sourcePath, {
            maxBytes: config.maxDownloadBytes,
            timeoutMs: config.downloadTimeoutMs,
            label: 'La copia equivalente',
          });
          const gemeloProbe = await probeFile(sourcePath);
          if (codecToAudioFormat(gemeloProbe) !== 'flac') continue;
          const gemeloLossless = await analyzeFile(sourcePath);
          if (!evaluateFlacDelivery(gemeloLossless).deliverable) continue;

          resolved = gemelo;
          transfer = gemeloTransfer;
          actual = gemeloProbe.duration;
          sourceProbe = gemeloProbe;
          lossless = gemeloLossless;
          entrega = evaluateFlacDelivery(gemeloLossless);
          rescue = { from: otra, songid: String(candidata.id), rejectedCutoffHz: rechazo.cutoffHz ?? 0 };
          rememberVerifiedCopy(input, {
            platform: otra,
            songid: String(candidata.id),
            time: candidata.time,
            sign: candidata.sign,
            format: 'flac',
            bitrate: calidad.bitrate,
            cutoffHz: gemeloLossless.cutoffHz ?? 0,
          });
          mark('rescate');
          console.log(
            `[${new Date().toISOString()}] flac_rescue platform=${otra} songid=${candidata.id} rejected_cutoff=${rechazo.cutoffHz} accepted_cutoff=${gemeloLossless.cutoffHz}`,
          );
          break;
        } catch (error) {
          console.warn(`[flac_rescue] fallo con ${otra}/${candidata.id}: ${error.message}`);
        }
      }
    }
    if (!entrega.deliverable) {
      throw new HttpError(
        422,
        entrega.code,
        rescueTried
          ? `${entrega.message} Se revisaron ${intentos} copias de la misma pista en los dos catálogos y ninguna alcanza el límite del formato; la misma canción sí está disponible en MP3 320.`
          : entrega.message,
        { ...entrega.details, alternativesChecked: rescueTried, copiesTried: intentos },
      );
    }
    // La verificación de integridad decodifica el archivo entero: se lanza ya y
    // se espera al final, en paralelo con la portada y la preparación.
    integrity = verifyFlacIntegrity(sourcePath);
  }
  const wantsCover = input.embedMetadata && input.embedCover && Boolean(input.coverUrl);
  const needsWork = needsConversion || input.embedMetadata || wantsCover;

  let outputPath = sourcePath;
  let coverPath = '';
  let coverSize = { width: 0, height: 0 };

  mark('verificacion');
  if (wantsCover) {
    try {
      coverPath = await fetchCover(input.coverUrl, jobDir);
      coverSize = await probeImageSize(coverPath);
    } catch {
      coverPath = '';
    }
  }

  if (needsWork) {
    outputPath = path.join(jobDir, `output.${outputFormat}`);
    await transcode({
      sourcePath,
      outputPath,
      sourceFormat,
      outputFormat,
      bitrate: input.bitrate,
      coverPath,
      metadata: input.embedMetadata
        ? {
            title: input.title,
            artist: input.artist,
            album: input.album,
            comment: 'Preparado con FLAC Play',
          }
        : {},
    });
  }

  mark('preparacion');
  const finalProbe = await probeFile(outputPath);
  const finalFormat = codecToAudioFormat(finalProbe);
  if (finalFormat !== outputFormat) {
    throw new HttpError(
      502,
      'OUTPUT_FORMAT_MISMATCH',
      `El archivo preparado no es ${audioFormatLabel(outputFormat)} real. No se entrega para evitar un formato falso.`,
      {
        expected: outputFormat,
        actual: finalFormat,
        codec: finalProbe.codec,
      },
    );
  }

  if (outputFormat === 'flac' && outputPath !== sourcePath) {
    const preparado = await analyzeFile(outputPath);
    // La prueba dura: el PCM del archivo entregado tiene que ser idéntico al del
    // origen. Cualquier remuestreo, cambio de profundidad o recodificación con
    // pérdida cambia la huella y se rechaza aquí.
    const [huellaOrigen, huellaSalida] = await Promise.all([
      audioDigest(sourcePath),
      audioDigest(outputPath),
    ]);
    const bitexact = huellaOrigen && huellaSalida ? huellaOrigen === huellaSalida : null;
    if (lossless) lossless.bitexact = bitexact;
    const entregaFinal = evaluateFlacDelivery(preparado, { bitexact });
    if (!entregaFinal.deliverable) {
      throw new HttpError(
        422,
        entregaFinal.code,
        `El archivo preparado no es FLAC sin pérdida: ${entregaFinal.message}`,
        entregaFinal.details,
      );
    }
  }

  if (integrity) {
    const integro = await integrity;
    if (lossless) lossless.integrityOk = integro;
    if (!integro) {
      throw new HttpError(
        422,
        'LOSSLESS_INTEGRITY_FAILED',
        'El archivo FLAC no supera la comprobación de integridad (la firma MD5 del audio no coincide). No se entrega.',
        { integrityOk: false },
      );
    }
  }

  if (outputFormat === 'flac' && lossless && lossless.bitexact === undefined) {
    lossless.bitexact = true;
  }

  const stats = await fs.stat(outputPath);
  if (!stats.size) {
    throw new HttpError(502, 'EMPTY_FILE', 'El archivo preparado quedó vacío. Prueba otra calidad.');
  }

  const filename = buildFilename(input, outputFormat);

  console.log(
    `[${new Date().toISOString()}] download_ready ${marks.join(' ')} total=${Date.now() - t0}ms size=${stats.size} work=${needsWork ? 1 : 0}`,
  );
  return {
    path: outputPath,
    filename,
    mime: AUDIO_MIME[outputFormat],
    size: stats.size,
    actualDuration: actual,
    sourceFormat,
    sourceCodec: sourceProbe?.codec ?? '',
    actualBitrate: Math.round((finalProbe.bitRate || sourceProbe?.bitRate || 0) / 1000),
    requestedFormat: input.format,
    outputFormat,
    sourcePlatform: resolved.sourcePlatform ?? input.platform,
    sourceUrl: resolved.url ?? '',
    rescued: Boolean(rescue),
    rescuedFrom: rescue?.from ?? '',
    converted: needsConversion,
    hasCover: Boolean(coverPath),
    coverWidth: coverSize.width,
    coverHeight: coverSize.height,
    verified: true,
    lossless,
  };
}
