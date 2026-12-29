import type { Tx, TxOutput } from 'chronik-client'
import { Address, toHex } from 'ecash-lib'
import { describe, expect, it } from 'vitest'
import { XEC_TONALLI_TREASURY_ADDRESS } from '../config/xecFees'
import { prepareTonalliScript } from './opReturn'
import { mapChronikTxToRecord } from './txHistory'

const treasury = XEC_TONALLI_TREASURY_ADDRESS
const alice = Address.p2pkh('11'.repeat(20)).toString()
const bob = Address.p2pkh('22'.repeat(20)).toString()
const carol = Address.p2pkh('33'.repeat(20)).toString()
const message = 'Réponse à Tonalli 🐾'
const data = { sats: 0n, outputScript: toHex(prepareTonalliScript(message)!) }
const pay = (address: string, sats = 6600n) => ({ sats, outputScript: Address.parse(address).toScriptHex() })
const fee = pay(treasury, 5500n)

function transaction(sender: string, ...outputs: TxOutput[]): Tx {
  return {
    txid: 'ab'.repeat(32), version: 2, lockTime: 0, size: 320, isCoinbase: false, isFinal: true,
    inputs: [{
      prevOut: { txid: 'cd'.repeat(32), outIdx: 0 }, inputScript: '', sequenceNo: 0xffffffff,
      ...pay(sender, 539224n)
    }],
    outputs: [data, ...outputs],
    timeFirstSeen: 1700000000,
    block: { height: 981872, hash: 'de'.repeat(32), timestamp: 1700000080 },
    tokenEntries: [], tokenFailedParsings: [], tokenStatus: 'TOKEN_STATUS_NON_TOKEN'
  }
}

describe('Tonalli message participants', () => {
  it('pairs both directions with the same peer, not change or the service fee', () => {
    const outgoing = transaction(alice, pay(bob), fee, pay(alice))
    const incoming = transaction(bob, pay(alice), fee, pay(bob))
    expect(mapChronikTxToRecord(outgoing, alice.toUpperCase())).toMatchObject({
      direction: 'sent', peerAddress: bob, senderAddress: alice, senderType: 'p2pkh',
      opReturnMessage: message, opReturnApp: 'tonalli'
    })
    expect(mapChronikTxToRecord(incoming, alice)).toMatchObject({
      direction: 'received', peerAddress: bob, senderAddress: bob
    })
    expect(mapChronikTxToRecord(outgoing, treasury)).toMatchObject({ direction: 'service' })
    expect(mapChronikTxToRecord(outgoing, treasury).peerAddress).toBeUndefined()
  })

  it('keeps the actual recipient when the treasury signs and gets the fee and change back', () => {
    const tx = transaction(treasury, pay(bob), fee, pay(treasury, 526542n))
    expect(mapChronikTxToRecord(tx, treasury)).toMatchObject({ direction: 'sent', peerAddress: bob })
    expect(mapChronikTxToRecord(tx, bob)).toMatchObject({ direction: 'received', peerAddress: treasury })
  })

  it('keeps a payment to the treasury even if it is also exactly 55 XEC', () => {
    const tx = transaction(alice, pay(treasury, 5500n), fee)
    expect(mapChronikTxToRecord(tx, treasury)).toMatchObject({ direction: 'received', peerAddress: alice })
    expect(mapChronikTxToRecord(tx, alice)).toMatchObject({ direction: 'sent', peerAddress: treasury })
  })

  it('supports messages without change, multiple same-owner inputs and legacy payments without fees', () => {
    const tx = transaction(alice, pay(bob))
    tx.inputs.push({ ...tx.inputs[0], outputScript: pay(alice).outputScript.toUpperCase() })
    expect(mapChronikTxToRecord(tx, alice)).toMatchObject({ direction: 'sent', peerAddress: bob })
    expect(mapChronikTxToRecord(tx, bob)).toMatchObject({ direction: 'received', peerAddress: alice })
  })

  it('distinguishes a self-payment from service income', () => {
    const tx = transaction(alice, pay(alice), fee, pay(alice))
    expect(mapChronikTxToRecord(tx, alice)).toMatchObject({ direction: 'self', peerAddress: alice })
    expect(mapChronikTxToRecord(tx, treasury).direction).toBe('service')
  })

  it.each([pay(carol).outputScript, '51', undefined])('never guesses across mixed or missing owners (%#)', script => {
    const tx = transaction(alice, pay(bob), fee, pay(alice))
    tx.inputs.push({ ...tx.inputs[0], outputScript: script, sats: 546n })
    const record = mapChronikTxToRecord(tx, bob)
    expect(record.direction).toBe('unknown')
    expect(record.senderAddress).toBeUndefined()
    expect(record.peerAddress).toBeUndefined()
  })

  it.each([pay(carol), pay(treasury, 5501n), pay(carol, 5500n), { outputScript: '51', sats: 1234n }])(
    'does not treat an extra ambiguous output as change or a fee (%#)', extra => {
      const tx = transaction(alice, pay(bob), extra, pay(alice))
      for (const owner of [alice, bob]) {
        const record = mapChronikTxToRecord(tx, owner)
        expect(record.direction).toBe('unknown')
        expect(record.peerAddress).toBeUndefined()
      }
    }
  )

  it('keeps unknown participants out of unrelated conversations', () => {
    const tx = transaction(alice, pay(bob), fee)
    expect(mapChronikTxToRecord(tx, carol).direction).toBe('unknown')
    expect(mapChronikTxToRecord(tx, 'invalid').peerAddress).toBeUndefined()
    tx.inputs = []
    expect(mapChronikTxToRecord(tx, bob).direction).toBe('unknown')
  })

  it('uses first-seen time to distinguish messages mined in the same block', () => {
    const tx = transaction(alice, pay(bob), fee)
    expect(mapChronikTxToRecord(tx, bob).timestamp).toBe(tx.timeFirstSeen)
    tx.timeFirstSeen = 0
    expect(mapChronikTxToRecord(tx, bob).timestamp).toBe(tx.block!.timestamp)
    delete tx.block
    expect(mapChronikTxToRecord(tx, bob).timestamp).toBeNull()
  })

  it('does not identify generic data or malformed messages as conversations', () => {
    const tx = transaction(alice, pay(bob), fee)
    for (const outputScript of ['6a03414243', '6a4c4c6d02', '6a046d02ffff']) {
      tx.outputs[0] = { outputScript, sats: 0n }
      const record = mapChronikTxToRecord(tx, alice)
      expect(record.opReturnApp).not.toBe('tonalli')
      expect(record.peerAddress).toBeUndefined()
    }
  })
})
