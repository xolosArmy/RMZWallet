// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { Address, toHex } from 'ecash-lib'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { XEC_TONALLI_TREASURY_ADDRESS as treasury } from '../config/xecFees'
import { prepareTonalliScript } from '../utils/opReturn'
import Dashboard from './Dashboard'

const alice = 'ecash:qp63uahgrxged4z5jswyt5dn5v3lzsem6cacy2kzvq'
const bob = Address.p2pkh('22'.repeat(20)).toString()
const history = vi.fn()
const address = vi.fn(() => ({ history }))
const wallet = { address: treasury, initialized: true, refreshBalances: vi.fn() }
const pay = (owner: string, sats = 6600n) => ({ sats, outputScript: Address.parse(owner).toScriptHex() })
function message(id: number, from: string, to: string, text: string) {
  return {
    txid: id.toString(16).padStart(64, '0'), timeFirstSeen: 1700000000 + id, inputs: [pay(from, 22000n)],
    outputs: [
      { outputScript: toHex(prepareTonalliScript(text)!), sats: 0n },
      pay(to), pay(treasury, 5500n), pay(from)
    ]
  }
}

vi.mock('../components/TopBar', () => ({ default: () => null }))
vi.mock('../context/useWallet', () => ({ useWallet: () => wallet }))
vi.mock('../services/ChronikClient', () => ({
  getChronik: () => ({
    address, ws: () => ({
      waitForOpen: vi.fn(), subscribeToAddress: vi.fn(), unsubscribeFromAddress: vi.fn(), close: vi.fn()
    })
  })
}))

function app() {
  return <MemoryRouter><Dashboard /></MemoryRouter>
}

const params = (name: string) => new URL(screen.getByRole('link', { name }).getAttribute('href')!, 'https://example.org').searchParams

describe('Tonalli Messages on the active dashboard', () => {
  beforeEach(() => {
    wallet.address = treasury
    address.mockClear()
    history.mockReset()
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('groups by peer, keeps public text and never replies to change or a service-only transaction', async () => {
    const text = 'Café 🐾 &to=other?#'
    const first = message(1, bob, treasury, text)
    const article = 'https://magazine.ecash.mx/opinion/cashtab-petlacalli-firma-offline.html'
    const last = message(3, treasury, bob, article)
    history.mockResolvedValue({ txs: [
      message(4, alice, bob, 'Only a service fee'), first, message(2, alice, treasury, 'Other thread'), last, last
    ], numPages: 1 })
    render(app())
    expect((await screen.findByRole('link', { name: article })).getAttribute('href')).toBe(article)
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(screen.queryByText(/Only a service fee/)).toBeNull()
    expect(screen.getByText(bob)).toBeTruthy()
    expect(screen.getAllByRole('listitem').map(item => within(item).getByText(/^(Recibido|Enviado)$/).textContent))
      .toEqual(['Recibido', 'Enviado'])
    expect(Object.fromEntries(params('Responder'))).toEqual({ to: bob, replyTo: first.txid, msg: 're: ' + text })
    expect(Object.fromEntries(params('Escribir de nuevo'))).toEqual({ to: bob, replyTo: last.txid })
    expect(screen.getByTitle(first.txid).getAttribute('href')).toBe('https://explorer.xolosarmy.xyz/tx/' + first.txid)
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    fireEvent.click(screen.getByText('Copiar dirección'))
    await screen.findByText('Dirección copiada')
    expect(writeText).toHaveBeenCalledWith(bob)
    expect(address).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { expanded: true }))
    expect(screen.queryByRole('list')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Other thread/ }))
    expect(params('Responder').get('to')).toBe(alice)
  })

  it('loads older pages once, retains them across a new head and resets pagination after removal', async () => {
    const txs = Array.from({ length: 25 }, (_, i) => message(26 - i, bob, treasury, 'Item ' + (26 - i)))
    const old = message(1, bob, treasury, 'Oldest')
    history.mockResolvedValueOnce({ txs, numPages: 2 })
      .mockResolvedValueOnce({ txs: [txs[24], old], numPages: 2 })
      .mockResolvedValueOnce({ txs: [message(27, treasury, bob, 'Latest'), ...txs.slice(0, 24)], numPages: 2 })
      .mockResolvedValueOnce({ txs, numPages: 2 })
    render(app())
    fireEvent.click(await screen.findByText('Buscar mensajes anteriores'))
    await screen.findByText('Oldest')
    expect(history).toHaveBeenLastCalledWith(1, 25)
    expect(screen.getAllByRole('listitem')).toHaveLength(26)
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(history).toHaveBeenLastCalledWith(0, 25)
    expect(screen.getAllByRole('listitem')).toHaveLength(27)
    expect(screen.getByText('Oldest')).toBeTruthy()
    await act(async () => { window.dispatchEvent(new Event('online')) })
    expect(screen.getByText('Buscar mensajes anteriores')).toBeTruthy()
    expect(screen.getAllByRole('listitem')).toHaveLength(25)
  })

  it('isolates ambiguous payments, self transfers and unsupported senders without unsafe reply actions', async () => {
    const unknown = message(2, treasury, alice, 'Ambiguous')
    unknown.outputs.push(pay(bob))
    const script = Address.p2sh('44'.repeat(20)).toString()
    history.mockResolvedValue({ txs: [
      message(3, treasury, treasury, 'Self'), unknown, { ...unknown, txid: 'd'.repeat(64) },
      message(1, script, treasury, 'Script')
    ], numPages: 1 })
    render(app())
    await screen.findByText('Mi dirección')
    expect(screen.getAllByRole('article')).toHaveLength(4)
    for (const button of screen.getAllByRole('button', { expanded: false })) fireEvent.click(button)
    expect(screen.getAllByText('Sin identificar')).toHaveLength(2)
    expect(screen.getByText(/no admite respuestas/)).toBeTruthy()
    expect(screen.queryByRole('link', { name: /Responder|Escribir de nuevo/ })).toBeNull()
  })

  it('discards in-flight history on an account switch', async () => {
    let resolve!: (value: unknown) => void
    history.mockReturnValueOnce(new Promise(done => { resolve = done }))
      .mockResolvedValueOnce({ txs: [], numPages: 0 })
    const view = render(app())
    wallet.address = bob
    view.rerender(app())
    await screen.findByText(/No hay mensajes/)
    await act(async () => resolve({ txs: [message(1, treasury, alice, 'Stale account')], numPages: 1 }))
    expect(screen.queryByRole('article')).toBeNull()
    expect(address).toHaveBeenLastCalledWith(bob)
  })

  it('resolves a label only on request, preserving the address and reply destination', async () => {
    const txid = 'ab'.repeat(32)
    const registration = {
      txid, block: { height: 901000 },
      outputs: [{ outputScript: '6a042e7865630005616c6963651500751e76e8199196d454941c45d1b3a323f1433bd6' }]
    }
    history.mockResolvedValueOnce({ txs: [message(1, alice, treasury, 'Hello')], numPages: 1 })
      .mockResolvedValueOnce({ txs: [registration] })
    const lookup = vi.fn().mockResolvedValue(Response.json({
      alias: 'alice.xec', address: alice, txid, status: 'confirmed', blockheight: 901000
    }))
    vi.stubGlobal('fetch', lookup)
    render(app())
    const search = await screen.findByText('Buscar alias .xec')
    expect(lookup).not.toHaveBeenCalled()
    expect(history).toHaveBeenCalledTimes(1)
    fireEvent.click(search)
    await screen.findByText('alice.xec')
    expect(address).toHaveBeenLastCalledWith(alice)
    expect(screen.getByText(alice)).toBeTruthy()
    expect(params('Responder').get('to')).toBe(alice)
  })
})
