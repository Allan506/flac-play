import type { AppConfig } from '../types';
import { Modal } from './Modal';
import { LockIcon, SettingsIcon, SparkIcon } from './Icons';

export interface Preferences {
  reducedMotion: boolean;
  autoplayNext: boolean;
  saveHistory: boolean;
  strictLossless: boolean;
}

interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  preferences: Preferences;
  onChange: (preferences: Preferences) => void;
  onClearHistory: () => void;
  historyCount: number;
  config: AppConfig | null;
  downloadToken: string;
  onDownloadTokenChange: (token: string) => void;
}

export function SettingsModal({
  open,
  onClose,
  preferences,
  onChange,
  onClearHistory,
  historyCount,
  config,
  downloadToken,
  onDownloadTokenChange,
}: SettingsModalProps) {
  const patch = (next: Partial<Preferences>) => onChange({ ...preferences, ...next });

  return (
    <Modal
      open={open}
      onClose={onClose}
      overline="FLAC PLAY · AJUSTES"
      title="A tu manera"
      description="Estas preferencias se guardan en este navegador y se aplican la próxima vez que abras FLAC Play."
      className="settings-modal"
      footer={
        <div className="modal-footer-row">
          <span className="modal-footer-note">v{config?.version ?? '2.0.0'} · sin cuenta · sin cookies de seguimiento</span>
          <div className="modal-footer-actions">
            <button
              type="button"
              className="secondary-button"
              onClick={() =>
                onChange({
                  reducedMotion: false,
                  autoplayNext: true,
                  saveHistory: true,
                  strictLossless: false,
                })
              }
            >
              Restablecer
            </button>
            <button type="button" className="primary-button" onClick={onClose}>
              Listo
            </button>
          </div>
        </div>
      }
    >
      <div className="settings-list">
        <label className="settings-row">
          <span className="settings-icon">
            <SparkIcon size={17} />
          </span>
          <span className="settings-copy">
            <strong>Reducir movimiento</strong>
            <small>Desactiva animaciones y desplazamientos suaves.</small>
          </span>
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={preferences.reducedMotion}
              onChange={(event) => patch({ reducedMotion: event.target.checked })}
            />
            <span aria-hidden="true" />
          </span>
        </label>

        <label className="settings-row">
          <span className="settings-icon">
            <SettingsIcon size={17} />
          </span>
          <span className="settings-copy">
            <strong>Reproducir la siguiente pista</strong>
            <small>Continúa con la cola cuando termina una vista previa.</small>
          </span>
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={preferences.autoplayNext}
              onChange={(event) => patch({ autoplayNext: event.target.checked })}
            />
            <span aria-hidden="true" />
          </span>
        </label>

        <label className="settings-row">
          <span className="settings-icon">
            <LockIcon size={17} />
          </span>
          <span className="settings-copy">
            <strong>Solo FLAC verificado</strong>
            <small>
              Reproduce y descarga únicamente FLAC con espectro completo comprobado. Kuwo y NetEase
              entregan FLAC real o se rechaza la pista.
            </small>
          </span>
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={preferences.strictLossless}
              onChange={(event) => patch({ strictLossless: event.target.checked })}
            />
            <span aria-hidden="true" />
          </span>
        </label>

        <label className="settings-row">
          <span className="settings-icon">
            <SparkIcon size={17} />
          </span>
          <span className="settings-copy">
            <strong>Guardar búsquedas recientes</strong>
            <small>Hasta 8 búsquedas en este dispositivo, sin enviarlas a ningún servidor.</small>
          </span>
          <span className="switch">
            <input
              type="checkbox"
              role="switch"
              checked={preferences.saveHistory}
              onChange={(event) => patch({ saveHistory: event.target.checked })}
            />
            <span aria-hidden="true" />
          </span>
        </label>
      </div>

      <div className="settings-extra">
        <div>
          <strong>Historial local</strong>
          <p>
            {historyCount > 0
              ? `${historyCount} ${historyCount === 1 ? 'búsqueda guardada' : 'búsquedas guardadas'} en este navegador.`
              : 'Todavía no hay búsquedas guardadas.'}
          </p>
        </div>
        <button type="button" className="text-button" onClick={onClearHistory} disabled={historyCount === 0}>
          Borrar historial
        </button>
      </div>

      {config?.downloadProtected ? (
        <div className="settings-token">
          <div>
            <strong>Clave de descarga</strong>
            <p>Esta instalación pide una clave para descargar. Se guarda solo en este navegador.</p>
          </div>
          <input
            type="password"
            value={downloadToken}
            placeholder="Clave"
            autoComplete="off"
            spellCheck={false}
            aria-label="Clave de descarga"
            onChange={(event) => onDownloadTokenChange(event.target.value)}
          />
        </div>
      ) : null}

      <div className="settings-about">
        <strong>Acerca de FLAC Play</strong>
        <p>
          Un buscador independiente que compara lo que publican Kuwo y NetEase, los dos catálogos
          que entregan FLAC sin pérdida. No aloja audio: las vistas previas y las descargas dependen
          de lo que cada fuente permita.
        </p>
        <p className="settings-about-meta">
          {config?.catalogs.length ?? 2} catálogos · {config?.pageSize ?? 20} resultados por página ·
          versión {config?.version ?? '2.0.0'}
          {config?.downloadDailyLimit ? ` · ${config.downloadDailyLimit} descargas/día por red` : ''}
        </p>
      </div>
    </Modal>
  );
}
