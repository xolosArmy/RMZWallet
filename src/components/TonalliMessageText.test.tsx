// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import TonalliMessageText from './TonalliMessageText'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('TonalliMessageText', () => {
  it('keeps the public message intact and opens the article only on demand', () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const article = 'https://magazine.ecash.mx/opinion/cashtab-petlacalli-firma-offline.html'
    const text = '  Petlacalli est encore à l’étude. Notre avis :\n' + article + '  🐾'
    const { container } = render(<TonalliMessageText text={text} />)
    const link = screen.getByRole('link', { name: article })
    expect(link.getAttribute('href')).toBe(article)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')?.split(' ')).toEqual(expect.arrayContaining(['noopener', 'noreferrer']))
    expect(link.getAttribute('referrerpolicy')).toBe('no-referrer')
    expect(container.textContent).toBe(text)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('handles multiple links, punctuation, balanced parentheses, query strings and fragments', () => {
    const text = '«HTTPS://e.cash:443/docs», (http://example.org/Foo_(bar)). https://example.org/guía?a=1&b=2#más!'
    const { container } = render(<TonalliMessageText text={text} />)
    expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
      'https://e.cash/docs', 'http://example.org/Foo_(bar)', 'https://example.org/gu%C3%ADa?a=1&b=2#m%C3%A1s'
    ])
    expect(container.textContent).toBe(text)
  })

  it.each([
    'javascript:alert(1) data:text/html,https://example.org file:///tmp //example.org',
    'javascript:https://example.org ftp://example.org ecash:qq123',
    'https://user:pass@example.org https://e.cash@example.org https://@example.org',
    'https://e\ufeff.cash https://K.example https://e..cash https://-e.cash',
    'https:///example.org https://%65.cash https://127.1 https://0x7f000001',
    'https://e.cash\\@example.org https://ｅ.cash https://e.ca\u200bsh',
    'https://example.org/\u202efake https://example.org:70000',
    '<script>alert(1)</script><img src="x" onerror="alert(1)">'
  ])('renders unsafe or misleading input as inert text (%#)', text => {
    const { container } = render(<TonalliMessageText text={text} />)
    expect(container.textContent).toBe(text)
    expect(container.childElementCount).toBe(0)
  })
})
