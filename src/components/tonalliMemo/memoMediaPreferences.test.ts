import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_MEMO_MEDIA_PREFERENCES as defaults,
  MEMO_MEDIA_PREFERENCES_STORAGE_KEY as key,
  SAFE_FALLBACK_MEMO_MEDIA_PREFERENCES as fallback,
  isMemoMediaPrivacyMode,
  parseMemoMediaPreferences,
  readMemoMediaPreferences,
  resolveMediaLoadAction,
  writeMemoMediaPreferences,
  type MediaProvider,
  type MemoMediaPreferences
} from './memoMediaPreferences'

const network = vi.hoisted(() => vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
  throw new Error('C45: unexpected network access')
}))

afterEach(() => {
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
afterAll(() => { network.mockRestore() })

function storageWith(raw: string | null) {
  return { getItem: vi.fn(() => raw), setItem: vi.fn() }
}

const modes = ['first-party-auto', 'all-on-demand', 'disabled'] as const
const invalidPreferences = [
  null, undefined, true, 1, 'disabled', [], {}, { mode: 'first-party-auto' },
  { version: '1', mode: 'first-party-auto' }, { version: 2, mode: 'all-on-demand' },
  { version: 1 }, { version: 1, mode: 'auto' }, { version: 1, mode: null }
]

describe('memo media preferences', () => {
  it('C31 O01 freezes first-party-auto defaults and a separate disabled fallback', () => {
    expect(key).toBe('tonalli.memo.mediaPreferences.v1')
    expect(defaults).toEqual({ version: 1, mode: 'first-party-auto' })
    expect(fallback).toEqual({ version: 1, mode: 'disabled' })
    expect(Object.isFrozen(defaults)).toBe(true)
    expect(Object.isFrozen(fallback)).toBe(true)
  })

  it('C32 O01 parseMemoMediaPreferences returns defaults for null', () => {
    expect(parseMemoMediaPreferences(null)).toBe(defaults)
  })

  it('C33 O01 parseMemoMediaPreferences fails closed on empty, corrupt or invalid settings', () => {
    for (const value of [null, undefined, false, {}, ['disabled'], 'Disabled', 'auto', 'disabled ']) {
      expect(isMemoMediaPrivacyMode(value)).toBe(false)
    }
    for (const raw of ['', ' ', '{', 'undefined', ...invalidPreferences.map(v => JSON.stringify(v))]) {
      if (raw === undefined) continue
      expect(parseMemoMediaPreferences(raw)).toBe(fallback)
      const storage = storageWith(raw)
      expect(readMemoMediaPreferences(storage)).toBe(fallback)
      expect(storage.setItem).not.toHaveBeenCalled()
    }
  })

  it('C34 O01 readMemoMediaPreferences returns defaults for a missing key', () => {
    const storage = storageWith(null)
    expect(readMemoMediaPreferences(storage)).toBe(defaults)
    expect(storage.getItem).toHaveBeenCalledExactlyOnceWith(key)
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('C35 O01 readMemoMediaPreferences disables media for null, absent or denied storage', () => {
    const storage = storageWith('{"version":1,"mode":"all-on-demand"}')
    vi.stubGlobal('localStorage', storage)
    expect(readMemoMediaPreferences(null)).toBe(fallback)
    expect(storage.getItem).not.toHaveBeenCalled()
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(readMemoMediaPreferences()).toEqual({ version: 1, mode: 'all-on-demand' })
    vi.stubGlobal('localStorage', undefined)
    expect(readMemoMediaPreferences()).toBe(fallback)

    const denied = () => { throw new DOMException('Denied', 'SecurityError') }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: denied })
    expect(readMemoMediaPreferences()).toBe(fallback)
    expect(readMemoMediaPreferences({ getItem: denied, setItem: vi.fn() })).toBe(fallback)
    expect(readMemoMediaPreferences(storageWith(null))).toBe(defaults)
  })

  it('C36 writeMemoMediaPreferences round-trips only version and mode for all three modes', () => {
    for (const mode of modes) {
      expect(isMemoMediaPrivacyMode(mode)).toBe(true)
      expect(parseMemoMediaPreferences(JSON.stringify({ version: 1, mode, extra: 2 })))
        .toEqual({ version: 1, mode })
      const preferences = { version: 1, mode, extra: 1n } as const
      const storage = storageWith(null)
      expect(writeMemoMediaPreferences(preferences, storage)).toBe(true)
      const raw = JSON.stringify({ version: 1, mode })
      expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(key, raw)
      expect(readMemoMediaPreferences(storageWith(raw))).toEqual({ version: 1, mode })
    }

    const storage = storageWith('{"version":1,"mode":"all-on-demand"}')
    vi.stubGlobal('localStorage', storage)
    expect(writeMemoMediaPreferences(defaults)).toBe(true)
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(key, JSON.stringify(defaults))
  })

  it('C37 writeMemoMediaPreferences rejects malformed writes before accessing storage', () => {
    const getStorage = vi.fn(() => storageWith(null))
    vi.stubGlobal('localStorage', undefined)
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: getStorage })
    for (const value of invalidPreferences) {
      expect(writeMemoMediaPreferences(value as MemoMediaPreferences)).toBe(false)
    }
    expect(getStorage).not.toHaveBeenCalled()
  })

  it('C38 writeMemoMediaPreferences handles null, unavailable, denied and full storage', () => {
    const available = storageWith(null)
    vi.stubGlobal('localStorage', available)
    expect(writeMemoMediaPreferences(defaults, null)).toBe(false)
    expect(available.setItem).not.toHaveBeenCalled()
    vi.stubGlobal('localStorage', undefined)
    expect(writeMemoMediaPreferences(defaults)).toBe(false)

    const denied = () => { throw new DOMException('Denied', 'SecurityError') }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: denied })
    expect(writeMemoMediaPreferences(defaults)).toBe(false)
    for (const name of ['QuotaExceededError', 'SecurityError']) {
      const storage = storageWith(null)
      storage.setItem.mockImplementation(() => { throw new DOMException('Denied', name) })
      expect(writeMemoMediaPreferences(defaults, storage)).toBe(false)
    }
  })

  it('C39 resolveMediaLoadAction limits first-party-auto to PeerTube', () => {
    expect(resolveMediaLoadAction('xolos-peertube', defaults)).toBe('auto')
    expect(resolveMediaLoadAction('imgur-direct', defaults)).toBe('click-to-load')
  })

  it('C40 resolveMediaLoadAction requires a click for both providers in all-on-demand mode', () => {
    for (const provider of ['xolos-peertube', 'imgur-direct'] as const) {
      expect(resolveMediaLoadAction(provider, { version: 1, mode: 'all-on-demand' })).toBe('click-to-load')
    }
  })

  it('C41 resolveMediaLoadAction disables both providers in disabled mode', () => {
    for (const provider of ['xolos-peertube', 'imgur-direct'] as const) {
      expect(resolveMediaLoadAction(provider, fallback)).toBe('disabled')
    }
  })

  it('C42 resolveMediaLoadAction fails closed for invalid providers, versions, preferences and modes', () => {
    for (const value of invalidPreferences) {
      expect(resolveMediaLoadAction('xolos-peertube', value as MemoMediaPreferences)).toBe('disabled')
    }
    for (const mode of modes) {
      for (const provider of ['other', null, undefined, 'Xolos-PeerTube']) {
        expect(resolveMediaLoadAction(provider as MediaProvider, { version: 1, mode })).toBe('disabled')
      }
    }
  })

  it('C45 never calls globalThis.fetch during import or preference operations', () => {
    const storage = storageWith(JSON.stringify(defaults))
    const preferences = readMemoMediaPreferences(storage)
    expect(resolveMediaLoadAction('xolos-peertube', preferences)).toBe('auto')
    expect(writeMemoMediaPreferences(preferences, storage)).toBe(true)
    expect(network).not.toHaveBeenCalled()
  })
})
