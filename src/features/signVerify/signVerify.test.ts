import { Address, signMsg, verifyMsg } from 'ecash-lib'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  DERIVATION_PROFILE_IDS,
  ECASH_STANDARD_899_PROFILE_ID,
  ECASH_STANDARD_PROFILE_ID,
  TONALLI_LEGACY_PROFILE_ID,
  deriveAccountPublicState,
  deriveSigningMetadata,
  type AccountPublicState,
  type DerivationProfileId
} from '../../services/derivationProfiles'
import { xolosWalletService } from '../../services/XolosWalletService'
import {
  ECASH_SIGNED_MESSAGE_PREFIX,
  MAX_MESSAGE_UTF8_BYTES,
  MAX_RECEIPT_JSON_UTF8_BYTES,
  PORTABLE_RECEIPT_FORMAT,
  PORTABLE_RECEIPT_SCHEME,
  PORTABLE_RECEIPT_VERSION,
  createConsentHandle,
  decodePortableReceiptJsonBytes,
  decodeRawMessageUtf8Bytes,
  executeConsentedSign,
  inspectMessageForConsent,
  parseStrictPortableReceipt,
  selfVerifySignedArtifact,
  serializePortableReceipt,
  validateCanonicalP2pkhAddress,
  validateRawMessage,
  verifyEcashSignedMessage,
  verifyPortableReceiptJson
} from './index'

// Synthetic BIP39 test mnemonics exclusively (standard public test vectors)
const SYNTHETIC_MNEMONIC_A =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const SYNTHETIC_MNEMONIC_B =
  'legal winner thank year wave sausage worth useful legal winner thank yellow'

type ServiceInternals = {
  wallet: unknown
  isReady: boolean
  decryptedMnemonic: string | null
  activeProfileId: DerivationProfileId
  activeAccountState: AccountPublicState | null
  hdAddressCache: unknown[]
  scanCache: unknown
  bumpSessionEpoch: () => void
}

const internals = xolosWalletService as unknown as ServiceInternals

const originalState = {
  wallet: internals.wallet,
  isReady: internals.isReady,
  decryptedMnemonic: internals.decryptedMnemonic,
  activeProfileId: internals.activeProfileId,
  activeAccountState: internals.activeAccountState,
  hdAddressCache: internals.hdAddressCache,
  scanCache: internals.scanCache
}

function activateSyntheticWallet(mnemonic: string, profileId: DerivationProfileId) {
  internals.wallet = { walletInfo: {} }
  internals.isReady = true
  internals.decryptedMnemonic = mnemonic
  internals.activeProfileId = profileId
  internals.activeAccountState = deriveAccountPublicState(mnemonic, profileId)
  internals.hdAddressCache = []
  internals.scanCache = null
  internals.bumpSessionEpoch()
}

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, String(value))
    },
    removeItem: (key: string) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Object.assign(internals, originalState)
  internals.bumpSessionEpoch()
})

describe('TW-SIGN-VERIFY-01 core cryptography, strict parser, and session security', () => {
  test('AC-01: Cashtab / ecash-lib canonical interoperability vector', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const snapshot = xolosWalletService.getSigningSessionSnapshot()
    expect(snapshot.isUnlocked).toBe(true)
    expect(snapshot.address).toBe('ecash:qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg')

    const message = 'Cashtab & Tonalli canonical interop test 2026'
    const signature = await xolosWalletService.signMessage(message)

    // Verify directly via ecash-lib verifyMsg
    expect(verifyMsg(message, signature, snapshot.address!, ECASH_SIGNED_MESSAGE_PREFIX)).toBe(true)

    // Verify via TW-SIGN-VERIFY-01 verifier
    const verified = verifyEcashSignedMessage({
      address: snapshot.address!,
      message,
      signature,
      expectedPublicKey: snapshot.publicKey!
    })
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.recoveredPublicKey).toBe(snapshot.publicKey)
      expect(verified.address).toBe(snapshot.address)
    }

    // Also verify a signature generated directly via ecash-lib signMsg
    const derived = deriveSigningMetadata(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID, 'receive', 0)
    const externalSig = signMsg(message, derived.privateKey, ECASH_SIGNED_MESSAGE_PREFIX)
    const verifiedExternal = verifyEcashSignedMessage({
      address: derived.address,
      message,
      signature: externalSig,
      expectedPublicKey: derived.publicKeyHex
    })
    expect(verifiedExternal.ok).toBe(true)
  })

  test('AC-02: Rejects P2SH (ecash:p...) with MALFORMED_INPUT: P2SH_NOT_SUPPORTED and rejects invalid addresses', () => {
    const p2shAddress = Address.p2sh(new Uint8Array(20).fill(0x22)).toString()
    expect(p2shAddress.startsWith('ecash:p')).toBe(true)

    const p2shRes = validateCanonicalP2pkhAddress(p2shAddress)
    expect(p2shRes.ok).toBe(false)
    if (!p2shRes.ok) {
      expect(p2shRes.code).toBe('MALFORMED_INPUT: P2SH_NOT_SUPPORTED')
    }

    // Non-ecash prefix, whitespace-padded, and malformed addresses fail closed
    for (const bad of [
      '',
      'bitcoincash:qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg',
      ' ecash:qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg ',
      'qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg',
      'ecash:invalidchecksum'
    ]) {
      const res = validateCanonicalP2pkhAddress(bad)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe('MALFORMED_INPUT: INVALID_ADDRESS')
      }
    }
  })

  test('AC-03: Rejects lone UTF-16 surrogates fail-closed (MALFORMED_INPUT: INVALID_UNICODE) and empty messages', () => {
    const loneHigh = `hello\uD800world`
    const loneLow = `hello\uDC00world`
    const reversedPair = `\uDC00\uD800`
    const validEmoji = `hello 🐕 world`

    for (const invalid of [loneHigh, loneLow, reversedPair]) {
      const res = validateRawMessage(invalid)
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe('MALFORMED_INPUT: INVALID_UNICODE')
      }
    }

    const emptyRes = validateRawMessage('')
    expect(emptyRes.ok).toBe(false)
    if (!emptyRes.ok) {
      expect(emptyRes.code).toBe('MALFORMED_INPUT: EMPTY_MESSAGE')
    }

    const emojiRes = validateRawMessage(validEmoji)
    expect(emojiRes.ok).toBe(true)
  })

  test('AC-04: Exact byte preservation (CRLF, peripheral spaces, no trim or Unicode normalization)', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const snapshot = xolosWalletService.getSigningSessionSnapshot()

    const exactMessage = '  Line 1\r\nLine 2\r\ncafe\u0301  '
    const signature = await xolosWalletService.signMessage(exactMessage)

    // Exact bytes verify
    expect(
      verifyEcashSignedMessage({
        address: snapshot.address!,
        message: exactMessage,
        signature
      }).ok
    ).toBe(true)

    // Trimmed, LF-normalized, or NFC-normalized variants MUST FAIL
    expect(
      verifyEcashSignedMessage({
        address: snapshot.address!,
        message: exactMessage.trim(),
        signature
      }).ok
    ).toBe(false)
    expect(
      verifyEcashSignedMessage({
        address: snapshot.address!,
        message: exactMessage.replace(/\r\n/g, '\n'),
        signature
      }).ok
    ).toBe(false)
    expect(
      verifyEcashSignedMessage({
        address: snapshot.address!,
        message: exactMessage.normalize('NFC'),
        signature
      }).ok
    ).toBe(false)
  })

  test('AC-05: 16,384-byte worst-case escaped JSON round-trip succeeds; >16,384 B and >102,400 B reject', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const snapshot = xolosWalletService.getSigningSessionSnapshot()

    // Worst-case JSON escape: 16,384 NUL bytes -> 98,304 bytes of \u0000 escapes + envelope < 102,400 bytes
    const maxEscapedMessage = '\u0000'.repeat(MAX_MESSAGE_UTF8_BYTES)
    const sig = await xolosWalletService.signMessage(maxEscapedMessage)
    const selfVerified = selfVerifySignedArtifact({
      address: snapshot.address!,
      publicKey: snapshot.publicKey!,
      rawMessage: maxEscapedMessage,
      signature: sig
    })

    expect(selfVerified.ok).toBe(true)
    if (selfVerified.ok) {
      const jsonByteLen = new TextEncoder().encode(selfVerified.receiptJson).length
      expect(jsonByteLen).toBeGreaterThan(98304)
      expect(jsonByteLen).toBeLessThanOrEqual(MAX_RECEIPT_JSON_UTF8_BYTES)
      expect(selfVerified.receipt.message).toBe(maxEscapedMessage)
    }

    // 16,385 bytes rejected
    const tooLargeMsg = validateRawMessage('a'.repeat(MAX_MESSAGE_UTF8_BYTES + 1))
    expect(tooLargeMsg.ok).toBe(false)
    if (!tooLargeMsg.ok) {
      expect(tooLargeMsg.code).toBe('MALFORMED_INPUT: MESSAGE_TOO_LARGE')
    }

    // > 102,400-byte receipt JSON rejected
    const tooLargeJson = `{"a":"${'x'.repeat(MAX_RECEIPT_JSON_UTF8_BYTES)}"}`
    const tooLargeReceipt = parseStrictPortableReceipt(tooLargeJson)
    expect(tooLargeReceipt.ok).toBe(false)
    if (!tooLargeReceipt.ok) {
      expect(tooLargeReceipt.code).toBe('MALFORMED_INPUT: RECEIPT_TOO_LARGE')
    }
  })

  test('AC-06 & P2-02: Strict lexical JSON parser rejects duplicate keys (raw & Unicode-escaped), forbidden keys, extra fields, and pubkey mismatch', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const snapshot = xolosWalletService.getSigningSessionSnapshot()
    const message = 'Receipt integrity check'
    const signature = await xolosWalletService.signMessage(message)

    const validReceipt = {
      format: PORTABLE_RECEIPT_FORMAT,
      version: PORTABLE_RECEIPT_VERSION,
      scheme: PORTABLE_RECEIPT_SCHEME,
      address: snapshot.address!,
      publicKey: snapshot.publicKey!,
      message,
      signature
    } as const

    // Valid receipt verifies cleanly
    const okJson = serializePortableReceipt(validReceipt)
    expect(verifyPortableReceiptJson(okJson).ok).toBe(true)

    // Raw duplicate key rejected
    const dupRaw = `{"format":"tonalli-signed-message","version":"1.0","scheme":"ecash-signed-message-secp256k1","address":"${snapshot.address}","publicKey":"${snapshot.publicKey}","message":"${message}","message":"tampered","signature":"${signature}"}`
    const dupRawRes = parseStrictPortableReceipt(dupRaw)
    expect(dupRawRes.ok).toBe(false)
    if (!dupRawRes.ok) expect(dupRawRes.code).toBe('MALFORMED_INPUT: DUPLICATE_JSON_KEY')

    // P2-02: Unicode-escaped duplicate key ("message" vs "\u006dessage") rejected
    const dupEscaped = `{"format":"tonalli-signed-message","version":"1.0","scheme":"ecash-signed-message-secp256k1","address":"${snapshot.address}","publicKey":"${snapshot.publicKey}","message":"${message}","\\u006dessage":"tampered","signature":"${signature}"}`
    const dupEscapedRes = parseStrictPortableReceipt(dupEscaped)
    expect(dupEscapedRes.ok).toBe(false)
    if (!dupEscapedRes.ok) expect(dupEscapedRes.code).toBe('MALFORMED_INPUT: DUPLICATE_JSON_KEY')

    // P2-02: Forbidden prototype keys (raw AND Unicode-escaped) rejected
    for (const badKey of [
      '__proto__',
      'constructor',
      'prototype',
      '\\u005f\\u005fproto\\u005f\\u005f',
      'constru\\u0063tor',
      'proto\\u0074ype'
    ]) {
      const jsonWithForbidden = `{"${badKey}":"x","format":"tonalli-signed-message","version":"1.0","scheme":"ecash-signed-message-secp256k1","address":"${snapshot.address}","publicKey":"${snapshot.publicKey}","message":"${message}","signature":"${signature}"}`
      const res = parseStrictPortableReceipt(jsonWithForbidden)
      expect(res.ok, badKey).toBe(false)
      if (!res.ok) expect(res.code).toBe('MALFORMED_INPUT: FORBIDDEN_JSON_KEY')
    }

    // Escaped lone surrogate in JSON string rejected
    const escapedSurrogateJson = `{"format":"tonalli-signed-message","version":"1.0","scheme":"ecash-signed-message-secp256k1","address":"${snapshot.address}","publicKey":"${snapshot.publicKey}","message":"bad\\uD800msg","signature":"${signature}"}`
    const surRes = parseStrictPortableReceipt(escapedSurrogateJson)
    expect(surRes.ok).toBe(false)
    if (!surRes.ok) expect(surRes.code).toBe('MALFORMED_INPUT: INVALID_UNICODE')

    // Extra field rejected
    const extraFieldJson = JSON.stringify({ ...validReceipt, extra: 'nope' })
    const extraRes = parseStrictPortableReceipt(extraFieldJson)
    expect(extraRes.ok).toBe(false)
    if (!extraRes.ok) expect(extraRes.code).toBe('MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA')

    // Unknown version rejected
    const badVersionJson = JSON.stringify({ ...validReceipt, version: '2.0' })
    const badVersionRes = parseStrictPortableReceipt(badVersionJson)
    expect(badVersionRes.ok).toBe(false)
    if (!badVersionRes.ok) expect(badVersionRes.code).toBe('MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA')

    // Mismatched publicKey (valid hex from another wallet, does not match recovered key / address)
    const otherDerived = deriveSigningMetadata(SYNTHETIC_MNEMONIC_B, ECASH_STANDARD_PROFILE_ID, 'receive', 0)
    const mismatchedPubKeyJson = serializePortableReceipt({
      ...validReceipt,
      publicKey: otherDerived.publicKeyHex
    })
    const mismatchRes = verifyPortableReceiptJson(mismatchedPubKeyJson)
    expect(mismatchRes.ok).toBe(false)
    if (!mismatchRes.ok) expect(mismatchRes.code).toBe('INVALID_SIGNATURE')
  })

  test('P1-01: sessionEpoch derives from canonical XolosWalletService lifecycle and exposes no secrets', () => {
    const events: number[] = []
    const unsub = xolosWalletService.subscribeSessionEpoch(() => {
      events.push(xolosWalletService.getSessionEpoch())
    })

    const initialEpoch = xolosWalletService.getSessionEpoch()
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const afterActivateEpoch = xolosWalletService.getSessionEpoch()
    expect(afterActivateEpoch).toBeGreaterThan(initialEpoch)

    const snap = xolosWalletService.getSigningSessionSnapshot()
    expect(snap.sessionEpoch).toBe(afterActivateEpoch)
    expect(snap.isUnlocked).toBe(true)
    // Snapshot must never leak mnemonic or private keys
    expect(JSON.stringify(snap)).not.toContain('abandon')

    // Clearing wallet increments epoch and locks snapshot
    xolosWalletService.clearStoredWallet()
    const afterClearEpoch = xolosWalletService.getSessionEpoch()
    expect(afterClearEpoch).toBeGreaterThan(afterActivateEpoch)
    expect(xolosWalletService.getSigningSessionSnapshot().isUnlocked).toBe(false)
    expect(events.length).toBeGreaterThanOrEqual(2)

    unsub()
  })

  test('P1-02: Canonical receive/0 identity respected across all three Tonalli derivation profiles', async () => {
    const expectedProfiles: DerivationProfileId[] = [
      ECASH_STANDARD_PROFILE_ID,
      ECASH_STANDARD_899_PROFILE_ID,
      TONALLI_LEGACY_PROFILE_ID
    ]
    expect(DERIVATION_PROFILE_IDS.length).toBe(3)

    const seenAddresses = new Set<string>()
    for (const profileId of expectedProfiles) {
      activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, profileId)
      const snapshot = xolosWalletService.getSigningSessionSnapshot()
      const expectedDerived = deriveSigningMetadata(SYNTHETIC_MNEMONIC_A, profileId, 'receive', 0)

      expect(snapshot.profileId).toBe(profileId)
      expect(snapshot.address).toBe(expectedDerived.address)
      expect(snapshot.publicKey).toBe(expectedDerived.publicKeyHex)
      expect(snapshot.hdPath).toBe(expectedDerived.hdPath)
      seenAddresses.add(snapshot.address!)

      const msg = `Profile canonical test: ${profileId}`
      const sig = await xolosWalletService.signMessage(msg)
      const selfVerify = selfVerifySignedArtifact({
        address: snapshot.address!,
        publicKey: snapshot.publicKey!,
        rawMessage: msg,
        signature: sig
      })
      expect(selfVerify.ok, profileId).toBe(true)
    }

    // All three profiles produce distinct canonical receive/0 addresses for the same seed
    expect(seenAddresses.size).toBe(3)
  })

  test('AC-09 & P1-04: Anti-TOCTOU pre-sign abort, in-flight stale discard, post-self-verify re-check, and one-shot consent', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const viewGen = 1

    // 1. Pre-sign TOCTOU: epoch changes before executeConsentedSign -> SIGN_ABORTED_STATE_CHANGED, 0 signMessage calls
    const created1 = createConsentHandle({
      rawMessage: 'Pre-sign TOCTOU',
      sessionSnapshot: xolosWalletService.getSigningSessionSnapshot(),
      viewGeneration: viewGen
    })
    expect(created1.ok).toBe(true)
    const signSpy1 = vi.spyOn(xolosWalletService, 'signMessage')
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_B, ECASH_STANDARD_PROFILE_ID)
    const res1 = await executeConsentedSign({
      handle: created1.ok ? created1.handle : (null as never),
      getLiveSnapshot: () => xolosWalletService.getSigningSessionSnapshot(),
      getViewGeneration: () => viewGen,
      signMessage: (m) => xolosWalletService.signMessage(m)
    })
    expect(res1.ok).toBe(false)
    if (!res1.ok) expect(res1.code).toBe('SIGN_ABORTED_STATE_CHANGED')
    expect(signSpy1).toHaveBeenCalledTimes(0)

    // 2. In-flight session change -> SIGN_DISCARDED_STALE_SESSION
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const created2 = createConsentHandle({
      rawMessage: 'In-flight TOCTOU',
      sessionSnapshot: xolosWalletService.getSigningSessionSnapshot(),
      viewGeneration: viewGen
    })
    expect(created2.ok).toBe(true)
    const res2 = await executeConsentedSign({
      handle: created2.ok ? created2.handle : (null as never),
      getLiveSnapshot: () => xolosWalletService.getSigningSessionSnapshot(),
      getViewGeneration: () => viewGen,
      signMessage: async (m) => {
        const sig = await xolosWalletService.signMessage(m)
        // Wallet locks/clears mid-flight before signing resolves
        xolosWalletService.clearStoredWallet()
        return sig
      }
    })
    expect(res2.ok).toBe(false)
    if (!res2.ok) expect(res2.code).toBe('SIGN_DISCARDED_STALE_SESSION')

    // 3. P1-04: One-shot consent prevents double-click / concurrent signing
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const created3 = createConsentHandle({
      rawMessage: 'One-shot double-click test',
      sessionSnapshot: xolosWalletService.getSigningSessionSnapshot(),
      viewGeneration: viewGen
    })
    expect(created3.ok).toBe(true)
    const handle3 = created3.ok ? created3.handle : (null as never)
    const signSpy3 = vi.fn((m: string) => xolosWalletService.signMessage(m))

    const [firstCall, secondCall] = await Promise.all([
      executeConsentedSign({
        handle: handle3,
        getLiveSnapshot: () => xolosWalletService.getSigningSessionSnapshot(),
        getViewGeneration: () => viewGen,
        signMessage: signSpy3
      }),
      executeConsentedSign({
        handle: handle3,
        getLiveSnapshot: () => xolosWalletService.getSigningSessionSnapshot(),
        getViewGeneration: () => viewGen,
        signMessage: signSpy3
      })
    ])

    expect(signSpy3).toHaveBeenCalledTimes(1)
    expect(firstCall.ok).toBe(true)
    expect(secondCall.ok).toBe(false)
    if (!secondCall.ok) expect(secondCall.code).toBe('SIGN_CONSENT_ALREADY_CONSUMED')

    // 4. P1-04: Post-self-verify session re-check discards result if session changed during self-verify
    let liveReads = 0
    const initialSnap = xolosWalletService.getSigningSessionSnapshot()
    const created4 = createConsentHandle({
      rawMessage: 'Post self-verify re-check',
      sessionSnapshot: initialSnap,
      viewGeneration: viewGen
    })
    expect(created4.ok).toBe(true)
    const res4 = await executeConsentedSign({
      handle: created4.ok ? created4.handle : (null as never),
      getLiveSnapshot: () => {
        liveReads += 1
        // 1st read = pre-sign, 2nd read = post-sign, 3rd read = post-self-verify (simulate stale!)
        if (liveReads >= 3) {
          return Object.freeze({ ...initialSnap, sessionEpoch: initialSnap.sessionEpoch + 1 })
        }
        return initialSnap
      },
      getViewGeneration: () => viewGen,
      signMessage: (m) => xolosWalletService.signMessage(m)
    })
    expect(res4.ok).toBe(false)
    if (!res4.ok) expect(res4.code).toBe('SIGN_DISCARDED_STALE_SESSION')
  })

  test('AC-10: Corrupted signature fails Mandatory Self-Verify Gate closed with SELF_VERIFY_FAILED', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const created = createConsentHandle({
      rawMessage: 'Self-verify failure test',
      sessionSnapshot: xolosWalletService.getSigningSessionSnapshot(),
      viewGeneration: 1
    })
    expect(created.ok).toBe(true)

    const res = await executeConsentedSign({
      handle: created.ok ? created.handle : (null as never),
      getLiveSnapshot: () => xolosWalletService.getSigningSessionSnapshot(),
      getViewGeneration: () => 1,
      signMessage: async () => btoa(String.fromCharCode(...new Uint8Array(65).fill(1)))
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.code).toBe('SELF_VERIFY_FAILED')
  })

  test('P2-01: inspectMessageForConsent surfaces Bidi, invisible, control, CRLF, and peripheral spaces without mutating bytes', () => {
    const tricky = ' \u202Eadmin\u200B\u0007\r\nend '
    const inspection = inspectMessageForConsent(tricky)

    expect(inspection.hasLeadingWhitespace).toBe(true)
    expect(inspection.hasTrailingWhitespace).toBe(true)
    expect(inspection.hasBidiControls).toBe(true)
    expect(inspection.hasInvisibleChars).toBe(true)
    expect(inspection.hasControlChars).toBe(true)
    expect(inspection.hasCrlf).toBe(true)
    expect(inspection.warningFlags.length).toBeGreaterThanOrEqual(4)

    // Concatenating raw tokens MUST reconstruct exact original string byte-for-byte
    const reconstructed = inspection.tokens.map((t) => t.raw).join('')
    expect(reconstructed).toBe(tricky)
  })

  test('FIX-01: Preserves leading UTF-8 BOM (0xEF 0xBB 0xBF -> U+FEFF) across decode, inspection, signing, self-verify, and receipt round-trip', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const snapshot = xolosWalletService.getSigningSessionSnapshot()

    const payloadBytes = new TextEncoder().encode('BOM exact payload\r\nline 2')
    const rawWithBomBytes = new Uint8Array(3 + payloadBytes.length)
    rawWithBomBytes.set([0xef, 0xbb, 0xbf], 0)
    rawWithBomBytes.set(payloadBytes, 3)

    // Raw message decoder preserves leading U+FEFF
    const decodedMessage = decodeRawMessageUtf8Bytes(rawWithBomBytes)
    expect(decodedMessage.charCodeAt(0)).toBe(0xfeff)
    expect(decodedMessage).toBe('\uFEFFBOM exact payload\r\nline 2')

    // Inspection explicitly surfaces leading BOM without mutating bytes
    const inspection = inspectMessageForConsent(decodedMessage)
    expect(inspection.hasLeadingBom).toBe(true)
    expect(inspection.hasInvisibleChars).toBe(true)
    expect(inspection.tokens[0]?.label).toBe('[BOM/ZWNBSP U+FEFF]')
    expect(inspection.tokens.map((t) => t.raw).join('')).toBe(decodedMessage)

    // Sign -> Self-Verify -> Serialize -> Decode Receipt JSON -> Verify Receipt
    const signature = await xolosWalletService.signMessage(decodedMessage)
    const selfVerified = selfVerifySignedArtifact({
      address: snapshot.address!,
      publicKey: snapshot.publicKey!,
      rawMessage: decodedMessage,
      signature
    })
    expect(selfVerified.ok).toBe(true)
    if (!selfVerified.ok) return

    const receiptBytes = new TextEncoder().encode(selfVerified.receiptJson)
    const decodedReceiptJson = decodePortableReceiptJsonBytes(receiptBytes)
    const reVerified = verifyPortableReceiptJson(decodedReceiptJson)
    expect(reVerified.ok).toBe(true)
    if (reVerified.ok) {
      expect(reVerified.receipt.message).toBe(decodedMessage)
      expect(reVerified.receipt.message.charCodeAt(0)).toBe(0xfeff)
    }

    // Stripping the leading BOM MUST invalidate the signature (INVALID_SIGNATURE)
    const strippedResult = verifyEcashSignedMessage({
      address: snapshot.address!,
      message: decodedMessage.slice(1),
      signature,
      expectedPublicKey: snapshot.publicKey!
    })
    expect(strippedResult.ok).toBe(false)
    if (!strippedResult.ok) expect(strippedResult.code).toBe('INVALID_SIGNATURE')

    // Adding a leading BOM to a non-BOM signed message MUST invalidate the signature (INVALID_SIGNATURE)
    const plainMsg = 'No BOM original'
    const plainSig = await xolosWalletService.signMessage(plainMsg)
    const addedBomResult = verifyEcashSignedMessage({
      address: snapshot.address!,
      message: `\uFEFF${plainMsg}`,
      signature: plainSig,
      expectedPublicKey: snapshot.publicKey!
    })
    expect(addedBomResult.ok).toBe(false)
    if (!addedBomResult.ok) expect(addedBomResult.code).toBe('INVALID_SIGNATURE')

    // Receipt JSON file with a raw leading UTF-8 BOM before '{' is rejected fail-closed per RFC 8259
    const bomPrefixedJsonBytes = new Uint8Array(3 + receiptBytes.length)
    bomPrefixedJsonBytes.set([0xef, 0xbb, 0xbf], 0)
    bomPrefixedJsonBytes.set(receiptBytes, 3)
    const bomJsonResult = parseStrictPortableReceipt(decodePortableReceiptJsonBytes(bomPrefixedJsonBytes))
    expect(bomJsonResult.ok).toBe(false)
    if (!bomJsonResult.ok) expect(bomJsonResult.code).toBe('MALFORMED_INPUT: INVALID_JSON')
  })

  test('Cashtab <=200 char synthetic cross-verification vector (ecash-standard-1899 receive/0)', async () => {
    activateSyntheticWallet(SYNTHETIC_MNEMONIC_A, ECASH_STANDARD_PROFILE_ID)
    const snapshot = xolosWalletService.getSigningSessionSnapshot()
    const message = 'Tonalli TW-SIGN-VERIFY-01 Cashtab interop vector (synthetic keypair)'
    expect(message.length).toBeLessThanOrEqual(200)

    const signature = await xolosWalletService.signMessage(message)
    expect(snapshot.address).toBe('ecash:qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg')
    expect(snapshot.publicKey).toBe('03ee1364cd7af3a9ffbbbd886388776a6f92a7b8dd986f6a8578885e4b856f7bfb')
    expect(verifyMsg(message, signature, snapshot.address!, ECASH_SIGNED_MESSAGE_PREFIX)).toBe(true)
    expect(
      verifyEcashSignedMessage({
        address: snapshot.address!,
        message,
        signature,
        expectedPublicKey: snapshot.publicKey!
      }).ok
    ).toBe(true)
  })
})
