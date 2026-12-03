import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import TopBar from '../components/TopBar'
import SignConsentModal from '../components/signVerify/SignConsentModal'
import {
  CASHTAB_MANUAL_UI_CHAR_LIMIT,
  MAX_MESSAGE_UTF8_BYTES,
  MAX_RECEIPT_JSON_UTF8_BYTES,
  createConsentHandle,
  decodePortableReceiptJsonBytes,
  decodeRawMessageUtf8Bytes,
  executeConsentedSign,
  parseStrictPortableReceipt,
  validateRawMessage,
  verifyEcashSignedMessage,
  verifyPortableReceiptJson,
  type ConsentedSignSuccess,
  type MessageVerificationResult,
  type OneShotConsentHandle,
  type PortableReceiptVerificationResult,
  type PortableSignedMessageReceipt
} from '../features/signVerify'
import {
  xolosWalletService,
  type WalletSigningSessionSnapshot
} from '../services/XolosWalletService'

type ActiveTab = 'sign' | 'verify'
type VerifyMode = 'receipt' | 'manual'

export default function SignVerify() {
  // Deliberately ignore all URL query/hash parameters (zero prefill, zero auto-sign).
  const [session, setSession] = useState<WalletSigningSessionSnapshot>(() =>
    xolosWalletService.getSigningSessionSnapshot()
  )
  const [activeTab, setActiveTab] = useState<ActiveTab>(() =>
    xolosWalletService.getSigningSessionSnapshot().isUnlocked ? 'sign' : 'verify'
  )

  // Monotonic local view generation incremented on unmount or session boundary change.
  const viewGenerationRef = useRef<number>(1)
  // Monotonic request tokens to invalidate stale async file loads & verification calls (FIX-02).
  const verificationRequestIdRef = useRef<number>(0)
  const signFileRequestIdRef = useRef<number>(0)

  // Sign tab state
  const [signMessageInput, setSignMessageInput] = useState<string>('')
  const [signRawFileMessage, setSignRawFileMessage] = useState<string | null>(null)
  const [signRawFileName, setSignRawFileName] = useState<string | null>(null)
  const [signError, setSignError] = useState<string | null>(null)
  const [signingBusy, setSigningBusy] = useState<boolean>(false)
  const [consentHandle, setConsentHandle] = useState<OneShotConsentHandle | null>(null)
  const [signedResult, setSignedResult] = useState<ConsentedSignSuccess | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null)

  // Verify tab state (100% offline, zero network calls)
  const [verifyMode, setVerifyMode] = useState<VerifyMode>('receipt')
  const [receiptJsonInput, setReceiptJsonInput] = useState<string>('')
  const [loadedReceipt, setLoadedReceipt] = useState<PortableSignedMessageReceipt | null>(null)
  const [loadedReceiptName, setLoadedReceiptName] = useState<string | null>(null)
  const [receiptVerifyResult, setReceiptVerifyResult] =
    useState<PortableReceiptVerificationResult | null>(null)

  const [manualAddress, setManualAddress] = useState<string>('')
  const [manualPublicKey, setManualPublicKey] = useState<string>('')
  const [manualMessageInput, setManualMessageInput] = useState<string>('')
  const [manualRawFileMessage, setManualRawFileMessage] = useState<string | null>(null)
  const [manualRawFileName, setManualRawFileName] = useState<string | null>(null)
  const [manualSignature, setManualSignature] = useState<string>('')
  const [manualVerifyResult, setManualVerifyResult] =
    useState<MessageVerificationResult | null>(null)

  // P1-05: Immediately wipe all signed outputs, previews, and open consents on session/identity change.
  const clearSigningArtifacts = useCallback(() => {
    setSignedResult(null)
    setConsentHandle(null)
    setCopyFeedback(null)
  }, [])

  // FIX-02: Immediately invalidate any displayed verification result & in-flight verification requests.
  const invalidateVerificationResults = useCallback(() => {
    verificationRequestIdRef.current += 1
    setReceiptVerifyResult(null)
    setManualVerifyResult(null)
  }, [])

  // Track canonical XolosWalletService sessionEpoch and identity transitions (P1-01, P1-05).
  const prevIdentityKeyRef = useRef<string>(
    `${session.sessionEpoch}:${session.isUnlocked}:${session.accountId ?? ''}:${session.profileId}`
  )

  useEffect(() => {
    const syncFromService = () => {
      const next = xolosWalletService.getSigningSessionSnapshot()
      const nextKey = `${next.sessionEpoch}:${next.isUnlocked}:${next.accountId ?? ''}:${next.profileId}`
      if (nextKey !== prevIdentityKeyRef.current) {
        prevIdentityKeyRef.current = nextKey
        viewGenerationRef.current += 1
        clearSigningArtifacts()
        setSignError(null)
      }
      setSession(next)
    }

    const unsubscribe = xolosWalletService.subscribeSessionEpoch(syncFromService)
    syncFromService()

    return () => {
      unsubscribe()
      viewGenerationRef.current += 1
      verificationRequestIdRef.current += 1
      signFileRequestIdRef.current += 1
    }
  }, [clearSigningArtifacts])

  const effectiveSignMessage = signRawFileMessage ?? signMessageInput
  const effectiveManualMessage = manualRawFileMessage ?? manualMessageInput

  const signMessageValidation = useMemo(() => {
    if (effectiveSignMessage.length === 0) return null
    return validateRawMessage(effectiveSignMessage)
  }, [effectiveSignMessage])

  const handleTabChange = (nextTab: ActiveTab) => {
    if (nextTab !== activeTab) {
      invalidateVerificationResults()
      setActiveTab(nextTab)
    }
  }

  const handleVerifyModeChange = (nextMode: VerifyMode) => {
    if (nextMode !== verifyMode) {
      invalidateVerificationResults()
      setVerifyMode(nextMode)
    }
  }

  const handleSignFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const reqId = (signFileRequestIdRef.current += 1)
    setSignError(null)
    clearSigningArtifacts()
    if (file.size > MAX_MESSAGE_UTF8_BYTES) {
      setSignError(`MALFORMED_INPUT: MESSAGE_TOO_LARGE (máximo ${MAX_MESSAGE_UTF8_BYTES} bytes).`)
      return
    }
    try {
      const buffer = await file.arrayBuffer()
      if (signFileRequestIdRef.current !== reqId) return
      // FIX-01: Preserve leading UTF-8 BOM (0xEF 0xBB 0xBF -> U+FEFF) on raw message files.
      const exactText = decodeRawMessageUtf8Bytes(buffer)
      const check = validateRawMessage(exactText)
      if (!check.ok) {
        setSignError(`${check.code}: ${check.reason}`)
        return
      }
      setSignRawFileMessage(exactText)
      setSignRawFileName(file.name)
    } catch {
      if (signFileRequestIdRef.current !== reqId) return
      setSignError('MALFORMED_INPUT: INVALID_UNICODE (el archivo no es UTF-8 válido).')
    }
  }

  const handleOpenConsent = () => {
    setSignError(null)
    setCopyFeedback(null)
    const live = xolosWalletService.getSigningSessionSnapshot()
    setSession(live)
    const created = createConsentHandle({
      rawMessage: effectiveSignMessage,
      sessionSnapshot: live,
      viewGeneration: viewGenerationRef.current
    })
    if (!created.ok) {
      setSignError(`${created.code}: ${created.reason}`)
      return
    }
    setConsentHandle(created.handle)
  }

  const handleCancelConsent = () => {
    setConsentHandle(null)
  }

  const handleConfirmConsent = async () => {
    if (!consentHandle) return
    const activeHandle = consentHandle
    setSigningBusy(true)
    setSignError(null)
    setCopyFeedback(null)

    try {
      const result = await executeConsentedSign({
        handle: activeHandle,
        getLiveSnapshot: () => xolosWalletService.getSigningSessionSnapshot(),
        getViewGeneration: () => viewGenerationRef.current,
        signMessage: (rawMessage) => xolosWalletService.signMessage(rawMessage)
      })

      setConsentHandle(null)
      if (!result.ok) {
        setSignedResult(null)
        setSignError(`${result.code}: ${result.reason}`)
        return
      }

      // P1-04: Re-check session synchronously right before storing output for display
      const liveNow = xolosWalletService.getSigningSessionSnapshot()
      if (
        !liveNow.isReady ||
        !liveNow.isUnlocked ||
        liveNow.sessionEpoch !== result.capturedEpoch ||
        liveNow.accountId !== result.capturedAccountId
      ) {
        setSignedResult(null)
        setSignError('SIGN_DISCARDED_STALE_SESSION: La sesión cambió antes de mostrar el resultado.')
        return
      }

      setSignedResult(result)
    } finally {
      setSigningBusy(false)
    }
  }

  // P1-04: Verify session is still active and unchanged before copying or exporting
  const assertSignedResultStillFresh = (): ConsentedSignSuccess | null => {
    if (!signedResult) return null
    const live = xolosWalletService.getSigningSessionSnapshot()
    if (
      !live.isReady ||
      !live.isUnlocked ||
      live.sessionEpoch !== signedResult.capturedEpoch ||
      live.accountId !== signedResult.capturedAccountId
    ) {
      clearSigningArtifacts()
      setSignError('SIGN_DISCARDED_STALE_SESSION: La sesión cambió; resultado descartado.')
      return null
    }
    return signedResult
  }

  const handleCopyText = async (label: string, getText: (res: ConsentedSignSuccess) => string) => {
    const fresh = assertSignedResultStillFresh()
    if (!fresh) return
    try {
      await navigator.clipboard.writeText(getText(fresh))
      setCopyFeedback(`${label} copiado al portapapeles.`)
    } catch {
      setCopyFeedback(`No se pudo copiar ${label.toLowerCase()} automáticamente.`)
    }
  }

  const handleDownloadReceipt = () => {
    const fresh = assertSignedResultStillFresh()
    if (!fresh) return
    const blob = new Blob([fresh.receiptJson], { type: 'application/json;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `tonalli-signed-message-${fresh.messageSha256Hex.slice(0, 12)}.json`
    link.click()
    URL.revokeObjectURL(url)
  }

  // Verify tab handlers (100% offline, exact bytes preserved in immutable state)
  const runReceiptVerification = (
    rawJson: string,
    sourceFileName: string | null,
    reqId: number
  ) => {
    const parsed = parseStrictPortableReceipt(rawJson)
    if (verificationRequestIdRef.current !== reqId) return
    if (!parsed.ok) {
      setLoadedReceipt(null)
      setLoadedReceiptName(sourceFileName)
      setReceiptVerifyResult(parsed)
      return
    }
    const verified = verifyPortableReceiptJson(rawJson)
    if (verificationRequestIdRef.current !== reqId) return
    setLoadedReceipt(parsed.value)
    setLoadedReceiptName(sourceFileName)
    setReceiptVerifyResult(verified)
  }

  const handleVerifyReceiptJson = (rawJson: string, sourceFileName: string | null = null) => {
    const reqId = (verificationRequestIdRef.current += 1)
    runReceiptVerification(rawJson, sourceFileName, reqId)
  }

  const handleReceiptFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    // FIX-02: Invalidate any prior result immediately and tag this async load with a monotonic token.
    const reqId = (verificationRequestIdRef.current += 1)
    setReceiptVerifyResult(null)
    setLoadedReceipt(null)
    setLoadedReceiptName(null)

    if (file.size > MAX_RECEIPT_JSON_UTF8_BYTES) {
      setLoadedReceiptName(file.name)
      setReceiptVerifyResult(
        Object.freeze({
          ok: false,
          code: 'MALFORMED_INPUT: RECEIPT_TOO_LARGE',
          reason: `El comprobante excede el límite de ${MAX_RECEIPT_JSON_UTF8_BYTES} bytes.`
        })
      )
      return
    }
    try {
      const buffer = await file.arrayBuffer()
      if (verificationRequestIdRef.current !== reqId) return
      // FIX-01: Decode Portable Receipt JSON strictly per RFC 8259 (separate from raw message decoder).
      const rawJson = decodePortableReceiptJsonBytes(buffer)
      setReceiptJsonInput('')
      runReceiptVerification(rawJson, file.name, reqId)
    } catch {
      if (verificationRequestIdRef.current !== reqId) return
      setLoadedReceipt(null)
      setLoadedReceiptName(file.name)
      setReceiptVerifyResult(
        Object.freeze({
          ok: false,
          code: 'MALFORMED_INPUT: INVALID_UNICODE',
          reason: 'El archivo JSON no es UTF-8 válido.'
        })
      )
    }
  }

  const handleClearReceiptFile = () => {
    invalidateVerificationResults()
    setLoadedReceipt(null)
    setLoadedReceiptName(null)
    setReceiptJsonInput('')
  }

  const handleManualMessageFileUpload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    // FIX-02: Invalidate stale verification result immediately and guard against async races.
    const reqId = (verificationRequestIdRef.current += 1)
    setManualVerifyResult(null)

    if (file.size > MAX_MESSAGE_UTF8_BYTES) {
      setManualVerifyResult(
        Object.freeze({
          ok: false,
          code: 'MALFORMED_INPUT: MESSAGE_TOO_LARGE',
          reason: `El archivo excede el límite de ${MAX_MESSAGE_UTF8_BYTES} bytes.`
        })
      )
      return
    }
    try {
      const buffer = await file.arrayBuffer()
      if (verificationRequestIdRef.current !== reqId) return
      // FIX-01: Preserve leading UTF-8 BOM (0xEF 0xBB 0xBF -> U+FEFF) on raw message files.
      const exactText = decodeRawMessageUtf8Bytes(buffer)
      setManualRawFileMessage(exactText)
      setManualRawFileName(file.name)
    } catch {
      if (verificationRequestIdRef.current !== reqId) return
      setManualVerifyResult(
        Object.freeze({
          ok: false,
          code: 'MALFORMED_INPUT: INVALID_UNICODE',
          reason: 'El archivo de mensaje no es UTF-8 válido.'
        })
      )
    }
  }

  const handleVerifyManual = () => {
    const reqId = (verificationRequestIdRef.current += 1)
    const result = verifyEcashSignedMessage({
      address: manualAddress,
      message: effectiveManualMessage,
      signature: manualSignature,
      expectedPublicKey: manualPublicKey.length > 0 ? manualPublicKey : undefined
    })
    if (verificationRequestIdRef.current !== reqId) return
    setManualVerifyResult(result)
  }

  return (
    <div className="page">
      <TopBar />
      <header className="section-header section-header--stacked">
        <div>
          <p className="eyebrow">Autenticación criptográfica</p>
          <h1 className="section-title">Firmar y verificar mensajes</h1>
          <p className="muted">
            Firma mensajes con tu identidad canónica eCash (<code>receive/0</code>) o verifica firmas y
            comprobantes portables <code>TW-MSG-V1</code> completamente offline.
          </p>
        </div>
      </header>

      <div className="actions" role="tablist" aria-label="Modo de firma y verificación">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'sign'}
          className={`cta ${activeTab === 'sign' ? '' : 'ghost'}`}
          onClick={() => handleTabChange('sign')}
          data-testid="tab-sign"
        >
          Firmar mensaje
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'verify'}
          className={`cta ${activeTab === 'verify' ? '' : 'ghost'}`}
          onClick={() => handleTabChange('verify')}
          data-testid="tab-verify"
        >
          Verificar (Offline)
        </button>
      </div>

      {activeTab === 'sign' && (
        <section className="card" aria-label="Firmar mensaje">
          <h2>Firmar mensaje con tu wallet</h2>

          {!session.isUnlocked ? (
            <div className="warning" data-testid="sign-wallet-locked">
              La wallet está bloqueada o sin inicializar. Desbloquéala para firmar mensajes. Puedes usar la
              pestaña <strong>Verificar (Offline)</strong> sin desbloquear la wallet y con 0 XEC.
            </div>
          ) : (
            <>
              <div style={{ marginBottom: 12, fontSize: '0.9rem' }}>
                <div>
                  <strong>Dirección firmante (receive/0):</strong>{' '}
                  <code data-testid="signer-address" style={{ wordBreak: 'break-all' }}>
                    {session.address}
                  </code>
                </div>
                <div>
                  <strong>Perfil activo:</strong> <code>{session.profileId}</code> ({session.hdPath})
                </div>
              </div>

              {signRawFileMessage !== null ? (
                <div style={{ marginBottom: 12 }}>
                  <p className="muted">
                    Archivo cargado (bytes exactos inmutables): <strong>{signRawFileName}</strong>
                  </p>
                  <pre
                    data-testid="sign-immutable-file-preview"
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: 'rgba(0,0,0,0.25)',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word',
                      maxHeight: 180,
                      overflowY: 'auto'
                    }}
                  >
                    {signRawFileMessage}
                  </pre>
                  <button
                    type="button"
                    className="cta ghost"
                    onClick={() => {
                      signFileRequestIdRef.current += 1
                      setSignRawFileMessage(null)
                      setSignRawFileName(null)
                      clearSigningArtifacts()
                    }}
                  >
                    Quitar archivo y usar editor de texto
                  </button>
                </div>
              ) : (
                <div style={{ marginBottom: 12 }}>
                  <label htmlFor="sign-message-input">Mensaje exacto a firmar</label>
                  <textarea
                    id="sign-message-input"
                    data-testid="sign-message-input"
                    rows={5}
                    value={signMessageInput}
                    onChange={(e) => {
                      setSignMessageInput(e.target.value)
                      setSignError(null)
                    }}
                    placeholder="Escribe el mensaje exacto..."
                    style={{ width: '100%', marginTop: 6 }}
                  />
                </div>
              )}

              <div style={{ marginBottom: 12 }}>
                <label htmlFor="sign-file-upload" className="muted">
                  O cargar archivo UTF-8 exacto (preserva BOM / CRLF / bytes exactos):
                </label>{' '}
                <input
                  id="sign-file-upload"
                  data-testid="sign-file-upload"
                  type="file"
                  onChange={(e) => void handleSignFileUpload(e)}
                />
              </div>

              {effectiveSignMessage.length > CASHTAB_MANUAL_UI_CHAR_LIMIT && (
                <div className="warning" role="note" data-testid="cashtab-200-notice" style={{ marginBottom: 12 }}>
                  Nota: El mensaje tiene {effectiveSignMessage.length} caracteres (más de{' '}
                  {CASHTAB_MANUAL_UI_CHAR_LIMIT}). La firma sigue siendo criptográficamente estándar con{' '}
                  <code>ecash-lib</code>, aunque Cashtab Web UI limita la entrada manual a{' '}
                  {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres.
                </div>
              )}

              {signMessageValidation && !signMessageValidation.ok && (
                <div className="error" style={{ marginBottom: 12 }}>
                  {signMessageValidation.code}: {signMessageValidation.reason}
                </div>
              )}

              {signError && (
                <div className="error" role="alert" data-testid="sign-error" style={{ marginBottom: 12 }}>
                  {signError}
                </div>
              )}

              <div className="actions">
                <button
                  type="button"
                  className="cta"
                  disabled={signingBusy || effectiveSignMessage.length === 0}
                  onClick={handleOpenConsent}
                  data-testid="open-sign-consent-button"
                >
                  Revisar y firmar mensaje
                </button>
              </div>

              {signedResult && (
                <div
                  className="card"
                  data-testid="signed-result-panel"
                  style={{ marginTop: 16, border: '1px solid rgba(82, 196, 26, 0.45)' }}
                >
                  <h3>Firma verificada localmente (Self-Verify OK)</h3>
                  <div style={{ marginTop: 8 }}>
                    <strong>Firma Base64 (65 bytes):</strong>
                    <pre
                      data-testid="signed-signature-output"
                      style={{ wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}
                    >
                      {signedResult.signature}
                    </pre>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <strong>Comprobante Portable (TW-MSG-V1):</strong>
                    <pre
                      data-testid="signed-receipt-output"
                      style={{
                        wordBreak: 'break-all',
                        whiteSpace: 'pre-wrap',
                        maxHeight: 220,
                        overflowY: 'auto'
                      }}
                    >
                      {signedResult.receiptJson}
                    </pre>
                  </div>
                  <div className="actions" style={{ marginTop: 12 }}>
                    <button
                      type="button"
                      className="cta outline"
                      onClick={() => void handleCopyText('Firma', (res) => res.signature)}
                    >
                      Copiar firma
                    </button>
                    <button
                      type="button"
                      className="cta outline"
                      onClick={() => void handleCopyText('Comprobante JSON', (res) => res.receiptJson)}
                    >
                      Copiar JSON TW-MSG-V1
                    </button>
                    <button type="button" className="cta ghost" onClick={handleDownloadReceipt}>
                      Descargar JSON
                    </button>
                  </div>
                  {copyFeedback && <p className="muted" style={{ marginTop: 8 }}>{copyFeedback}</p>}
                </div>
              )}
            </>
          )}
        </section>
      )}

      {activeTab === 'verify' && (
        <section className="card" aria-label="Verificar mensaje offline">
          <h2>Verificar mensaje (100% offline)</h2>
          <p className="muted">
            Funciona con 0 XEC, sin conexión a red y con la wallet bloqueada o sin inicializar.
          </p>

          <div className="warning" role="note" data-testid="verify-authority-disclaimer" style={{ marginTop: 10, marginBottom: 14 }}>
            <strong>Aviso de alcance criptográfico:</strong> Una verificación válida prueba únicamente que el
            mensaje fue firmado por quien controla la llave privada de esa dirección eCash.{' '}
            <strong>No otorga autoridad organizacional ni protección contra repetición (replay).</strong>
          </div>

          <div className="actions" style={{ marginBottom: 14 }}>
            <button
              type="button"
              className={`cta ${verifyMode === 'receipt' ? '' : 'ghost'}`}
              onClick={() => handleVerifyModeChange('receipt')}
              data-testid="verify-mode-receipt"
            >
              Comprobante Portable (TW-MSG-V1)
            </button>
            <button
              type="button"
              className={`cta ${verifyMode === 'manual' ? '' : 'ghost'}`}
              onClick={() => handleVerifyModeChange('manual')}
              data-testid="verify-mode-manual"
            >
              Verificación manual
            </button>
          </div>

          {verifyMode === 'receipt' && (
            <div>
              <div style={{ marginBottom: 10 }}>
                <label htmlFor="receipt-file-upload">Cargar archivo JSON TW-MSG-V1:</label>{' '}
                <input
                  id="receipt-file-upload"
                  data-testid="receipt-file-upload"
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleReceiptFileUpload(e)}
                />
              </div>

              <label htmlFor="receipt-json-input">O pegar JSON TW-MSG-V1:</label>
              <textarea
                id="receipt-json-input"
                data-testid="receipt-json-input"
                rows={7}
                value={receiptJsonInput}
                onChange={(e) => {
                  invalidateVerificationResults()
                  setLoadedReceipt(null)
                  setLoadedReceiptName(null)
                  setReceiptJsonInput(e.target.value)
                }}
                placeholder='{"format":"tonalli-signed-message","version":"1.0",...}'
                style={{ width: '100%', marginTop: 6 }}
              />

              <div className="actions" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="cta"
                  onClick={() => handleVerifyReceiptJson(receiptJsonInput, null)}
                  data-testid="verify-receipt-button"
                >
                  Verificar comprobante
                </button>
                {(loadedReceipt || receiptJsonInput.length > 0) && (
                  <button
                    type="button"
                    className="cta ghost"
                    onClick={handleClearReceiptFile}
                    data-testid="clear-receipt-button"
                  >
                    Limpiar
                  </button>
                )}
              </div>

              {loadedReceipt && (
                <div style={{ marginTop: 12 }}>
                  <p className="muted">
                    Mensaje exacto cargado desde comprobante{loadedReceiptName ? ` (${loadedReceiptName})` : ''} (inmutable):
                  </p>
                  <pre
                    data-testid="verify-receipt-immutable-message"
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: 'rgba(0,0,0,0.25)',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word'
                    }}
                  >
                    {loadedReceipt.message}
                  </pre>
                  {loadedReceipt.message.length > CASHTAB_MANUAL_UI_CHAR_LIMIT && (
                    <div className="warning" role="note" style={{ marginTop: 8 }}>
                      El mensaje del comprobante supera {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres; sigue siendo
                      criptográficamente estándar con <code>ecash-lib</code>, mientras Cashtab Web UI limita la
                      entrada manual a {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres.
                    </div>
                  )}
                </div>
              )}

              {receiptVerifyResult && (
                <div
                  className={receiptVerifyResult.ok ? 'success' : 'error'}
                  role="status"
                  data-testid="receipt-verify-result"
                  style={{ marginTop: 12 }}
                >
                  {receiptVerifyResult.ok ? (
                    <div>
                      <strong>VALID_SIGNATURE</strong> — Firma verificada criptográficamente (VÁLIDA).
                      <div>Dirección: <code>{receiptVerifyResult.receipt.address}</code></div>
                      <div>Llave pública recuperada: <code>{receiptVerifyResult.recoveredPublicKey}</code></div>
                      <div>SHA-256 mensaje: <code>{receiptVerifyResult.messageSha256Hex}</code> ({receiptVerifyResult.messageByteLength} bytes)</div>
                    </div>
                  ) : (
                    <div>
                      <strong>INVÁLIDA</strong> — {receiptVerifyResult.code}: {receiptVerifyResult.reason}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {verifyMode === 'manual' && (
            <div>
              <div style={{ marginBottom: 10 }}>
                <label htmlFor="manual-address-input">Dirección eCash (P2PKH `ecash:q...`):</label>
                <input
                  id="manual-address-input"
                  data-testid="manual-address-input"
                  type="text"
                  value={manualAddress}
                  onChange={(e) => {
                    invalidateVerificationResults()
                    setManualAddress(e.target.value)
                  }}
                  placeholder="ecash:q..."
                  style={{ width: '100%', marginTop: 4 }}
                />
              </div>

              <div style={{ marginBottom: 10 }}>
                <label htmlFor="manual-pubkey-input">Llave pública comprimida (opcional, 66 hex 02/03):</label>
                <input
                  id="manual-pubkey-input"
                  data-testid="manual-pubkey-input"
                  type="text"
                  value={manualPublicKey}
                  onChange={(e) => {
                    invalidateVerificationResults()
                    setManualPublicKey(e.target.value)
                  }}
                  placeholder="02... / 03..."
                  style={{ width: '100%', marginTop: 4 }}
                />
              </div>

              {manualRawFileMessage !== null ? (
                <div style={{ marginBottom: 10 }}>
                  <p className="muted">
                    Mensaje exacto cargado desde archivo ({manualRawFileName}, inmutable):
                  </p>
                  <pre
                    data-testid="manual-immutable-file-message"
                    style={{
                      padding: 10,
                      borderRadius: 8,
                      background: 'rgba(0,0,0,0.25)',
                      whiteSpace: 'pre-wrap',
                      wordBreak: 'break-word'
                    }}
                  >
                    {manualRawFileMessage}
                  </pre>
                  <button
                    type="button"
                    className="cta ghost"
                    onClick={() => {
                      invalidateVerificationResults()
                      setManualRawFileMessage(null)
                      setManualRawFileName(null)
                    }}
                  >
                    Quitar archivo y escribir mensaje
                  </button>
                </div>
              ) : (
                <div style={{ marginBottom: 10 }}>
                  <label htmlFor="manual-message-input">Mensaje exacto:</label>
                  <textarea
                    id="manual-message-input"
                    data-testid="manual-message-input"
                    rows={4}
                    value={manualMessageInput}
                    onChange={(e) => {
                      invalidateVerificationResults()
                      setManualMessageInput(e.target.value)
                    }}
                    placeholder="Mensaje exacto a verificar..."
                    style={{ width: '100%', marginTop: 4 }}
                  />
                </div>
              )}

              <div style={{ marginBottom: 10 }}>
                <label htmlFor="manual-file-upload" className="muted">
                  O cargar archivo UTF-8 exacto (preserva BOM / CRLF):
                </label>{' '}
                <input
                  id="manual-file-upload"
                  data-testid="manual-file-upload"
                  type="file"
                  onChange={(e) => void handleManualMessageFileUpload(e)}
                />
              </div>

              {effectiveManualMessage.length > CASHTAB_MANUAL_UI_CHAR_LIMIT && (
                <div className="warning" role="note" style={{ marginBottom: 10 }}>
                  El mensaje supera {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres; las firmas siguen siendo
                  criptográficamente estándar con <code>ecash-lib</code>, mientras Cashtab Web UI limita la
                  entrada manual a {CASHTAB_MANUAL_UI_CHAR_LIMIT} caracteres.
                </div>
              )}

              <div style={{ marginBottom: 10 }}>
                <label htmlFor="manual-signature-input">Firma Base64 (65 bytes):</label>
                <input
                  id="manual-signature-input"
                  data-testid="manual-signature-input"
                  type="text"
                  value={manualSignature}
                  onChange={(e) => {
                    invalidateVerificationResults()
                    setManualSignature(e.target.value)
                  }}
                  placeholder="Base64..."
                  style={{ width: '100%', marginTop: 4 }}
                />
              </div>

              <div className="actions">
                <button
                  type="button"
                  className="cta"
                  onClick={handleVerifyManual}
                  data-testid="verify-manual-button"
                >
                  Verificar firma
                </button>
              </div>

              {manualVerifyResult && (
                <div
                  className={manualVerifyResult.ok ? 'success' : 'error'}
                  role="status"
                  data-testid="manual-verify-result"
                  style={{ marginTop: 12 }}
                >
                  {manualVerifyResult.ok ? (
                    <div>
                      <strong>VALID_SIGNATURE</strong> — Firma verificada criptográficamente (VÁLIDA).
                      <div>Dirección: <code>{manualVerifyResult.address}</code></div>
                      <div>Llave pública recuperada: <code>{manualVerifyResult.recoveredPublicKey}</code></div>
                      <div>SHA-256 mensaje: <code>{manualVerifyResult.messageSha256Hex}</code> ({manualVerifyResult.messageByteLength} bytes)</div>
                    </div>
                  ) : (
                    <div>
                      <strong>INVÁLIDA</strong> — {manualVerifyResult.code}: {manualVerifyResult.reason}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <SignConsentModal
        open={consentHandle !== null}
        snapshot={consentHandle?.snapshot ?? null}
        busy={signingBusy}
        onConfirm={() => void handleConfirmConsent()}
        onCancel={handleCancelConsent}
      />
    </div>
  )
}
