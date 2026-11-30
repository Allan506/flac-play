const EXPOSED_HEADERS = [
  'Content-Disposition',
  'X-Request-Id',
  'X-FLACPlay-Requested-Format',
  'X-FLACPlay-Output-Format',
  'X-FLACPlay-Source-Format',
  'X-FLACPlay-Source-Codec',
  'X-FLACPlay-Actual-Bitrate',
  'X-FLACPlay-Verified',
  'X-FLACPlay-Cover',
  'X-FLACPlay-Cover-Resolution',
  'X-FLACPlay-Lossless-Verdict',
  'X-FLACPlay-Lossless-Label',
  'X-FLACPlay-Lossless-Cutoff-Hz',
  'X-FLACPlay-Lossless-Limit-Hz',
  'X-FLACPlay-Lossless-Integrity',
  'X-FLACPlay-Lossless-Bits',
  'X-FLACPlay-Lossless-Sample-Rate',
  'X-FLACPlay-Lossless-Bitexact',
].join(', ');

export function parseCorsOrigins(raw) {
  return String(raw ?? '')
    .split(',')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// `https://*.flac-play.pages.dev` cubre los previews de Cloudflare Pages sin abrir
// el resto de pages.dev; sin `*` la comparación es exacta.
function originMatches(origin, allowed) {
  if (!allowed.includes('*')) return allowed === origin;
  const pattern = allowed.split('*').map(escapeRegExp).join('[^.]+(?:\\.[^.]+)*');
  return new RegExp(`^${pattern}$`).test(origin);
}

export function corsHeaders(origin, allowedOrigins = []) {
  if (!origin) return null;
  const allowAll = allowedOrigins.length === 0;
  const clean = origin.replace(/\/+$/, '');
  if (!allowAll && !allowedOrigins.some((allowed) => originMatches(clean, allowed))) return null;
  return {
    'Access-Control-Allow-Origin': allowAll ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Download-Token',
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    'Access-Control-Max-Age': '600',
  };
}
