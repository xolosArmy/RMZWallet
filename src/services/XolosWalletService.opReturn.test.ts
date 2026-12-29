import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { Address, Tx, toHex } from 'ecash-lib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TONALLI_SERVICE_FEE_SATS, XEC_TONALLI_TREASURY_ADDRESS } from '../config/xecFees'
import { decodeOpReturn } from '../utils/opReturn'
import { xolosWalletService } from './XolosWalletService'

// Public BIP39 test vector, synthetic coins, no initialization or network adapter.
const mnemonic = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const recipient = 'ecash:qqau9rtdjtvsw0a4uwklfqtet6h5g67wa5lh4qk2vv'
const require = createRequire(import.meta.url)
const browserBuild = join(dirname(require.resolve('minimal-xec-wallet')), 'dist/minimal-xec-wallet.min.js')
const service = xolosWalletService as unknown as { wallet: unknown; isReady: boolean }
const original = { wallet: service.wallet, isReady: service.isReady }

afterEach(() => {
  Object.assign(service, original)
  vi.unstubAllEnvs()
})

function activate(wallet: unknown) {
  service.wallet = wallet
  service.isReady = true
}

describe('sendXEC with the installed minimal-xec-wallet', () => {
  it.each(['node', 'browser'])('preserves messages and payments in offline transactions (%s)', async (build) => {
    const MinimalWallet = require(build === 'node' ? 'minimal-xec-wallet' : browserBuild)
    vi.stubEnv('NODE_ENV', 'production')
    const wallet = new MinimalWallet(mnemonic, {
      chronikUrls: ['https://offline.invalid'], enableDonations: false
    })
    const { xecAddress } = await wallet.walletInfoPromise
    const coin = { outpoint: { txid: 'ab'.repeat(32), outIdx: 0 }, blockHeight: 1, sats: 50000n }
    wallet.isInitialized = true
    wallet.utxos.utxoStore.xecUtxos = [
      { ...coin, outpoint: { ...coin.outpoint, outIdx: 1 }, sats: 90000n, token: {} },
      coin
    ]
    const sendTx = vi.fn<(hex: string) => Promise<string>>().mockResolvedValue('cd'.repeat(32))
    wallet.opReturn.ar = { sendTx }
    activate(wallet)

    for (const text of ['Hola', 'é'.repeat(37), 'a'.repeat(214) + '🐾']) {
      await expect(xolosWalletService.sendXEC(recipient, 6600, text)).resolves.toBe('cd'.repeat(32))
      const tx = Tx.fromHex(sendTx.mock.calls.at(-1)![0])
      expect(tx.inputs).toHaveLength(1)
      expect(tx.inputs[0].prevOut.outIdx).toBe(0)
      expect(tx.outputs).toHaveLength(4)
      const [data, payment, fee, change] = tx.outputs
      expect(data.sats).toBe(0n)
      expect(decodeOpReturn(toHex(data.script.bytecode))).toEqual({ prefix: '6d02', message: text })
      expect(payment.sats).toBe(6600n)
      expect(payment.script).toEqual(Address.parse(recipient).toScript())
      expect(fee.sats).toBe(BigInt(TONALLI_SERVICE_FEE_SATS))
      expect(fee.script).toEqual(Address.parse(XEC_TONALLI_TREASURY_ADDRESS).toScript())
      expect(change.script).toEqual(Address.parse(xecAddress).toScript())
    }
    expect(sendTx).toHaveBeenCalledTimes(3)
  })

  it('never rewrites a P2SH destination into a P2PKH payment', async () => {
    const wallet = { sendXec: vi.fn(), sendOpReturn: vi.fn() }
    activate(wallet)
    const p2sh = Address.p2sh('ab'.repeat(20)).toString()
    for (const text of ['', 'hola']) {
      await expect(xolosWalletService.sendXEC(p2sh, 6600, text)).rejects.toThrow('P2PKH')
    }
    expect(wallet.sendOpReturn).not.toHaveBeenCalled()
    expect(wallet.sendXec).not.toHaveBeenCalled()
  })

  it('rejects oversized or unsupported messages without invoking either send path', async () => {
    const wallet = { sendXec: vi.fn(), sendOpReturn: vi.fn() }
    activate(wallet)
    await expect(xolosWalletService.sendXEC(recipient, 6600, 'a'.repeat(219))).rejects.toThrow('218')
    await expect(xolosWalletService.sendXEC(recipient, 6600, 'hola')).rejects.toThrow('compatible')
    expect(wallet.sendOpReturn).not.toHaveBeenCalled()
    expect(wallet.sendXec).not.toHaveBeenCalled()
    await xolosWalletService.sendXEC(recipient, 6600, '  ')
    expect(wallet.sendXec).toHaveBeenCalledTimes(1)
  })
})
