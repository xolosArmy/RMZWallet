import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { getChronik } from '../services/ChronikClient'
import { extractAliasFromOutputScript } from '../services/aliasDiscovery'
import { canonicalizeEcashAddress, toXecAlias } from '../utils/alias'
import type { AliasRecord } from './useAliasResolution'

// Display hints only. Never use a label as a conversation key or payment destination.
const cache = new Map<string, { alias: string; timer: number }>()
const listeners = new Set<() => void>()
const CACHE_LIMIT = 64
const CACHE_MS = 5 * 60_000
const LOOKUP_MS = 8_000

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function forget(address: string) {
  window.clearTimeout(cache.get(address)?.timer)
  cache.delete(address)
}

function confirmedLabel(record: AliasRecord, address: string) {
  if (record.status !== 'confirmed' || canonicalizeEcashAddress(record.address) !== address ||
      typeof record.txid !== 'string' || !/^[a-f0-9]{64}$/.test(record.txid) ||
      typeof record.alias !== 'string' || !/^[a-z0-9]{1,21}(\.xec)?$/i.test(record.alias)) return null
  return toXecAlias(record.alias)
}

// Seed from a confirmed forward resolution when the user already knows the alias.
export function rememberMessageAlias(record: AliasRecord) {
  const address = canonicalizeEcashAddress(record.address)
  if (!address) return
  const alias = confirmedLabel(record, address)
  if (!alias) return
  for (const [key, entry] of cache) {
    if (key === address || entry.alias === alias) forget(key)
  }
  const oldest = cache.keys().next().value
  if (cache.size >= CACHE_LIMIT && oldest) forget(oldest)
  const timer = window.setTimeout(() => {
    cache.delete(address)
    listeners.forEach(notify => notify())
  }, CACHE_MS)
  cache.set(address, { alias, timer })
  listeners.forEach(notify => notify())
}

async function lookupRegistration(address: string, signal: AbortSignal) {
  if (signal.aborted || cache.has(address)) return
  // No reverse endpoint. Bound discovery to one recent page per explicit request.
  const { txs } = await getChronik().address(address).history(0, 100)
  if (signal.aborted) return
  let checks = 0
  for (const tx of txs) {
    if (!tx.block || !tx.block.height) continue
    for (const output of tx.outputs) {
      if (!output.outputScript.startsWith('6a042e78656300')) continue
      const candidate = extractAliasFromOutputScript(output.outputScript, address)
      if (!candidate) continue

      // A registration-shaped output alone is not evidence of a successful registration.
      if (++checks > 3 || signal.aborted) return
      const response = await fetch('https://alias.ecash.mx/alias/' + encodeURIComponent(candidate), {
        signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
        cache: 'no-store', headers: { Accept: 'application/json' }
      })
      if (response.status === 404) continue
      if (!response.ok || signal.aborted) return
      const record: AliasRecord = await response.json()
      if (record && !signal.aborted && !cache.has(address) &&
          record.txid === tx.txid && record.blockheight === tx.block.height &&
          confirmedLabel(record, address) === candidate) {
        rememberMessageAlias(record)
        return
      }
    }
  }
}

export function useMessageAlias(address: string | undefined, lookupEnabled: boolean, attempt = 0) {
  const request = useMemo(() => ({
    address: address ? canonicalizeEcashAddress(address) : null, lookupEnabled, attempt
  }), [address, lookupEnabled, attempt])
  const alias = useSyncExternalStore(subscribe, () =>
    request.address ? cache.get(request.address)?.alias ?? null : null, () => null)
  const [completed, setCompleted] = useState<typeof request | null>(null)

  useEffect(() => {
    const key = request.address
    if (!key || !request.lookupEnabled) return
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      controller.abort()
      setCompleted(request)
    }, LOOKUP_MS)
    void Promise.resolve()
      .then(() => lookupRegistration(key, controller.signal))
      .catch(() => undefined)
      .finally(() => {
        window.clearTimeout(timer)
        if (!controller.signal.aborted) setCompleted(request)
      })
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [request])

  const loading = Boolean(request.address && lookupEnabled && !alias && completed !== request)
  return { alias, loading }
}
