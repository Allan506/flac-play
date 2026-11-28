// Copia verificada de una pista, compartida entre la comprobación previa y la
// descarga. Evita que el diálogo anuncie una edición rescatada y la descarga
// elija otra (o ninguna) al resolver de nuevo por su cuenta.

const TTL_MS = 30 * 60 * 1000;
const MAXIMO = 400;

const copias = new Map();

/** Identidad de la petición del usuario: plataforma, pista y duración anunciada. */
export function copyKey(input) {
  const duracion = Math.round(Number(input?.expectedDurationSeconds) || 0);
  return `${input?.platform ?? ''}:${input?.songid ?? ''}:${duracion}`;
}

/** Guarda la copia que pasó el análisis, con la marca de tiempo del hallazgo. */
export function rememberVerifiedCopy(input, copia) {
  const clave = copyKey(input);
  if (!input?.songid || !copia?.songid) return;
  copias.delete(clave);
  copias.set(clave, { ...copia, at: Date.now() });
  while (copias.size > MAXIMO) {
    const sobrante = copias.keys().next().value;
    if (sobrante === undefined) break;
    copias.delete(sobrante);
  }
}

/** Devuelve la copia verificada vigente o null si caducó o no existe. */
export function recallVerifiedCopy(input, ahora = Date.now()) {
  const clave = copyKey(input);
  const copia = copias.get(clave);
  if (!copia) return null;
  if (ahora - copia.at > TTL_MS) {
    copias.delete(clave);
    return null;
  }
  return copia;
}

/** Olvida la copia guardada cuando al descargarla ya no se sostiene el veredicto. */
export function forgetVerifiedCopy(input) {
  copias.delete(copyKey(input));
}

export function clearVerifiedCopies() {
  copias.clear();
}

export const VERIFIED_TTL_MS = TTL_MS;
