import { isValidEcashAddress } from '@xolosarmy/tonalli-core'
import { Address, sha256, toHex } from 'ecash-lib'
import {
  MAX_MESSAGE_UTF8_BYTES,
  MIN_MESSAGE_UTF8_BYTES,
  type SignVerifyErrorCode
} from './constants'

const utf8Encoder = new TextEncoder()
const rawMessageUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
const receiptJsonUtf8Decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * Decodes raw message UTF-8 bytes while preserving any leading UTF-8 BOM
 * (0xEF 0xBB 0xBF -> U+FEFF) verbatim (FIX-01).
 */
export function decodeRawMessageUtf8Bytes(input: ArrayBuffer | Uint8Array): string {
  return rawMessageUtf8Decoder.decode(input)
}

/**
 * Decodes Portable Receipt (TW-MSG-V1) JSON bytes strictly per RFC 8259
 * without silently stripping a leading BOM (fail-closed if a BOM precedes '{')
 * while preserving any U+FEFF or \uFEFF inside the JSON "message" field.
 */
export function decodePortableReceiptJsonBytes(input: ArrayBuffer | Uint8Array): string {
  return receiptJsonUtf8Decoder.decode(input)
}

export type ValidationOk<T> = Readonly<{ ok: true; value: T }>
export type ValidationErr = Readonly<{ ok: false; code: SignVerifyErrorCode; reason: string }>
export type ValidationResult<T> = ValidationOk<T> | ValidationErr

export type ValidatedMessage = Readonly<{
  rawMessage: string
  utf8Bytes: Uint8Array
  byteLength: number
  sha256Hex: string
}>

export type ValidatedP2pkhAddress = Readonly<{
  rawAddress: string
  canonicalAddress: string
  hash160Hex: string
}>

export type ValidatedSignature = Readonly<{
  base64: string
  bytes: Uint8Array
}>

/**
 * Rejects any lone UTF-16 surrogate code unit (U+D800..U+DFFF) fail-closed.
 * Valid surrogate pairs (high followed by low) are accepted.
 */
export function hasLoneUtf16Surrogate(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= value.length) return true
      const next = value.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

export function encodeStrictUtf8(value: string): ValidationResult<Uint8Array> {
  if (typeof value !== 'string') {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT',
      reason: 'Expected string input.'
    })
  }
  if (hasLoneUtf16Surrogate(value)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_UNICODE',
      reason: 'Input contains a lone UTF-16 surrogate code unit.'
    })
  }
  return Object.freeze({ ok: true, value: utf8Encoder.encode(value) })
}

/**
 * Validates raw message bytes without trimming, normalizing, or mutating newlines.
 */
export function validateRawMessage(message: string): ValidationResult<ValidatedMessage> {
  const encoded = encodeStrictUtf8(message)
  if (!encoded.ok) return encoded

  const utf8Bytes = encoded.value
  if (utf8Bytes.length < MIN_MESSAGE_UTF8_BYTES) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: EMPTY_MESSAGE',
      reason: 'Message must be at least 1 UTF-8 byte.'
    })
  }
  if (utf8Bytes.length > MAX_MESSAGE_UTF8_BYTES) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: MESSAGE_TOO_LARGE',
      reason: `Message exceeds maximum size of ${MAX_MESSAGE_UTF8_BYTES} UTF-8 bytes (${utf8Bytes.length} bytes).`
    })
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      rawMessage: message,
      utf8Bytes,
      byteLength: utf8Bytes.length,
      sha256Hex: toHex(sha256(utf8Bytes)).toLowerCase()
    })
  })
}

/**
 * Validates eCash address via @xolosarmy/tonalli-core isValidEcashAddress PLUS strict
 * ecash-lib CashAddr decode enforcing prefix === 'ecash', type === 'p2pkh', and exact 20-byte Hash160.
 * Explicitly rejects P2SH with MALFORMED_INPUT: P2SH_NOT_SUPPORTED.
 */
export function validateCanonicalP2pkhAddress(address: string): ValidationResult<ValidatedP2pkhAddress> {
  if (typeof address !== 'string' || address.length === 0) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: 'Address must be a non-empty eCash CashAddr string.'
    })
  }
  if (hasLoneUtf16Surrogate(address)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_UNICODE',
      reason: 'Address contains a lone UTF-16 surrogate code unit.'
    })
  }
  if (address !== address.trim()) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: 'Address must not contain leading or trailing whitespace.'
    })
  }
  if (!isValidEcashAddress(address)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: 'Address failed @xolosarmy/tonalli-core eCash address validation.'
    })
  }

  let parsed: Address
  try {
    parsed = Address.fromCashAddress(address)
  } catch {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: 'Address failed strict CashAddr decoding.'
    })
  }

  if (parsed.prefix !== 'ecash') {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: `Address prefix must be "ecash" (received "${parsed.prefix}").`
    })
  }

  if (parsed.type === 'p2sh') {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: P2SH_NOT_SUPPORTED',
      reason: 'P2SH addresses (ecash:p...) are not supported for eCash message signing/verification.'
    })
  }

  if (parsed.type !== 'p2pkh') {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: `Address type must be P2PKH (received "${String(parsed.type)}").`
    })
  }

  const hash160Hex = parsed.hash.toLowerCase()
  if (!/^[0-9a-f]{40}$/.test(hash160Hex)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_ADDRESS',
      reason: 'Address Hash160 payload must be exactly 20 bytes.'
    })
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      rawAddress: address,
      canonicalAddress: parsed.toString().toLowerCase(),
      hash160Hex
    })
  })
}

export function validateCompressedPublicKeyHex(publicKey: string): ValidationResult<string> {
  if (typeof publicKey !== 'string') {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_PUBLIC_KEY',
      reason: 'Public key must be a string.'
    })
  }
  if (hasLoneUtf16Surrogate(publicKey)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_UNICODE',
      reason: 'Public key contains a lone UTF-16 surrogate code unit.'
    })
  }
  if (!/^(02|03)[0-9a-fA-F]{64}$/.test(publicKey)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_PUBLIC_KEY',
      reason: 'Public key must be a 66-character compressed hex string starting with 02 or 03.'
    })
  }
  return Object.freeze({ ok: true, value: publicKey.toLowerCase() })
}

const STRICT_BASE64_REGEX = /^[A-Za-z0-9+/]+={0,2}$/

export function validateCompactSignatureBase64(signature: string): ValidationResult<ValidatedSignature> {
  if (typeof signature !== 'string' || signature.length === 0) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_SIGNATURE',
      reason: 'Signature must be a non-empty Base64 string.'
    })
  }
  if (hasLoneUtf16Surrogate(signature)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_UNICODE',
      reason: 'Signature contains a lone UTF-16 surrogate code unit.'
    })
  }
  if (signature.length !== 88 || !STRICT_BASE64_REGEX.test(signature)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_SIGNATURE',
      reason: 'Signature must be a canonical 65-byte Base64 string (88 characters).'
    })
  }

  let binary: string
  try {
    binary = atob(signature)
  } catch {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_SIGNATURE',
      reason: 'Signature is not valid Base64.'
    })
  }

  if (binary.length !== 65) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_SIGNATURE',
      reason: `Decoded signature must be exactly 65 bytes (received ${binary.length}).`
    })
  }

  // Enforce canonical Base64 encoding (no non-zero unused padding bits).
  if (btoa(binary) !== signature) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_SIGNATURE',
      reason: 'Signature is not canonically Base64-encoded.'
    })
  }

  const bytes = new Uint8Array(65)
  for (let i = 0; i < 65; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }

  return Object.freeze({
    ok: true,
    value: Object.freeze({ base64: signature, bytes })
  })
}
