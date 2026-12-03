// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { signMsg } from 'ecash-lib'
import SignVerify from './SignVerify'
import {
  ECASH_STANDARD_PROFILE_ID,
  TONALLI_LEGACY_PROFILE_ID,
  deriveAccountPublicState,
  deriveSigningMetadata,
  type AccountPublicState,
  type DerivationProfileId
} from '../services/derivationProfiles'
import { xolosWalletService } from '../services/XolosWalletService'
import {
  ECASH_SIGNED_MESSAGE_PREFIX,
  PORTABLE_RECEIPT_FORMAT,
  PORTABLE_RECEIPT_SCHEME,
  PORTABLE_RECEIPT_VERSION,
  serializePortableReceipt
} from '../features/signVerify'

vi.mock('../components/TopBar', () => ({ default: () => <div data-testid="topbar-mock">TopBar</div> }))

const SYNTHETIC_MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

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

function activateSyntheticWallet(profileId: DerivationProfileId = ECASH_STANDARD_PROFILE_ID) {
  internals.wallet = { walletInfo: {} }
  internals.isReady = true
  internals.decryptedMnemonic = SYNTHETIC_MNEMONIC
  internals.activeProfileId = profileId
  internals.activeAccountState = deriveAccountPublicState(SYNTHETIC_MNEMONIC, profileId)
  internals.hdAddressCache = []
  internals.scanCache = null
  internals.bumpSessionEpoch()
}

function lockSyntheticWallet() {
  internals.decryptedMnemonic = null
  internals.isReady = false
  internals.activeAccountState = null
  internals.wallet = null
  internals.bumpSessionEpoch()
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Object.assign(internals, originalState)
  internals.bumpSessionEpoch()
})

describe('SignVerify route UI & security integration', () => {
  test('AC-11: User cancellation in consent modal results in 0 signMessage calls', () => {
    activateSyntheticWallet()
    const signSpy = vi.spyOn(xolosWalletService, 'signMessage')

    render(
      <MemoryRouter initialEntries={['/sign-verify']}>
        <SignVerify />
      </MemoryRouter>
    )

    fireEvent.change(screen.getByTestId('sign-message-input'), {
      target: { value: 'Do not sign this' }
    })
    fireEvent.click(screen.getByTestId('open-sign-consent-button'))

    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.click(screen.getByTestId('cancel-sign-button'))

    expect(screen.queryByRole('dialog')).toBeNull()
    expect(signSpy).toHaveBeenCalledTimes(0)
  })

  test('AC-12 & P1-03: Verify tab works offline with 0 XEC, locked wallet, 0 network calls, and shows authority disclaimer', () => {
    lockSyntheticWallet()

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('NETWORK_MUST_NOT_BE_CALLED')
    })

    const derived = deriveSigningMetadata(SYNTHETIC_MNEMONIC, ECASH_STANDARD_PROFILE_ID, 'receive', 0)
    const crlfMessage = 'Line one\r\nLine two\r\nExact CRLF'
    const sig = signMsg(crlfMessage, derived.privateKey, ECASH_SIGNED_MESSAGE_PREFIX)
    const receiptJson = serializePortableReceipt({
      format: PORTABLE_RECEIPT_FORMAT,
      version: PORTABLE_RECEIPT_VERSION,
      scheme: PORTABLE_RECEIPT_SCHEME,
      address: derived.address,
      publicKey: derived.publicKeyHex,
      message: crlfMessage,
      signature: sig
    })

    render(
      <MemoryRouter initialEntries={['/sign-verify']}>
        <SignVerify />
      </MemoryRouter>
    )

    // Defaults to Verify tab when wallet is locked and displays authority/replay disclaimer
    expect(screen.getByTestId('verify-authority-disclaimer').textContent).toContain(
      'No otorga autoridad organizacional'
    )

    fireEvent.change(screen.getByTestId('receipt-json-input'), {
      target: { value: receiptJson }
    })
    fireEvent.click(screen.getByTestId('verify-receipt-button'))

    const resultEl = screen.getByTestId('receipt-verify-result')
    expect(resultEl.textContent).toContain('VÁLIDA')
    expect(resultEl.textContent).toContain(derived.address)
    // Exact CRLF preserved in immutable preview (never routed through textarea)
    expect(screen.getByTestId('verify-receipt-immutable-message').textContent).toBe(crlfMessage)
    // Zero network calls originated by Sign & Verify
    expect(fetchSpy).toHaveBeenCalledTimes(0)
  })

  test('AC-13: Ignores URL query and hash parameters (zero prefill, zero auto-sign)', () => {
    activateSyntheticWallet()
    const signSpy = vi.spyOn(xolosWalletService, 'signMessage')

    render(
      <MemoryRouter
        initialEntries={[
          '/sign-verify?message=injected&address=ecash:qrwzys2q6xq98vwz0kjn6ulu5m6yljr5fyc909kalg&autosign=true#payload=evil'
        ]}
      >
        <SignVerify />
      </MemoryRouter>
    )

    const textarea = screen.getByTestId('sign-message-input') as HTMLTextAreaElement
    expect(textarea.value).toBe('')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(signSpy).toHaveBeenCalledTimes(0)
  })

  test('P1-05: Immediately clears signed results after successful signature when wallet locks or switches profile', async () => {
    activateSyntheticWallet(ECASH_STANDARD_PROFILE_ID)

    render(
      <MemoryRouter initialEntries={['/sign-verify']}>
        <SignVerify />
      </MemoryRouter>
    )

    fireEvent.change(screen.getByTestId('sign-message-input'), {
      target: { value: 'Sensitive signed output' }
    })
    fireEvent.click(screen.getByTestId('open-sign-consent-button'))
    fireEvent.click(screen.getByTestId('confirm-sign-button'))

    await waitFor(() => {
      expect(screen.getByTestId('signed-result-panel')).toBeTruthy()
    })

    // Switch derivation profile -> previous signed result MUST disappear immediately
    act(() => {
      activateSyntheticWallet(TONALLI_LEGACY_PROFILE_ID)
    })

    await waitFor(() => {
      expect(screen.queryByTestId('signed-result-panel')).toBeNull()
    })

    // Sign again under legacy profile, then lock wallet -> result MUST disappear immediately
    fireEvent.click(screen.getByTestId('open-sign-consent-button'))
    fireEvent.click(screen.getByTestId('confirm-sign-button'))

    await waitFor(() => {
      expect(screen.getByTestId('signed-result-panel')).toBeTruthy()
    })

    act(() => {
      lockSyntheticWallet()
    })

    await waitFor(() => {
      expect(screen.queryByTestId('signed-result-panel')).toBeNull()
      expect(screen.getByTestId('sign-wallet-locked')).toBeTruthy()
    })
  })

  test('P2-01 & 200-char Cashtab UX notice: Consent modal renders Bidi/invisible warnings and >200 char notice without mutating bytes', async () => {
    activateSyntheticWallet(ECASH_STANDARD_PROFILE_ID)
    const signSpy = vi.spyOn(xolosWalletService, 'signMessage')

    render(
      <MemoryRouter initialEntries={['/sign-verify']}>
        <SignVerify />
      </MemoryRouter>
    )

    const longTrickyMsg = ` \u202E${'A'.repeat(205)}\u200B `
    fireEvent.change(screen.getByTestId('sign-message-input'), {
      target: { value: longTrickyMsg }
    })

    // Non-blocking >200 char notice displayed
    expect(screen.getByTestId('cashtab-200-notice').textContent).toContain('200')

    fireEvent.click(screen.getByTestId('open-sign-consent-button'))
    expect(screen.getByTestId('consent-visual-warnings')).toBeTruthy()
    expect(screen.getByTestId('consent-inspected-message').textContent).toContain('[RLO U+202E]')
    expect(screen.getByTestId('consent-inspected-message').textContent).toContain('[ZWSP U+200B]')
    expect(screen.getByTestId('consent-inspected-message').textContent).toContain('[SPACE]')

    fireEvent.click(screen.getByTestId('confirm-sign-button'))

    await waitFor(() => {
      expect(screen.getByTestId('signed-result-panel')).toBeTruthy()
    })

    // Exact unmodified bytes passed to signMessage
    expect(signSpy).toHaveBeenCalledWith(longTrickyMsg)
  })

  test('FIX-01 UI: Raw file starting with UTF-8 BOM preserves U+FEFF through sign modal, receipt, and verify', async () => {
    activateSyntheticWallet(ECASH_STANDARD_PROFILE_ID)
    const signSpy = vi.spyOn(xolosWalletService, 'signMessage')

    render(
      <MemoryRouter initialEntries={['/sign-verify']}>
        <SignVerify />
      </MemoryRouter>
    )

    const payload = new TextEncoder().encode('BOM UI file\r\nsecond line')
    const bomBytes = new Uint8Array(3 + payload.length)
    bomBytes.set([0xef, 0xbb, 0xbf], 0)
    bomBytes.set(payload, 3)

    const bomFile = new File([bomBytes], 'bom-message.txt', { type: 'text/plain' })
    Object.defineProperty(bomFile, 'arrayBuffer', {
      value: async () => bomBytes.buffer.slice(bomBytes.byteOffset, bomBytes.byteOffset + bomBytes.byteLength)
    })

    fireEvent.change(screen.getByTestId('sign-file-upload'), {
      target: { files: [bomFile] }
    })

    await waitFor(() => {
      expect(screen.getByTestId('sign-immutable-file-preview')).toBeTruthy()
    })
    expect(screen.getByTestId('sign-immutable-file-preview').textContent?.charCodeAt(0)).toBe(0xfeff)

    fireEvent.click(screen.getByTestId('open-sign-consent-button'))
    expect(screen.getByTestId('consent-inspected-message').textContent).toContain('[BOM/ZWNBSP U+FEFF]')
    expect(screen.getByTestId('consent-visual-warnings').textContent).toContain('U+FEFF')

    fireEvent.click(screen.getByTestId('confirm-sign-button'))
    await waitFor(() => {
      expect(screen.getByTestId('signed-result-panel')).toBeTruthy()
    })

    const expectedExact = '\uFEFFBOM UI file\r\nsecond line'
    expect(signSpy).toHaveBeenCalledWith(expectedExact)

    const receiptJson = screen.getByTestId('signed-receipt-output').textContent ?? ''

    // Switch to Verify tab and verify the generated receipt
    fireEvent.click(screen.getByTestId('tab-verify'))
    fireEvent.change(screen.getByTestId('receipt-json-input'), {
      target: { value: receiptJson }
    })
    fireEvent.click(screen.getByTestId('verify-receipt-button'))

    expect(screen.getByTestId('receipt-verify-result').textContent).toContain('VALID_SIGNATURE')
    expect(screen.getByTestId('verify-receipt-immutable-message').textContent).toBe(expectedExact)
  })

  test('FIX-02 UI: Modifying any input in Manual or Receipt mode immediately removes VALID_SIGNATURE and guards async races', async () => {
    lockSyntheticWallet()

    const derived = deriveSigningMetadata(SYNTHETIC_MNEMONIC, ECASH_STANDARD_PROFILE_ID, 'receive', 0)
    const msg = 'Freshness check message'
    const sig = signMsg(msg, derived.privateKey, ECASH_SIGNED_MESSAGE_PREFIX)
    const receiptJson = serializePortableReceipt({
      format: PORTABLE_RECEIPT_FORMAT,
      version: PORTABLE_RECEIPT_VERSION,
      scheme: PORTABLE_RECEIPT_SCHEME,
      address: derived.address,
      publicKey: derived.publicKeyHex,
      message: msg,
      signature: sig
    })

    render(
      <MemoryRouter initialEntries={['/sign-verify']}>
        <SignVerify />
      </MemoryRouter>
    )

    // 1. Receipt mode: verify -> VALID_SIGNATURE -> edit 1 char -> badge disappears immediately
    fireEvent.change(screen.getByTestId('receipt-json-input'), { target: { value: receiptJson } })
    fireEvent.click(screen.getByTestId('verify-receipt-button'))
    expect(screen.getByTestId('receipt-verify-result').textContent).toContain('VALID_SIGNATURE')

    fireEvent.change(screen.getByTestId('receipt-json-input'), { target: { value: `${receiptJson} ` } })
    expect(screen.queryByTestId('receipt-verify-result')).toBeNull()

    // 2. Receipt mode async file upload race: slow file A superseded by manual edit MUST NOT publish stale result
    let resolveSlowFile!: (buf: ArrayBuffer) => void
    const slowFile = new File([receiptJson], 'slow-receipt.json', { type: 'application/json' })
    Object.defineProperty(slowFile, 'arrayBuffer', {
      value: () =>
        new Promise<ArrayBuffer>((resolve) => {
          resolveSlowFile = resolve
        })
    })
    fireEvent.change(screen.getByTestId('receipt-file-upload'), { target: { files: [slowFile] } })
    // User edits textarea before slow file resolves -> invalidates slow file's requestId
    fireEvent.change(screen.getByTestId('receipt-json-input'), { target: { value: '{"edited":true}' } })
    const receiptBuf = new TextEncoder().encode(receiptJson).buffer
    await act(async () => {
      resolveSlowFile(receiptBuf)
      await Promise.resolve()
    })
    expect(screen.queryByTestId('receipt-verify-result')).toBeNull()

    // 3. Manual mode: obtain VALID_SIGNATURE, then test 1-char edit on message, address, signature, publicKey, and mode switch
    fireEvent.click(screen.getByTestId('verify-mode-manual'))
    const fillAndVerifyManual = () => {
      fireEvent.change(screen.getByTestId('manual-address-input'), { target: { value: derived.address } })
      fireEvent.change(screen.getByTestId('manual-pubkey-input'), { target: { value: derived.publicKeyHex } })
      fireEvent.change(screen.getByTestId('manual-message-input'), { target: { value: msg } })
      fireEvent.change(screen.getByTestId('manual-signature-input'), { target: { value: sig } })
      fireEvent.click(screen.getByTestId('verify-manual-button'))
      expect(screen.getByTestId('manual-verify-result').textContent).toContain('VALID_SIGNATURE')
    }

    // Edit 1 char in message
    fillAndVerifyManual()
    fireEvent.change(screen.getByTestId('manual-message-input'), { target: { value: `${msg}!` } })
    expect(screen.queryByTestId('manual-verify-result')).toBeNull()

    // Edit 1 char in address
    fillAndVerifyManual()
    fireEvent.change(screen.getByTestId('manual-address-input'), { target: { value: `${derived.address}x` } })
    expect(screen.queryByTestId('manual-verify-result')).toBeNull()

    // Edit 1 char in signature
    fillAndVerifyManual()
    fireEvent.change(screen.getByTestId('manual-signature-input'), { target: { value: `${sig}A` } })
    expect(screen.queryByTestId('manual-verify-result')).toBeNull()

    // Edit 1 char in optional publicKey
    fillAndVerifyManual()
    fireEvent.change(screen.getByTestId('manual-pubkey-input'), { target: { value: `${derived.publicKeyHex}0` } })
    expect(screen.queryByTestId('manual-verify-result')).toBeNull()

    // Upload a new raw file immediately clears VALID_SIGNATURE
    fillAndVerifyManual()
    const newMsgBytes = new TextEncoder().encode('Replacement file message')
    const newMsgFile = new File([newMsgBytes], 'new.txt', { type: 'text/plain' })
    Object.defineProperty(newMsgFile, 'arrayBuffer', {
      value: async () => newMsgBytes.buffer
    })
    fireEvent.change(screen.getByTestId('manual-file-upload'), { target: { files: [newMsgFile] } })
    expect(screen.queryByTestId('manual-verify-result')).toBeNull()
    await waitFor(() => {
      expect(screen.getByTestId('manual-immutable-file-message').textContent).toBe('Replacement file message')
    })
    expect(screen.queryByTestId('manual-verify-result')).toBeNull()
  })
})
