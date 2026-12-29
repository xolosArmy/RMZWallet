import type { FormEvent } from 'react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useWallet } from '../context/useWallet'
import TopBar from '../components/TopBar'
import AliasResolutionStatus from '../components/AliasResolutionStatus'
import { TONALLI_SERVICE_FEE_XEC, XEC_SATS_PER_XEC, XEC_TONALLI_TREASURY_ADDRESS } from '../config/xecFees'
import { useAliasResolution } from '../hooks/useAliasResolution'
import { rememberMessageAlias } from '../hooks/useMessageAlias'
import { toXecAlias } from '../utils/alias'
import { xecSendDestinationError } from '../utils/ecashAddress'
import { inspectTonalliMessage, MAX_TONALLI_MESSAGE_BYTES } from '../utils/opReturn'

type SendXecPrefill = {
  destination: string
  message: string
  replyToTxid: string | null
}

const parseSendXecPrefill = (search: string): SendXecPrefill => {
  const params = new URLSearchParams(search)
  const to = params.get('to')
  const msg = params.get('msg')
  const replyTo = params.get('replyTo')
  return {
    destination: to ? to.trim() : '',
    message: msg ?? '',
    replyToTxid: replyTo ? replyTo.trim() : null
  }
}

type SendXecFormProps = {
  initialDestination: string
  initialMessage: string
  initialReplyToTxid: string | null
}

type FeeEstimate = {
  request: { amountInSats: number; message: string; attempt: number }
  quote?: { networkFeeSats: number; totalCostSats: number }
  error?: string
}

function SendXECForm({ initialDestination, initialMessage, initialReplyToTxid }: SendXecFormProps) {
  const { sendXEC, estimateXecSend, initialized, backupVerified, loading, error, balance } = useWallet()
  const [destination, setDestination] = useState(initialDestination)
  const [amount, setAmount] = useState<number>(0)
  const [message, setMessage] = useState(initialMessage)
  const [txid, setTxid] = useState<string | null>(null)
  const [replyToTxid] = useState<string | null>(initialReplyToTxid)
  const [localError, setLocalError] = useState<string | null>(null)
  const [estimate, setEstimate] = useState<FeeEstimate | null>(null)
  const [attempt, setAttempt] = useState(0)
  const aliasResolution = useAliasResolution(destination)
  // A debounced lookup can still expose the previous recipient as confirmed.
  const resolvedAlias = aliasResolution.alias ? toXecAlias(aliasResolution.alias) : null
  const matchesDestination = aliasResolution.inputType === 'alias'
    ? resolvedAlias !== null && resolvedAlias === toXecAlias(destination)
    : aliasResolution.inputType === 'ecash-address' && aliasResolution.resolvedAddress === destination.trim()
  const destinationAddress = aliasResolution.status === 'confirmed' && matchesDestination
    ? aliasResolution.resolvedAddress
    : null

  const { aliasRecord } = aliasResolution
  useEffect(() => {
    if (destinationAddress && aliasRecord?.address === destinationAddress &&
        resolvedAlias && toXecAlias(aliasRecord.alias) === resolvedAlias) {
      rememberMessageAlias(aliasRecord)
    }
  }, [aliasRecord, destinationAddress, resolvedAlias])

  const destinationError = destinationAddress ? xecSendDestinationError(destinationAddress) : null
  const amountInSats = Math.round(amount * XEC_SATS_PER_XEC)
  const { byteLength, error: messageError } = inspectTonalliMessage(message)
  const request = useMemo(
    () => initialized && backupVerified && amountInSats > 0 && !messageError
      ? { amountInSats, message, attempt }
      : null,
    [initialized, backupVerified, amountInSats, message, messageError, attempt]
  )
  // A quote is usable only for the exact request still on screen.
  const currentEstimate = estimate?.request === request ? estimate : null
  const quote = currentEstimate?.quote
  const formatXecFromSats = (sats: number) => (sats / XEC_SATS_PER_XEC).toFixed(2)
  const formatXecValue = (xec: number) => xec.toFixed(2)
  const shortenedCommission = `${XEC_TONALLI_TREASURY_ADDRESS.slice(0, 12)}...${XEC_TONALLI_TREASURY_ADDRESS.slice(-6)}`
  const canSubmit =
    initialized &&
    backupVerified &&
    !loading &&
    Boolean(quote) &&
    !destinationError && Boolean(destinationAddress)

  useEffect(() => {
    if (!request) return
    let cancelled = false
    const timeout = window.setTimeout(() => {
      cancelled = true
      setEstimate({ request, error: 'Se agotó el tiempo para calcular la tarifa de red.' })
    }, 15000)
    const runEstimate = async () => {
      try {
        const quote = await estimateXecSend(request.amountInSats, request.message)
        if (!cancelled) setEstimate({ request, quote })
      } catch (err) {
        if (cancelled) return
        const error = err instanceof Error && err.message ? err.message : 'No se pudo calcular la tarifa.'
        setEstimate({ request, error })
      } finally {
        window.clearTimeout(timeout)
      }
    }

    void runEstimate()
    return () => {
      window.clearTimeout(timeout)
      cancelled = true
    }
  }, [estimateXecSend, request])

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault()
    if (destinationError || messageError || !quote || loading) return
    setLocalError(null)
    setTxid(null)

    if (!initialized || !backupVerified) {
      setLocalError('Debes completar el onboarding y el respaldo de tu frase semilla antes de poder enviar XEC.')
      return
    }

    if (!destinationAddress) {
      setLocalError(aliasResolution.errorMessage || 'El destinatario debe resolverse antes de enviar.')
      return
    }

    if (!amount || amount <= 0) {
      setLocalError('Ingresa un monto válido mayor a cero.')
      return
    }

    if (amountInSats <= 0) {
      setLocalError('El monto en XEC es demasiado pequeño.')
      return
    }

    if (!balance) {
      setLocalError('No pudimos cargar tu saldo de XEC. Intenta de nuevo.')
      return
    }

    const totalToCheck = quote.totalCostSats
    const totalToCheckBig = BigInt(Math.round(totalToCheck))
    if (totalToCheckBig > balance.xec) {
      setLocalError(
        `Saldo insuficiente. Se requieren ${formatXecFromSats(totalToCheck)} XEC incluyendo tarifa de red y servicio.`
      )
      return
    }

    try {
      const tx = await sendXEC(destinationAddress, amountInSats, message)
      setTxid(tx)
    } catch (err) {
      setLocalError((err as Error).message)
    }
  }

  return (
    <div className="page">
      <TopBar />
      <header className="section-header">
        <div>
          <p className="eyebrow">Enviar</p>
          <h1 className="section-title">XEC hacia otra dirección</h1>
          <p className="muted">Verifica dirección, monto, memo OP_RETURN y comisiones antes de firmar el envío de eCash (XEC).</p>
        </div>
      </header>

      {!initialized ? (
        <div className="error">
          Para calcular la tarifa y enviar XEC, <Link to="/onboarding/unlock">desbloquea tu wallet</Link> o{' '}
          <Link to="/onboarding">configúrala</Link>.
        </div>
      ) : !backupVerified && (
        <div className="error">
          Debes completar el onboarding y el respaldo de tu frase semilla antes de poder enviar XEC.
        </div>
      )}

      <form className="card" onSubmit={handleSubmit}>
        {replyToTxid && (
          <div className="muted">
            Respondiendo a: <span className="address-box">{replyToTxid}</span>
          </div>
        )}
        <label htmlFor="destination">Destino (ecash:... o alias .xec)</label>
        <input
          id="destination"
          value={destination}
          onChange={(e) => setDestination(e.target.value)}
          placeholder="ecash:... o xolosarmy.xec"
        />
        {destinationError
          ? <div className="error" role="alert">{destinationError}</div>
          : (aliasResolution.status !== 'confirmed' || matchesDestination) && (
            <AliasResolutionStatus resolution={aliasResolution} />
          )}

        <label htmlFor="amount">Monto XEC</label>
        <input
          id="amount"
          type="number"
          min={0}
          step="0.01"
          value={amount}
          onChange={(e) => setAmount(Number(e.target.value))}
          placeholder="Ej. 10"
        />

        <label htmlFor="opreturn-message">Mensaje público OP_RETURN</label>
        <textarea
          id="opreturn-message"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          aria-invalid={Boolean(messageError)}
          aria-describedby="message-bytes message-public"
          aria-errormessage={messageError ? 'message-error' : undefined}
          placeholder="(opcional) Mensaje público OP_RETURN"
          rows={3}
        />
        <span id="message-bytes" className="muted" aria-live="polite">
          {byteLength} / {MAX_TONALLI_MESSAGE_BYTES} bytes UTF-8
        </span>
        {messageError && <div id="message-error" className="error" role="alert">{messageError}</div>}
        <p id="message-public" className="muted">Este mensaje será público y quedará grabado en la blockchain de eCash.</p>

        <div className="fee-breakdown">
          <div>
            <span>Monto a enviar</span>
            <strong>{amountInSats > 0 ? `${formatXecFromSats(amountInSats)} XEC` : '—'}</strong>
          </div>
          <div>
            <span>Tarifa de red (dinámica)</span>
            <strong aria-live="polite">
              {quote ? `${formatXecFromSats(quote.networkFeeSats)} XEC` : request && !currentEstimate ? 'Calculando…' : '—'}
            </strong>
          </div>
          <div>
            <span>Tarifa de servicio Tonalli (fija)</span>
            <strong>{formatXecValue(TONALLI_SERVICE_FEE_XEC)} XEC</strong>
          </div>
          <div className="muted">
            Tesorería Tonalli: <span className="address-box">{shortenedCommission}</span>
          </div>
          <div className="total-line">
            <span>Total a deducir</span>
            <strong>{quote ? `${formatXecFromSats(quote.totalCostSats)} XEC` : '—'}</strong>
          </div>
          <p className="muted note">
            La tarifa de red se calcula en tiempo real y la tarifa Tonalli es fija. Se enviarán salidas a destinatario y
            tesorería Tonalli.
          </p>
        </div>

        {currentEstimate?.error && (
          <div className="error" role="alert">
            {currentEstimate.error}
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>Reintentar estimación</button>
          </div>
        )}
        <div className="actions">
          <button className="cta" type="submit" disabled={!canSubmit}>
            Enviar
          </button>
        </div>

        {(localError || error) && <div className="error">{localError || error}</div>}
        {txid && (
          <div className="success">
            <p className="success-title">Transaction successful!</p>
            <p className="success-hash">
              Hash:
              <a
                href={`https://explorer.xolosarmy.xyz/tx/${txid}`}
                target="_blank"
                rel="noopener noreferrer"
                className="success-link"
              >
                {txid}
              </a>
            </p>
          </div>
        )}
      </form>
    </div>
  )
}

function SendXEC() {
  const location = useLocation()
  const prefill = useMemo(() => parseSendXecPrefill(location.search), [location.search])
  return (
    <SendXECForm
      key={location.search}
      initialDestination={prefill.destination}
      initialMessage={prefill.message}
      initialReplyToTxid={prefill.replyToTxid}
    />
  )
}

export default SendXEC
