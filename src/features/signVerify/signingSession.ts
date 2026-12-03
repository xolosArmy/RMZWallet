import type { DerivationProfileId } from '../../services/derivationProfiles'
import type { WalletSigningSessionSnapshot } from '../../services/XolosWalletService'
import type { PortableSignedMessageReceipt, SignVerifyErrorCode } from './constants'
import { selfVerifySignedArtifact } from './crypto'
import { validateCanonicalP2pkhAddress, validateCompressedPublicKeyHex, validateRawMessage } from './validation'

export type ConsentSnapshot = Readonly<{
  consentId: string
  capturedEpoch: number
  capturedViewGeneration: number
  expectedAccountId: string
  expectedAddress: string
  expectedPublicKey: string
  expectedProfileId: DerivationProfileId
  expectedHdPath: string
  rawMessage: string
  messageByteLength: number
  messageSha256Hex: string
}>

export type OneShotConsentHandle = {
  readonly snapshot: ConsentSnapshot
  isConsumed(): boolean
  /**
   * Atomically consumes the one-shot consent flag. Returns true only on the first call.
   */
  tryConsume(): boolean
}

export type CreateConsentResult =
  | Readonly<{ ok: true; handle: OneShotConsentHandle }>
  | Readonly<{ ok: false; code: SignVerifyErrorCode; reason: string }>

export type ConsentedSignSuccess = Readonly<{
  ok: true
  signature: string
  receipt: PortableSignedMessageReceipt
  receiptJson: string
  messageSha256Hex: string
  messageByteLength: number
  capturedEpoch: number
  capturedAccountId: string
}>

export type ConsentedSignFailure = Readonly<{
  ok: false
  code: SignVerifyErrorCode
  reason: string
}>

export type ConsentedSignResult = ConsentedSignSuccess | ConsentedSignFailure

let consentSequence = 0

export function createConsentHandle(input: {
  rawMessage: string
  sessionSnapshot: WalletSigningSessionSnapshot
  viewGeneration: number
}): CreateConsentResult {
  const { rawMessage, sessionSnapshot, viewGeneration } = input
  const msgCheck = validateRawMessage(rawMessage)
  if (!msgCheck.ok) return msgCheck

  if (
    !sessionSnapshot.isReady ||
    !sessionSnapshot.isUnlocked ||
    !sessionSnapshot.accountId ||
    !sessionSnapshot.address ||
    !sessionSnapshot.publicKey ||
    !sessionSnapshot.hdPath
  ) {
    return Object.freeze({
      ok: false,
      code: 'WALLET_LOCKED',
      reason: 'Wallet must be unlocked and ready before preparing a signing consent.'
    })
  }

  const addrCheck = validateCanonicalP2pkhAddress(sessionSnapshot.address)
  if (!addrCheck.ok) return addrCheck

  const pkCheck = validateCompressedPublicKeyHex(sessionSnapshot.publicKey)
  if (!pkCheck.ok) return pkCheck

  consentSequence += 1
  const snapshot: ConsentSnapshot = Object.freeze({
    consentId: `consent-${sessionSnapshot.sessionEpoch}-${viewGeneration}-${consentSequence}`,
    capturedEpoch: sessionSnapshot.sessionEpoch,
    capturedViewGeneration: viewGeneration,
    expectedAccountId: sessionSnapshot.accountId,
    expectedAddress: addrCheck.value.canonicalAddress,
    expectedPublicKey: pkCheck.value,
    expectedProfileId: sessionSnapshot.profileId,
    expectedHdPath: sessionSnapshot.hdPath,
    rawMessage: msgCheck.value.rawMessage,
    messageByteLength: msgCheck.value.byteLength,
    messageSha256Hex: msgCheck.value.sha256Hex
  })

  let consumed = false
  const handle: OneShotConsentHandle = Object.freeze({
    snapshot,
    isConsumed: () => consumed,
    tryConsume: () => {
      if (consumed) return false
      consumed = true
      return true
    }
  })

  return Object.freeze({ ok: true, handle })
}

export function doesSessionMatchConsent(
  liveSnapshot: WalletSigningSessionSnapshot,
  liveViewGeneration: number,
  consent: ConsentSnapshot
): boolean {
  if (!liveSnapshot.isReady || !liveSnapshot.isUnlocked) return false
  if (liveSnapshot.sessionEpoch !== consent.capturedEpoch) return false
  if (liveViewGeneration !== consent.capturedViewGeneration) return false
  if (liveSnapshot.accountId !== consent.expectedAccountId) return false
  if (liveSnapshot.address?.toLowerCase() !== consent.expectedAddress.toLowerCase()) return false
  if (liveSnapshot.publicKey?.toLowerCase() !== consent.expectedPublicKey.toLowerCase()) return false
  if (liveSnapshot.profileId !== consent.expectedProfileId) return false
  if (liveSnapshot.hdPath !== consent.expectedHdPath) return false
  return true
}

/**
 * Executes a consented signing flow with:
 * - P1-04: Atomic one-shot consent consumption (double-click / concurrency safe)
 * - Synchronous pre-sign TOCTOU check (aborts with SIGN_ABORTED_STATE_CHANGED)
 * - Immediate post-sign session check (discards with SIGN_DISCARDED_STALE_SESSION)
 * - Mandatory Self-Verify Gate (canonical verify + JSON round-trip; fails closed with SELF_VERIFY_FAILED)
 * - P1-04: Post-self-verify session check before returning signature/receipt to UI
 */
export async function executeConsentedSign(input: {
  handle: OneShotConsentHandle
  getLiveSnapshot: () => WalletSigningSessionSnapshot
  getViewGeneration: () => number
  signMessage: (rawMessage: string) => Promise<string>
}): Promise<ConsentedSignResult> {
  const { handle, getLiveSnapshot, getViewGeneration, signMessage } = input
  const { snapshot } = handle

  // P1-04: Consume one-shot consent token atomically BEFORE any async boundary.
  if (!handle.tryConsume()) {
    return Object.freeze({
      ok: false,
      code: 'SIGN_CONSENT_ALREADY_CONSUMED',
      reason: 'Consent token has already been used. Open a fresh confirmation to sign again.'
    })
  }

  // Synchronous pre-sign TOCTOU guard
  const liveBefore = getLiveSnapshot()
  const viewGenBefore = getViewGeneration()
  if (!doesSessionMatchConsent(liveBefore, viewGenBefore, snapshot)) {
    return Object.freeze({
      ok: false,
      code: 'SIGN_ABORTED_STATE_CHANGED',
      reason: 'Wallet session, lock state, or active identity changed before signing.'
    })
  }

  let signature: string
  try {
    signature = await signMessage(snapshot.rawMessage)
  } catch (err) {
    const liveOnErr = getLiveSnapshot()
    const viewGenOnErr = getViewGeneration()
    if (!doesSessionMatchConsent(liveOnErr, viewGenOnErr, snapshot)) {
      return Object.freeze({
        ok: false,
        code: 'SIGN_DISCARDED_STALE_SESSION',
        reason: 'Wallet session changed while signing was in progress.'
      })
    }
    return Object.freeze({
      ok: false,
      code: 'WALLET_LOCKED',
      reason: err instanceof Error ? err.message : 'Signing failed in wallet service.'
    })
  }

  // Immediate post-sign session check (discard stale output)
  const liveAfterSign = getLiveSnapshot()
  const viewGenAfterSign = getViewGeneration()
  if (!doesSessionMatchConsent(liveAfterSign, viewGenAfterSign, snapshot)) {
    return Object.freeze({
      ok: false,
      code: 'SIGN_DISCARDED_STALE_SESSION',
      reason: 'Wallet session or identity changed during signing; signature discarded.'
    })
  }

  // Mandatory Self-Verify Gate (canonical verify + TW-MSG-V1 JSON round-trip)
  const selfVerify = selfVerifySignedArtifact({
    address: snapshot.expectedAddress,
    publicKey: snapshot.expectedPublicKey,
    rawMessage: snapshot.rawMessage,
    signature
  })
  if (!selfVerify.ok) {
    return selfVerify
  }

  // P1-04: Final session re-check after self-verification before exposing output
  const liveFinal = getLiveSnapshot()
  const viewGenFinal = getViewGeneration()
  if (!doesSessionMatchConsent(liveFinal, viewGenFinal, snapshot)) {
    return Object.freeze({
      ok: false,
      code: 'SIGN_DISCARDED_STALE_SESSION',
      reason: 'Wallet session changed during self-verification; result discarded.'
    })
  }

  return Object.freeze({
    ok: true,
    signature,
    receipt: selfVerify.receipt,
    receiptJson: selfVerify.receiptJson,
    messageSha256Hex: selfVerify.messageSha256Hex,
    messageByteLength: selfVerify.messageByteLength,
    capturedEpoch: snapshot.capturedEpoch,
    capturedAccountId: snapshot.expectedAccountId
  })
}
