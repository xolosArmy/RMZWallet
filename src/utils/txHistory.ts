import type { Tx } from 'chronik-client'
import { Address } from 'ecash-lib'
import { TONALLI_SERVICE_FEE_SATS, XEC_TONALLI_TREASURY_ADDRESS } from '../config/xecFees'
import type { TxRecord } from '../types/tx'
import { canonicalizeEcashAddress } from './alias'
import { decodeOpReturn, TONALLI_PREFIX_HEX } from './opReturn'

function scriptOwner(script?: string): Address | undefined {
  if (!script) return
  try {
    const address = Address.fromScriptHex(script.toLowerCase())
    return address.hash.length === 40 ? address : undefined
  } catch {
    return undefined
  }
}

type Participants = Pick<TxRecord, 'direction' | 'peerAddress' | 'senderAddress' | 'senderType'>

function messageParticipants(tx: Tx, activeAddress: string, messageIndex: number): Participants {
  const active = canonicalizeEcashAddress(activeAddress)
  if (!active) return { direction: 'unknown' }

  // The largest input alone cannot identify a sender in a mixed transaction.
  const inputScript = tx.inputs[0]?.outputScript?.toLowerCase()
  const sender = inputScript && tx.inputs.every(input => input.outputScript?.toLowerCase() === inputScript)
    ? scriptOwner(inputScript)
    : undefined
  const addresses = tx.outputs.map((output, index) =>
    index === messageIndex ? undefined : scriptOwner(output.outputScript)?.toString()
  )
  // Tonalli writes [message, payment, service, optional change]. Match the
  // service by position, amount AND address. The treasury can itself send,
  // receive a payment of 55 XEC, or own the change in the same transaction.
  const hasFee = messageIndex === 0 &&
    addresses[2] === XEC_TONALLI_TREASURY_ADDRESS &&
    tx.outputs[2].sats === BigInt(TONALLI_SERVICE_FEE_SATS)
  const payments = addresses.filter((_, index) => index !== messageIndex && !(hasFee && index === 2))
  if (
    hasFee && active === XEC_TONALLI_TREASURY_ADDRESS &&
    sender?.toString() !== active && !payments.includes(active)
  ) {
    return { direction: 'service' }
  }
  if (!sender || !payments.length || payments.includes(undefined)) return { direction: 'unknown' }

  const senderAddress = sender.toString()
  const source = { senderAddress, senderType: sender.type }
  const recipients = new Set(payments.filter(address => address !== senderAddress))
  if (recipients.size === 0 && senderAddress === active) {
    return { ...source, direction: 'self', peerAddress: active }
  }
  const [recipient] = recipients
  if (recipients.size !== 1 || !recipient) return { ...source, direction: 'unknown' }
  if (senderAddress === active) return { ...source, direction: 'sent', peerAddress: recipient }
  if (recipient === active) return { ...source, direction: 'received', peerAddress: senderAddress }
  return { ...source, direction: 'unknown' }
}

export const mapChronikTxToRecord = (tx: Tx, activeAddress: string): TxRecord => {
  const data = tx.outputs.map(output => decodeOpReturn(output.outputScript))
  const index = data.findIndex(result => result?.message)
  const decoded = data[index]
  const tonalli = decoded?.prefix === TONALLI_PREFIX_HEX
  return {
    txid: tx.txid,
    // Messages mined together share a block time but often arrived minutes apart.
    timestamp: tx.timeFirstSeen > 0 ? tx.timeFirstSeen : tx.block?.timestamp ?? null,
    opReturnMessage: decoded?.message,
    opReturnApp: decoded?.message ? (tonalli ? 'tonalli' : 'unknown') : undefined,
    ...(tonalli ? messageParticipants(tx, activeAddress, index) : { direction: 'unknown' })
  }
}
