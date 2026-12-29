import { useId, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useMessageAlias } from '../hooks/useMessageAlias'
import type { TxRecord } from '../types/tx'
import { xecSendDestinationError } from '../utils/ecashAddress'
import TonalliMessageText from './TonalliMessageText'
import './TonalliMessages.css'

const directionLabel = {
  sent: 'Enviado',
  received: 'Recibido',
  self: 'Para mí',
  unknown: 'Sin identificar',
  service: 'Servicio'
}
const timeFormat = new Intl.DateTimeFormat('es-MX', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
})

function MessageTime({ timestamp }: { timestamp: number | null }) {
  if (!timestamp) return null
  const date = new Date(timestamp * 1000)
  return Number.isFinite(date.getTime())
    ? <time dateTime={date.toISOString()}>{timeFormat.format(date)}</time>
    : null
}

function groupMessages(records: TxRecord[]) {
  const threads = new Map<string, TxRecord[]>()
  const seen = new Set<string>()
  // Chronik returns newest first. Keep that order for equal timestamps.
  const sorted = [...records].sort((a, b) => (b.timestamp ?? 0) - (a.timestamp ?? 0))
  for (const record of sorted) {
    if (record.opReturnApp !== 'tonalli' || !record.opReturnMessage ||
        record.direction === 'service' || seen.has(record.txid)) continue
    seen.add(record.txid)
    // Never group by a shortened address or by a name returned from a lookup.
    const key = record.peerAddress ?? 'tx:' + record.txid
    const thread = threads.get(key)
    if (thread) thread.push(record)
    else threads.set(key, [record])
  }
  return [...threads.entries()]
}

function replyPath(peer: string, record: TxRecord) {
  const params = new URLSearchParams({ to: peer, replyTo: record.txid })
  if (record.direction === 'received') {
    const chars = Array.from(record.opReturnMessage?.trim() ?? '')
    if (chars.length) {
      const excerpt = chars.slice(0, 40).join('').trimEnd() + (chars.length > 40 ? '…' : '')
      params.set('msg', 're: ' + excerpt)
    }
  }
  return '/send-xec?' + params.toString()
}

function Conversation({ messages, initiallyOpen }: { messages: TxRecord[]; initiallyOpen: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  const [attempt, setAttempt] = useState(0)
  const [copyStatus, setCopyStatus] = useState('')
  const panelId = useId()
  const latest = messages[0]
  const peer = latest.peerAddress
  const isSelf = latest.direction === 'self'
  const { alias, loading } = useMessageAlias(isSelf ? undefined : peer, attempt > 0, attempt)
  const short = peer ? peer.slice(0, 11) + '…' + peer.slice(-8) : 'Contacto desconocido'
  const name = isSelf ? 'Mi dirección' : alias || short
  const canReply = !!peer && !isSelf && !xecSendDestinationError(peer)

  async function copyAddress() {
    if (!peer) return
    try {
      await navigator.clipboard.writeText(peer)
      setCopyStatus('Dirección copiada')
    } catch {
      setCopyStatus('Selecciona la dirección para copiarla.')
    }
  }

  return (
    <article className="tm-thread">
      <button type="button" className="tm-summary" aria-expanded={open} aria-controls={panelId}
        onClick={() => setOpen(!open)}>
        <span className="tm-identity" aria-hidden="true">{alias ? alias.slice(0, 2) : peer?.slice(-2) ?? '?'}</span>
        <span className="tm-contact">
          <strong>{name}</strong>
          <span className="tm-preview">
            {directionLabel[latest.direction]} · <bdi>{latest.opReturnMessage}</bdi>
          </span>
        </span>
        <span className="tm-count" aria-label={messages.length + (messages.length === 1 ? ' mensaje' : ' mensajes')}>
          {messages.length}
        </span>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 20 20" fill="none">
          <path d="m4 7 6 6 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </button>
      <div id={panelId} hidden={!open}>
        {open && <>
          {peer ? (
            <div className="tm-details">
              <code>{peer}</code>
              <div className="tm-tools">
                <button type="button" onClick={copyAddress}>Copiar dirección</button>
                {!isSelf && !alias && !loading && (
                  <button type="button" onClick={() => setAttempt(n => n + 1)}>
                    {attempt ? 'Reintentar búsqueda' : 'Buscar alias .xec'}
                  </button>
                )}
                <span role="status">{copyStatus}</span>
              </div>
              {!isSelf && !alias && (
                <small role="status">
                  {attempt > 0
                    ? loading ? 'Buscando alias…' : 'Sin alias confirmado. Se conserva la dirección.'
                    : 'Buscar un alias consulta el historial público de esta dirección y el registro .xec.'}
                </small>
              )}
              {!isSelf && !canReply && <small>Esta dirección no admite respuestas desde Enviar XEC.</small>}
            </div>
          ) : (
            <p className="tm-details">No se pudo determinar el otro participante. Revisa la transacción en Xolos Explorer.</p>
          )}
          <ol className="tm-transcript">
            {[...messages].reverse().map(record => (
              <li className={'tm-message tm-' + record.direction} key={record.txid}>
                <div className="tm-meta">
                  <strong>{directionLabel[record.direction]}</strong>
                  <MessageTime timestamp={record.timestamp} />
                </div>
                <p dir="auto"><TonalliMessageText text={record.opReturnMessage!} /></p>
                <div className="tm-tools">
                  <a href={'https://explorer.xolosarmy.xyz/tx/' + record.txid} target="_blank"
                    rel="noopener noreferrer" title={record.txid} aria-label={'Ver transacción en Xolos Explorer ' + record.txid}>
                    TX {record.txid.slice(0, 8)} ↗
                  </a>
                  {canReply && (record.direction === 'received' || record.direction === 'sent') && (
                    <Link to={replyPath(peer, record)}>{record.direction === 'sent' ? 'Escribir de nuevo' : 'Responder'}</Link>
                  )}
                </div>
              </li>
            ))}
          </ol>
        </>}
      </div>
    </article>
  )
}

type Props = {
  records: TxRecord[]
  loading: boolean
  error: string | null
  hasMore: boolean
  onLoadMore: () => void
}

export default function TonalliMessages({ records, loading, error, hasMore, onLoadMore }: Props) {
  const threads = useMemo(() => groupMessages(records), [records])
  return (
    <section className="card tm-inbox" aria-labelledby="tm-title">
      <div className="tm-heading">
        <div>
          <p className="eyebrow">Historial reciente</p>
          <h2 id="tm-title">Tonalli Messages</h2>
        </div>
        <Link className="cta outline small" to="/send-xec">Nuevo mensaje</Link>
      </div>
      <p className="tm-note">Los mensajes y las respuestas son públicos en eCash.</p>
      {error && <div className="error" role="alert">{error}</div>}
      {threads.map(([key, messages], index) => (
        <Conversation key={key} messages={messages} initiallyOpen={index === 0} />
      ))}
      {!threads.length && !error && (
        <p className="muted">{loading ? 'Cargando mensajes…' : 'No hay mensajes en las transacciones consultadas.'}</p>
      )}
      {hasMore && <button type="button" className="cta ghost small tm-older"
        onClick={onLoadMore} disabled={loading}>Buscar mensajes anteriores</button>}
    </section>
  )
}
