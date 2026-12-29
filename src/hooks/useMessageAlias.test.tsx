// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { rememberMessageAlias, useMessageAlias } from './useMessageAlias'

const owner = 'ecash:qp63uahgrxged4z5jswyt5dn5v3lzsem6cacy2kzvq'
const other = 'ecash:qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg'
const record = {
  alias: 'alice.xec', address: owner, txid: 'ab'.repeat(32), status: 'confirmed', blockheight: 901000
}
const tx = {
  txid: record.txid, block: { height: record.blockheight },
  outputs: [{ outputScript: '6a042e7865630005616c6963651500751e76e8199196d454941c45d1b3a323f1433bd6' }]
}
const history = vi.fn()
const lookup = vi.fn()
vi.mock('../services/ChronikClient', () => ({
  getChronik: () => ({ address: () => ({ history }) })
}))

async function flush(time = 0) {
  await act(async () => { await vi.advanceTimersByTimeAsync(time) })
}

describe('Tonalli Messages alias labels', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    history.mockReset().mockResolvedValue({ txs: [tx] })
    lookup.mockReset().mockResolvedValue(Response.json(record))
    vi.stubGlobal('fetch', lookup)
  })

  afterEach(() => {
    cleanup()
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('uses already resolved aliases locally and expires them without background disclosure', async () => {
    const { result, rerender } = renderHook((addr) => useMessageAlias(addr, false), { initialProps: owner })
    expect(result.current).toEqual({ alias: null, loading: false })
    act(() => rememberMessageAlias({ ...record, alias: 'Alice' }))
    expect(result.current.alias).toBe('alice.xec')
    rerender(other)
    expect(result.current.alias).toBeNull()
    rerender(owner)
    expect(result.current.alias).toBe('alice.xec')
    await flush(300000)
    expect(result.current).toEqual({ alias: null, loading: false })
    expect(history).not.toHaveBeenCalled()
    expect(lookup).not.toHaveBeenCalled()
  })

  it('looks up one page and confirms a matching transaction, address and alias on demand', async () => {
    const { result } = renderHook(() => useMessageAlias(owner, true))
    expect(result.current.loading).toBe(true)
    await flush()
    expect(result.current).toEqual({ alias: 'alice.xec', loading: false })
    expect(history).toHaveBeenCalledWith(0, 100)
    expect(lookup).toHaveBeenCalledWith('https://alias.ecash.mx/alias/alice.xec', expect.objectContaining({
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error'
    }))
    renderHook(() => useMessageAlias(owner, true))
    await flush()
    expect(history).toHaveBeenCalledTimes(1)
    expect(lookup).toHaveBeenCalledTimes(1)
  })

  it.each([{ address: other }, { status: 'pending' }, { alias: 'other.xec' },
    { alias: 'alice.xec/attack' }, { txid: 'ff'.repeat(32) }, { blockheight: 900999 }])(
    'ignores mismatched or unconfirmed records %j', async (change) => {
      lookup.mockResolvedValue(Response.json({ ...record, ...change }))
      const { result } = renderHook(() => useMessageAlias(owner, true))
      await flush()
      expect(result.current).toEqual({ alias: null, loading: false })
    }
  )

  it('skips an unsuccessful registration and limits requests even on a noisy page', async () => {
    const rejected = { ...tx, txid: 'ff'.repeat(32) }
    history.mockResolvedValueOnce({ txs: [rejected, tx] }).mockResolvedValueOnce({ txs: Array(10).fill(rejected) })
    lookup.mockImplementation(async () => Response.json(record))
    const { result, rerender } = renderHook((attempt) => useMessageAlias(owner, true, attempt), { initialProps: 1 })
    await flush()
    expect(result.current.alias).toBe('alice.xec')
    await flush(300000)
    lookup.mockClear()
    rerender(2)
    await flush()
    expect(result.current.alias).toBeNull()
    expect(lookup).toHaveBeenCalledTimes(3)
  })

  it('never queries the indexer about an unrelated registration in history', async () => {
    const { result } = renderHook(() => useMessageAlias(other, true))
    await flush()
    expect(lookup).not.toHaveBeenCalled()
    expect(result.current).toEqual({ alias: null, loading: false })
  })

  it('stops waiting on timeout, ignores the stale page, then allows retry', async () => {
    let resolve!: (value: { txs: typeof tx[] }) => void
    history.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const { result, rerender } = renderHook((attempt) => useMessageAlias(owner, true, attempt), { initialProps: 1 })
    await flush(8000)
    expect(result.current).toEqual({ alias: null, loading: false })
    resolve({ txs: [tx] })
    await flush()
    expect(lookup).not.toHaveBeenCalled()
    rerender(2)
    await flush()
    expect(result.current.alias).toBe('alice.xec')
  })
})
