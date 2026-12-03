import { useMemo } from 'react'
import {
  CASHTAB_MANUAL_UI_CHAR_LIMIT,
  inspectMessageForConsent,
  type ConsentSnapshot
} from '../../features/signVerify'

type SignConsentModalProps = {
  open: boolean
  snapshot: ConsentSnapshot | null
  busy: boolean
  onConfirm: () => void
  onCancel: () => void
}

export default function SignConsentModal({
  open,
  snapshot,
  busy,
  onConfirm,
  onCancel
}: SignConsentModalProps) {
  const inspection = useMemo(
    () => (snapshot ? inspectMessageForConsent(snapshot.rawMessage) : null),
    [snapshot]
  )

  if (!open || !snapshot || !inspection) return null

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="sign-consent-title"
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(6, 10, 18, 0.78)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        zIndex: 80
      }}
    >
      <div
        className="card"
        style={{
          maxWidth: 620,
          width: '100%',
          maxHeight: '90vh',
          overflowY: 'auto',
          textAlign: 'left'
        }}
      >
        <p className="eyebrow">Confirmación explícita de firma</p>
        <h2 id="sign-consent-title">Revisar mensaje antes de firmar</h2>
        <p className="muted">
          Verifica la identidad firmante y los bytes exactos del mensaje. Esta autorización es de un solo uso.
        </p>

        <div style={{ marginTop: 12, display: 'grid', gap: 6, fontSize: '0.9rem' }}>
          <div>
            <strong>Dirección (receive/0):</strong>{' '}
            <code style={{ wordBreak: 'break-all' }}>{snapshot.expectedAddress}</code>
          </div>
          <div>
            <strong>Llave pública:</strong>{' '}
            <code style={{ wordBreak: 'break-all' }}>{snapshot.expectedPublicKey}</code>
          </div>
          <div>
            <strong>Perfil / Ruta:</strong>{' '}
            <code>{snapshot.expectedProfileId}</code> ({snapshot.expectedHdPath})
          </div>
          <div>
            <strong>Tamaño exacto:</strong> {snapshot.messageByteLength} bytes UTF-8
          </div>
          <div>
            <strong>SHA-256 (bytes exactos):</strong>{' '}
            <code style={{ wordBreak: 'break-all' }}>{snapshot.messageSha256Hex}</code>
          </div>
        </div>

        {snapshot.rawMessage.length > CASHTAB_MANUAL_UI_CHAR_LIMIT && (
          <div className="warning" role="note" style={{ marginTop: 12 }}>
            Este mensaje supera {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres ({snapshot.rawMessage.length}).
            La firma sigue siendo criptográficamente estándar con <code>ecash-lib</code>, pero Cashtab Web UI
            limita la entrada manual a {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres.
          </div>
        )}

        {inspection.warningFlags.length > 0 && (
          <div
            className="warning"
            role="alert"
            data-testid="consent-visual-warnings"
            style={{ marginTop: 12 }}
          >
            <strong>Advertencias de representación visual:</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
              {inspection.warningFlags.map((flag) => (
                <li key={flag}>{flag}</li>
              ))}
            </ul>
          </div>
        )}

        <div style={{ marginTop: 12 }}>
          <strong>Inspección inequívoca de caracteres (solo lectura, no altera los bytes firmados):</strong>
          <div
            data-testid="consent-inspected-message"
            style={{
              marginTop: 6,
              padding: 10,
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.16)',
              background: 'rgba(0,0,0,0.28)',
              fontFamily: 'monospace',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              maxHeight: 220,
              overflowY: 'auto'
            }}
          >
            {inspection.tokens.map((token, idx) => {
              if (token.kind === 'text') {
                return <span key={idx}>{token.raw}</span>
              }
              const badgeColor =
                token.kind === 'bidi'
                  ? '#ff6b6b'
                  : token.kind === 'invisible' || token.kind === 'control'
                    ? '#f59f00'
                    : '#74c0fc'
              return (
                <span
                  key={idx}
                  data-token-kind={token.kind}
                  title={token.codePointHex ?? token.label}
                  style={{
                    display: 'inline-block',
                    padding: '0 4px',
                    margin: '0 1px',
                    borderRadius: 4,
                    border: `1px solid ${badgeColor}`,
                    color: badgeColor,
                    fontSize: '0.8em'
                  }}
                >
                  {token.label}
                </span>
              )
            })}
          </div>
        </div>

        <div className="actions" style={{ marginTop: 16 }}>
          <button
            className="cta"
            type="button"
            disabled={busy}
            onClick={onConfirm}
            data-testid="confirm-sign-button"
          >
            {busy ? 'Firmando y autoverificando…' : 'Confirmar y firmar'}
          </button>
          <button
            className="cta ghost"
            type="button"
            disabled={busy}
            onClick={onCancel}
            data-testid="cancel-sign-button"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  )
}
