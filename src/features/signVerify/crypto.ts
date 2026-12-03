import { Ecc, fromHex, magicHash, shaRmd160, toHex, verifyMsg } from 'ecash-lib'
import {
  ECASH_SIGNED_MESSAGE_PREFIX,
  PORTABLE_RECEIPT_FORMAT,
  PORTABLE_RECEIPT_SCHEME,
  PORTABLE_RECEIPT_VERSION,
  type PortableSignedMessageReceipt,
  type SignVerifyErrorCode
} from './constants'
import {
  parseStrictPortableReceipt,
  serializePortableReceipt
} from './strictReceiptParser'
import {
  validateCanonicalP2pkhAddress,
  validateCompactSignatureBase64,
  validateCompressedPublicKeyHex,
  validateRawMessage
} from './validation'

export type MessageVerificationSuccess = Readonly<{
  ok: true
  address: string
  recoveredPublicKey: string
  messageByteLength: number
  messageSha256Hex: string
}>

export type MessageVerificationFailure = Readonly<{
  ok: false
  code: SignVerifyErrorCode
  reason: string
}>

export type MessageVerificationResult =
  | MessageVerificationSuccess
  | MessageVerificationFailure

export type PortableReceiptVerificationSuccess = Readonly<{
  ok: true
  receipt: PortableSignedMessageReceipt
  recoveredPublicKey: string
  messageByteLength: number
  messageSha256Hex: string
}>

export type PortableReceiptVerificationResult =
  | PortableReceiptVerificationSuccess
  | MessageVerificationFailure

export type SelfVerifySuccess = Readonly<{
  ok: true
  receipt: PortableSignedMessageReceipt
  receiptJson: string
  recoveredPublicKey: string
  messageByteLength: number
  messageSha256Hex: string
}>

export type SelfVerifyResult = SelfVerifySuccess | MessageVerificationFailure

/**
 * Pure offline cryptographic verification using canonical ecash-lib primitives:
 * - Prefix: "\x16eCash Signed Message:\n"
 * - Address validated via @xolosarmy/tonalli-core isValidEcashAddress + strict ecash P2PKH 20-byte Hash160
 * - Recovers compressed public key via ecash-lib Ecc.recoverSig(sig, magicHash)
 * - Cross-checks ecash-lib verifyMsg AND recovered hash160 AND optional expectedPublicKey
 */
export function verifyEcashSignedMessage(input: {
  address: string
  message: string
  signature: string
  expectedPublicKey?: string
}): MessageVerificationResult {
  const messageCheck = validateRawMessage(input.message)
  if (!messageCheck.ok) return messageCheck

  const addressCheck = validateCanonicalP2pkhAddress(input.address)
  if (!addressCheck.ok) return addressCheck

  const signatureCheck = validateCompactSignatureBase64(input.signature)
  if (!signatureCheck.ok) return signatureCheck

  let expectedPubKeyNormalized: string | undefined
  if (input.expectedPublicKey !== undefined) {
    const pubKeyCheck = validateCompressedPublicKeyHex(input.expectedPublicKey)
    if (!pubKeyCheck.ok) return pubKeyCheck
    expectedPubKeyNormalized = pubKeyCheck.value
  }

  let recoveredPublicKeyHex: string
  let recoveredHash160Hex: string
  try {
    const digest = magicHash(messageCheck.value.rawMessage, ECASH_SIGNED_MESSAGE_PREFIX)
    const recoveredPubkey = new Ecc().recoverSig(signatureCheck.value.bytes, digest)
    if (recoveredPubkey.length !== 33) {
      return Object.freeze({
        ok: false,
        code: 'VERIFICATION_FAILED',
        reason: 'Recovered public key is not a 33-byte compressed secp256k1 key.'
      })
    }
    recoveredPublicKeyHex = toHex(recoveredPubkey).toLowerCase()
    recoveredHash160Hex = toHex(shaRmd160(recoveredPubkey)).toLowerCase()
  } catch {
    return Object.freeze({
      ok: false,
      code: 'VERIFICATION_FAILED',
      reason: 'Signature could not be cryptographically recovered.'
    })
  }

  if (recoveredHash160Hex !== addressCheck.value.hash160Hex) {
    return Object.freeze({
      ok: false,
      code: 'VERIFICATION_FAILED',
      reason: 'Recovered public key hash does not match the claimed eCash P2PKH address.'
    })
  }

  const canonicalVerifyOk = verifyMsg(
    messageCheck.value.rawMessage,
    signatureCheck.value.base64,
    addressCheck.value.canonicalAddress,
    ECASH_SIGNED_MESSAGE_PREFIX
  )
  if (!canonicalVerifyOk) {
    return Object.freeze({
      ok: false,
      code: 'VERIFICATION_FAILED',
      reason: 'Canonical ecash-lib verifyMsg check failed.'
    })
  }

  if (expectedPubKeyNormalized !== undefined) {
    if (recoveredPublicKeyHex !== expectedPubKeyNormalized) {
      return Object.freeze({
        ok: false,
        code: 'VERIFICATION_FAILED',
        reason: 'Recovered public key does not match the declared publicKey field.'
      })
    }
    const expectedPubKeyHash160 = toHex(shaRmd160(fromHex(expectedPubKeyNormalized))).toLowerCase()
    if (expectedPubKeyHash160 !== addressCheck.value.hash160Hex) {
      return Object.freeze({
        ok: false,
        code: 'VERIFICATION_FAILED',
        reason: 'Declared publicKey does not derive the declared eCash P2PKH address.'
      })
    }
  }

  return Object.freeze({
    ok: true,
    address: addressCheck.value.canonicalAddress,
    recoveredPublicKey: recoveredPublicKeyHex,
    messageByteLength: messageCheck.value.byteLength,
    messageSha256Hex: messageCheck.value.sha256Hex
  })
}

export function verifyPortableReceiptJson(rawJson: string): PortableReceiptVerificationResult {
  const parsed = parseStrictPortableReceipt(rawJson)
  if (!parsed.ok) return parsed

  const verified = verifyEcashSignedMessage({
    address: parsed.value.address,
    message: parsed.value.message,
    signature: parsed.value.signature,
    expectedPublicKey: parsed.value.publicKey
  })
  if (!verified.ok) return verified

  return Object.freeze({
    ok: true,
    receipt: parsed.value,
    recoveredPublicKey: verified.recoveredPublicKey,
    messageByteLength: verified.messageByteLength,
    messageSha256Hex: verified.messageSha256Hex
  })
}

/**
 * Mandatory Self-Verify Gate:
 * Before rendering, copying, or exporting any generated signature or JSON receipt:
 * 1. Canonical cryptographic verification of (address, publicKey, rawMessage, signature)
 * 2. Construct Portable Receipt TW-MSG-V1
 * 3. JSON round-trip: serialize -> strictParse -> exact field equality -> verify
 * Fails closed with SELF_VERIFY_FAILED on any discrepancy.
 */
export function selfVerifySignedArtifact(input: {
  address: string
  publicKey: string
  rawMessage: string
  signature: string
}): SelfVerifyResult {
  const directVerify = verifyEcashSignedMessage({
    address: input.address,
    message: input.rawMessage,
    signature: input.signature,
    expectedPublicKey: input.publicKey
  })
  if (!directVerify.ok) {
    return Object.freeze({
      ok: false,
      code: 'SELF_VERIFY_FAILED',
      reason: `Self-verification failed: ${directVerify.reason}`
    })
  }

  const receipt: PortableSignedMessageReceipt = Object.freeze({
    format: PORTABLE_RECEIPT_FORMAT,
    version: PORTABLE_RECEIPT_VERSION,
    scheme: PORTABLE_RECEIPT_SCHEME,
    address: directVerify.address,
    publicKey: directVerify.recoveredPublicKey,
    message: input.rawMessage,
    signature: input.signature
  })

  let receiptJson: string
  try {
    receiptJson = serializePortableReceipt(receipt)
  } catch {
    return Object.freeze({
      ok: false,
      code: 'SELF_VERIFY_FAILED',
      reason: 'Failed to serialize Portable Receipt TW-MSG-V1.'
    })
  }

  const roundTrip = verifyPortableReceiptJson(receiptJson)
  if (!roundTrip.ok) {
    return Object.freeze({
      ok: false,
      code: 'SELF_VERIFY_FAILED',
      reason: `Portable Receipt round-trip verification failed: ${roundTrip.reason}`
    })
  }

  if (
    roundTrip.receipt.format !== receipt.format ||
    roundTrip.receipt.version !== receipt.version ||
    roundTrip.receipt.scheme !== receipt.scheme ||
    roundTrip.receipt.address !== receipt.address ||
    roundTrip.receipt.publicKey !== receipt.publicKey ||
    roundTrip.receipt.message !== input.rawMessage ||
    roundTrip.receipt.signature !== input.signature
  ) {
    return Object.freeze({
      ok: false,
      code: 'SELF_VERIFY_FAILED',
      reason: 'Portable Receipt round-trip field equality mismatch.'
    })
  }

  return Object.freeze({
    ok: true,
    receipt: roundTrip.receipt,
    receiptJson,
    recoveredPublicKey: roundTrip.recoveredPublicKey,
    messageByteLength: roundTrip.messageByteLength,
    messageSha256Hex: roundTrip.messageSha256Hex
  })
}
