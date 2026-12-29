import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import type { WsMsgClient } from 'chronik-client'
import { useWallet } from '../context/useWallet'
import TonalliMessages from '../components/TonalliMessages'
import TopBar from '../components/TopBar'
import { getChronik } from '../services/ChronikClient'
import { mapChronikTxToRecord } from '../utils/txHistory'
import type { TxRecord } from '../types/tx'

const HISTORY_PAGE_SIZE = 25
const POLL_FAST_MS = 5000
const POLL_MEDIUM_MS = 15000
const POLL_SLOW_MS = 60000
const IDLE_TO_MEDIUM = 6
const IDLE_TO_SLOW = 14
const WS_DEBOUNCE_MS = 400
const ENABLE_CHRONIK_WS = (() => {
  const raw = import.meta.env.VITE_ENABLE_CHRONIK_WS
  if (raw === undefined || raw === null || raw === '') return true
  const normalized = String(raw).toLowerCase().trim()
  return normalized !== 'false' && normalized !== '0' && normalized !== 'off'
})()

function Dashboard() {
  const { address, initialized } = useWallet()
  // Remount the history and its subscriptions when changing or locking accounts.
  return <AccountDashboard key={initialized ? address : null} />
}

function AccountDashboard() {
  const { address, balance, initialized, refreshBalances, rescanWallet, loading, error } = useWallet()
  const [txHistory, setTxHistory] = useState<TxRecord[]>([])
  const [txHistoryLoading, setTxHistoryLoading] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const nextPageRef = useRef(1)
  const [txHistoryError, setTxHistoryError] = useState<string | null>(null)
  const [isRescanning, setIsRescanning] = useState(false)
  const isFetchingRef = useRef(false)
  const mountedRef = useRef(false)
  const txHistoryRef = useRef<TxRecord[]>([])
  const lastSeenHeadRef = useRef<{ txid?: string; length: number; timestampMs: number } | null>(null)
  const idlePollCountRef = useRef(0)
  const currentIntervalRef = useRef(POLL_FAST_MS)
  const pollTimerRef = useRef<number | null>(null)
  const loadHistoryRef = useRef<(() => void) | null>(null)
  const debounceTimerRef = useRef<number | null>(null)
  const wsHealthyRef = useRef(false)

  useEffect(() => {
    if (initialized) {
      refreshBalances()
    }
  }, [initialized, refreshBalances])

  const isVisibleAndOnline = useCallback(() => {
    const isVisible = typeof document === 'undefined' || document.visibilityState === 'visible'
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false
    return isVisible && isOnline
  }, [])

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const scheduleNextPoll = useCallback(
    (delayMs?: number) => {
      stopPolling()
      if (!mountedRef.current || !isVisibleAndOnline()) return
      const nextDelay = delayMs ?? currentIntervalRef.current
      pollTimerRef.current = window.setTimeout(() => {
        loadHistoryRef.current?.()
      }, nextDelay)
    },
    [isVisibleAndOnline, stopPolling]
  )

  const setPollingInterval = useCallback(
    (nextInterval: number) => {
      if (currentIntervalRef.current !== nextInterval) {
        currentIntervalRef.current = nextInterval
        scheduleNextPoll(nextInterval)
      }
    },
    [scheduleNextPoll]
  )

  const loadHistory = useCallback(async (older = false) => {
    if (!initialized || !address) return
    if (!isVisibleAndOnline()) {
      stopPolling()
      return
    }
    if (isFetchingRef.current) return
    isFetchingRef.current = true
    setTxHistoryLoading(true)
    setTxHistoryError(null)
    try {
      const page = older ? nextPageRef.current : 0
      const history = await getChronik().address(address).history(page, HISTORY_PAGE_SIZE)
      if (!mountedRef.current) return

      const records = history.txs.map(tx => mapChronikTxToRecord(tx, address))
      const previous = txHistoryRef.current
      let combined = records
      if (older) {
        const seen = new Set(previous.map(record => record.txid))
        combined = previous.concat(records.filter(record => !seen.has(record.txid)))
        nextPageRef.current = page + 1
      } else if (nextPageRef.current > 1) {
        // Poll only the newest page. Preserve loaded older entries across a shifted
        // page boundary, but restart pagination if the two windows no longer overlap.
        const start = records.findIndex(record => record.txid === previous[0]?.txid)
        const overlap = records.slice(start)
        if (start >= 0 && history.numPages > 1 &&
            overlap.every((record, i) => record.txid === previous[i]?.txid)) {
          combined = records.concat(previous.slice(overlap.length))
        } else {
          nextPageRef.current = 1
        }
      }
      txHistoryRef.current = combined
      setTxHistory(combined)
      setHasMore(nextPageRef.current < history.numPages)
      if (older) return

      const latest = records[0]
      const latestTimestampMs = latest?.timestamp ? latest.timestamp * 1000 : 0
      const previousHead = lastSeenHeadRef.current
      const hasNewer =
        !!latest &&
        (!previousHead ||
          latest.txid !== previousHead.txid ||
          records.length > previousHead.length ||
          latestTimestampMs > previousHead.timestampMs)

      lastSeenHeadRef.current = {
        txid: latest?.txid,
        length: records.length,
        timestampMs: latestTimestampMs
      }

      if (hasNewer) {
        idlePollCountRef.current = 0
        setPollingInterval(POLL_FAST_MS)
      } else if (!wsHealthyRef.current) {
        idlePollCountRef.current += 1
        if (idlePollCountRef.current >= IDLE_TO_SLOW) {
          setPollingInterval(POLL_SLOW_MS)
        } else if (idlePollCountRef.current >= IDLE_TO_MEDIUM) {
          setPollingInterval(POLL_MEDIUM_MS)
        }
      } else {
        setPollingInterval(POLL_SLOW_MS)
      }
    } catch (err) {
      if (mountedRef.current) {
        const message = (err as Error).message || 'No se pudo cargar el historial.'
        setTxHistoryError(message)
      }
    } finally {
      if (mountedRef.current) {
        setTxHistoryLoading(false)
        scheduleNextPoll()
      }
      isFetchingRef.current = false
    }
  }, [address, initialized, isVisibleAndOnline, scheduleNextPoll, setPollingInterval, stopPolling])

  const handleRescan = useCallback(async () => {
    if (!initialized) return
    setIsRescanning(true)
    try {
      await rescanWallet()
      await loadHistory()
    } catch {
      // errors are surfaced through the wallet alert UI
    } finally {
      setIsRescanning(false)
    }
  }, [initialized, loadHistory, rescanWallet])

  useEffect(() => {
    loadHistoryRef.current = loadHistory
  }, [loadHistory])

  useEffect(() => {
    if (!initialized || !address) return
    mountedRef.current = true
    idlePollCountRef.current = 0
    currentIntervalRef.current = POLL_FAST_MS
    lastSeenHeadRef.current = null
    loadHistory()
    scheduleNextPoll(POLL_FAST_MS)
    return () => {
      mountedRef.current = false
      stopPolling()
    }
  }, [address, initialized, loadHistory, scheduleNextPoll, stopPolling])

  useEffect(() => {
    const handleVisibility = () => {
      if (!mountedRef.current) return
      if (isVisibleAndOnline()) {
        loadHistory()
        scheduleNextPoll(POLL_FAST_MS)
      } else {
        stopPolling()
      }
    }
    window.addEventListener('online', handleVisibility)
    window.addEventListener('offline', handleVisibility)
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      window.removeEventListener('online', handleVisibility)
      window.removeEventListener('offline', handleVisibility)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [isVisibleAndOnline, loadHistory, scheduleNextPoll, stopPolling])

  useEffect(() => {
    if (!initialized || !address || !ENABLE_CHRONIK_WS) return
    const chronik = getChronik()
    const ws = chronik.ws({
      onMessage: (msg: WsMsgClient) => {
        if (msg.type !== 'Tx') return
        const isRelevant =
          msg.msgType === 'TX_ADDED_TO_MEMPOOL' ||
          msg.msgType === 'TX_CONFIRMED' ||
          msg.msgType === 'TX_FINALIZED'
        if (!isRelevant) return
        if (debounceTimerRef.current) {
          window.clearTimeout(debounceTimerRef.current)
        }
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null
          loadHistoryRef.current?.()
        }, WS_DEBOUNCE_MS)
      },
      onConnect: () => {
        wsHealthyRef.current = true
        idlePollCountRef.current = 0
        setPollingInterval(POLL_SLOW_MS)
      },
      onReconnect: () => {
        wsHealthyRef.current = true
        setPollingInterval(POLL_SLOW_MS)
      },
      onError: () => {
        wsHealthyRef.current = false
        setPollingInterval(POLL_FAST_MS)
      },
      onEnd: () => {
        wsHealthyRef.current = false
        setPollingInterval(POLL_FAST_MS)
      }
    })

    let active = true
    const connect = async () => {
      try {
        await ws.waitForOpen()
        if (!active) return
        ws.subscribeToAddress(address)
      } catch {
        wsHealthyRef.current = false
        setPollingInterval(POLL_FAST_MS)
      }
    }

    connect()

    return () => {
      active = false
      wsHealthyRef.current = false
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current)
        debounceTimerRef.current = null
      }
      try {
        ws.unsubscribeFromAddress(address)
      } catch {
        // ignore missing subscription during teardown
      }
      ws.close()
    }
  }, [address, initialized, setPollingInterval])

  if (!initialized) {
    return (
      <div className="page">
        <TopBar />
        <h1 className="section-title">Bienvenido a Tonalli Wallet</h1>
        <p className="muted">Configura tu wallet para ver tus saldos.</p>
        <div className="actions">
          <Link className="cta primary" to="/onboarding">
            Ir a onboarding
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="page">
      <TopBar />
      <header className="section-header">
        <div>
          <p className="eyebrow">Panel principal</p>
          <h1 className="section-title">Tu patrimonio digital, bajo tus llaves</h1>
          <p className="muted">
            Consulta XEC, eToken Xolos RMZ, NFTs, actividad y herramientas on-chain desde una sola interfaz no custodial.
          </p>
        </div>
        <div className="quick-actions" aria-label="Acciones rápidas">
          <Link className="cta primary" to="/send-menu">
            Enviar
          </Link>
          <Link className="cta outline" to="/receive">
            Recibir
          </Link>
          <Link className="cta outline" to="/scan">
            Escanear
          </Link>
        </div>
      </header>

      <div className="grid">
        <div className="card">
          <p className="muted">eToken Xolos RMZ</p>
          <h2 className="metric-value" style={{ marginTop: 4, fontSize: 32 }}>
            {balance ? `${balance.rmzFormatted} RMZ` : 'Cargando...'}
          </h2>
          <div className="actions">
            <button
              className="cta outline"
              type="button"
              onClick={handleRescan}
              disabled={!initialized || loading || isRescanning}
            >
              {isRescanning ? 'Escaneando...' : 'Escanear'}
            </button>
          </div>
        </div>
        <div className="card">
          <p className="muted">XEC libre para comisiones</p>
          <h3 className="metric-value" style={{ marginTop: 4 }}>{balance ? `${balance.xecFormatted} XEC` : 'Cargando...'}</h3>
          <p className="muted">({balance ? `${balance.xec.toString()} sats spendable` : 'sats...'})</p>
          <p className="muted">
            Sats asociados a token UTXOs: {balance ? `${balance.tokenUtxoSats.toString()} sats (${balance.tokenUtxoXecFormatted} XEC)` : 'cargando...'}
          </p>
        </div>
      </div>

      <section className="compatible-assets" aria-labelledby="compatible-assets-title">
        <div className="compatible-assets__header">
          <p className="eyebrow" id="compatible-assets-title">Activos compatibles</p>
          <p className="muted">Activos interoperables disponibles en tu misma dirección eCash.</p>
        </div>
        <div className="compatible-asset">
          <div>
            <p className="compatible-asset__name">
              Firma Alpha <span aria-label="Token verificado">✓</span>
            </p>
            <p className="compatible-asset__balance">
              {balance ? `${balance.firmaFormatted} FIRMA` : 'Cargando...'}
            </p>
          </div>
          <div className="actions compatible-asset__actions">
            <Link className="cta outline small" to="/send-firma">Enviar</Link>
            <Link className="cta outline small" to="/dex?mode=firma">Mercado</Link>
          </div>
        </div>
      </section>

      <div className="card">
        <p className="muted">Dirección eCash</p>
        <div className="address-box" title={address || undefined} aria-label={address ? `Dirección eCash completa: ${address}` : undefined}>{address}</div>
      </div>

      <TonalliMessages
        records={txHistory}
        loading={txHistoryLoading}
        error={txHistoryError}
        hasMore={hasMore}
        onLoadMore={() => void loadHistory(true)}
      />

      {loading && <div className="muted">Actualizando saldos...</div>}
      {error && <div className="error">{error}</div>}
    </div>
  )
}

export default Dashboard
