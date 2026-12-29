// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import SendXEC from './SendXEC'

const destination = 'ecash:qp63uahgrxged4z5jswyt5dn5v3lzsem6cacy2kzvq'
const quote = { networkFeeSats: 411, totalCostSats: 12511 }
const estimateXecSend = vi.fn()
const sendXEC = vi.fn()
const resolveRecipient = vi.fn()
let initialized = true

vi.mock('../components/TopBar', () => ({ default: () => null }))
vi.mock('../hooks/useAliasResolution', () => ({
  useAliasResolution: (address: string) => resolveRecipient(address)
}))
vi.mock('../context/useWallet', () => ({
  useWallet: () => ({
    initialized, backupVerified: true, loading: false,
    balance: { xec: 50000n }, estimateXecSend, sendXEC
  })
}))

function renderForm(prefill = '') {
  const query = new URLSearchParams({ to: destination, msg: prefill })
  render(<MemoryRouter initialEntries={['/send-xec?' + query]}><SendXEC /></MemoryRouter>)
  const message = screen.getByLabelText('Mensaje público OP_RETURN') as HTMLTextAreaElement
  const amount = screen.getByLabelText('Monto XEC')
  const submit = screen.getByRole('button', { name: 'Enviar' }) as HTMLButtonElement
  fireEvent.change(amount, { target: { value: '66' } })
  return { message, amount, submit }
}

describe('/send-xec public message', () => {
  beforeEach(() => {
    initialized = true
    resolveRecipient.mockReset().mockReturnValue({
      status: 'confirmed', inputType: 'ecash-address', resolvedAddress: destination
    })
    estimateXecSend.mockReset().mockResolvedValue(quote)
    sendXEC.mockReset().mockResolvedValue('f'.repeat(64))
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('explains how to unlock the wallet when an estimate cannot start', () => {
    initialized = false
    const { submit } = renderForm()
    expect(screen.getByRole('link', { name: 'desbloquea tu wallet' }).getAttribute('href')).toBe('/onboarding/unlock')
    expect(submit.disabled).toBe(true)
    expect(estimateXecSend).not.toHaveBeenCalled()
  })

  it('times out a pending quote, preserves the treasury fee and ignores late results', async () => {
    vi.useFakeTimers()
    let resolve!: (value: typeof quote) => void
    estimateXecSend.mockReturnValueOnce(new Promise(done => { resolve = done }))
    const { submit } = renderForm('Bonjour')
    expect(screen.getByText('Calculando…')).toBeTruthy()
    expect(screen.getByText('55.00 XEC')).toBeTruthy()
    await act(async () => vi.advanceTimersByTimeAsync(15000).then(() => undefined))
    await act(async () => resolve(quote))
    expect(submit.disabled).toBe(true)
    expect(screen.queryByText('125.11 XEC')).toBeNull()
    await act(async () => { fireEvent.click(screen.getByText('Reintentar estimación')) })
    expect(screen.getByText('125.11 XEC')).toBeTruthy()
    expect(sendXEC).not.toHaveBeenCalled()
  })

  it('preserves Unicode, whitespace and long prefilled replies for both quoting and sending', async () => {
    const text = '  Réponse 🐾\n' + 'a'.repeat(150) + '  '
    const { message, submit } = renderForm(text)
    expect(message.value).toBe(text)
    expect(screen.getByText('168 / 218 bytes UTF-8')).toBeTruthy()
    await screen.findByText('125.11 XEC')
    expect(estimateXecSend).toHaveBeenCalledWith(6600, text)
    fireEvent.click(submit)
    await screen.findByText('Transaction successful!')
    expect(sendXEC).toHaveBeenCalledWith(destination, 6600, text)
  })

  it('leaves an oversized prefill editable and blocks even a direct submit until it fits', async () => {
    const exact = 'é'.repeat(107) + '🐾'
    const { message, submit } = renderForm(exact + '!')
    expect(message.value).toBe(exact + '!')
    expect(message.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('alert').id).toBe(message.getAttribute('aria-errormessage'))
    expect(screen.getByText('219 / 218 bytes UTF-8')).toBeTruthy()
    expect(submit.disabled).toBe(true)
    fireEvent.submit(submit.form!)
    expect(estimateXecSend).not.toHaveBeenCalled()
    expect(sendXEC).not.toHaveBeenCalled()

    fireEvent.change(message, { target: { value: exact } })
    expect(screen.getByText('218 / 218 bytes UTF-8')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    await screen.findByText('125.11 XEC')
    expect(submit.disabled).toBe(false)
    expect(estimateXecSend).toHaveBeenCalledWith(6600, exact)
  })

  it('invalidates the previous quote on edit and ignores late responses after an overflow', async () => {
    const { message, amount, submit } = renderForm()
    await screen.findByText('125.11 XEC')
    let resolve!: (value: typeof quote) => void
    estimateXecSend.mockReturnValueOnce(new Promise((done) => { resolve = done }))
    fireEvent.change(amount, { target: { value: '99' } })
    expect(submit.disabled).toBe(true)
    expect(screen.queryByText('125.11 XEC')).toBeNull()
    fireEvent.submit(submit.form!)
    fireEvent.change(message, { target: { value: '🐾'.repeat(55) } })
    await act(async () => resolve(quote))
    expect(screen.getByText('220 / 218 bytes UTF-8')).toBeTruthy()
    expect(screen.queryByText('125.11 XEC')).toBeNull()
    expect(estimateXecSend).toHaveBeenCalledTimes(2)
    expect(sendXEC).not.toHaveBeenCalled()
  })

  it('blocks a previous recipient during alias debounce and accepts the matching normalized alias', async () => {
    const { submit } = renderForm()
    await screen.findByText('125.11 XEC')
    const recipient = screen.getByLabelText(/Destino/)
    fireEvent.change(recipient, { target: { value: 'new.xec' } })
    expect(submit.disabled).toBe(true)
    fireEvent.submit(submit.form!)
    resolveRecipient.mockReturnValue({
      status: 'confirmed', inputType: 'alias', alias: 'old.xec', resolvedAddress: destination
    })
    fireEvent.change(recipient, { target: { value: 'newer.xec' } })
    expect(screen.queryByText('Alias confirmado')).toBeNull()
    expect(submit.disabled).toBe(true)
    fireEvent.submit(submit.form!)
    expect(sendXEC).not.toHaveBeenCalled()
    fireEvent.change(recipient, { target: { value: ' OLD ' } })
    expect(submit.disabled).toBe(false)
    fireEvent.click(submit)
    await screen.findByText('Transaction successful!')
    expect(sendXEC).toHaveBeenCalledWith(destination, 6600, '')
  })

  it('blocks a P2SH recipient before submitting to the P2PKH-only wallet', async () => {
    const { submit } = renderForm('Bonjour')
    await screen.findByText('125.11 XEC')
    const p2sh = 'ecash:pz46h2at4w46h2at4w46h2at4w46h2at4vhrd53af2'
    resolveRecipient.mockReturnValue({
      status: 'confirmed', inputType: 'ecash-address', resolvedAddress: p2sh
    })
    fireEvent.change(screen.getByLabelText(/Destino/), { target: { value: p2sh } })
    expect(screen.getByRole('alert').textContent).toContain('P2PKH')
    expect(submit.disabled).toBe(true)
    fireEvent.submit(submit.form!)
    expect(sendXEC).not.toHaveBeenCalled()
  })

  it('retries a failed estimate without triggering a payment and supports an empty message', async () => {
    estimateXecSend.mockRejectedValueOnce(new Error('Sin conexión'))
    const { submit } = renderForm()
    const retry = await screen.findByRole('button', { name: 'Reintentar estimación' })
    expect(submit.disabled).toBe(true)
    fireEvent.click(retry)
    await screen.findByText('125.11 XEC')
    expect(sendXEC).not.toHaveBeenCalled()
    fireEvent.click(submit)
    await screen.findByText('Transaction successful!')
    expect(sendXEC).toHaveBeenCalledWith(destination, 6600, '')
  })
})
