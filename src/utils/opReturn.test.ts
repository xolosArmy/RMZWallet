import { toHex } from 'ecash-lib'
import { describe, expect, it } from 'vitest'
import {
  decodeOpReturn, inspectTonalliMessage, prepareTonalliScript, tonalliOutputBytes
} from './opReturn'

describe('Tonalli XEC OP_RETURN', () => {
  it.each([
    [1, '6a03'],
    [73, '6a4b'],
    [74, '6a4c4c'],
    [75, '6a4c4d'],
    [76, '6a4c4e'],
    [77, '6a4c4f'],
    [218, '6a4cdc']
  ] as const)('serializes the full %i-byte message in one push', (size, header) => {
    const text = 'a'.repeat(size - 1) + 'Z'
    const hex = toHex(prepareTonalliScript(text)!)
    expect(hex).toBe(header + '6d02' + '61'.repeat(size - 1) + '5a')
    expect(decodeOpReturn(hex)).toEqual({ prefix: '6d02', message: text })
    expect(tonalliOutputBytes(text)).toBe(9 + hex.length / 2)
  })

  it.each([
    '  ¡México! Réponse à l’équipe\n日本語 👩🏽‍💻  ',
    'e\u0301\té',
    'Bonjour ! Merci pour votre question. Le communiqué ne confirme pas que seuls les détenteurs de XECx étaient visés.',
    'é'.repeat(107) + '🐾'
  ])('round-trips UTF-8 without filtering or normalization: %s', (text) => {
    const hex = toHex(prepareTonalliScript(text)!)
    expect(hex.endsWith('6d02' + Buffer.from(text).toString('hex'))).toBe(true)
    expect(decodeOpReturn(hex)?.message).toBe(text)
  })

  it('uses bytes including prefix and push overhead at both boundaries', () => {
    expect(tonalliOutputBytes('é'.repeat(36) + 'a')).toBe(86)
    expect(tonalliOutputBytes('é'.repeat(37))).toBe(88)
    expect(tonalliOutputBytes('é'.repeat(109))).toBe(232)
    expect(tonalliOutputBytes('')).toBe(0)
    expect(tonalliOutputBytes(' \n\t')).toBe(0)
  })

  it.each(['a'.repeat(219), 'é'.repeat(108) + '🐾', '\u00a0'.repeat(110), '\ud800', 'x\0y', '\u202e'])(
    'blocks invalid input before quoting or signing (%#)', (text) => {
      const { error } = inspectTonalliMessage(text)
      expect(error).toBeTruthy()
      expect(() => tonalliOutputBytes(text)).toThrow(error!)
      expect(() => prepareTonalliScript(text)).toThrow(error!)
    }
  )

  it('does not display truncated pushes, invalid UTF-8 or hidden control sequences as valid text', () => {
    for (const hex of ['6a4c4c6d02' + '61'.repeat(73), '6a046d0261ff', '6a046d026100']) {
      expect(decodeOpReturn(hex)?.message).toBeUndefined()
    }
    expect(decodeOpReturn('6a026d0202c3a9')).toEqual({ prefix: '6d02', message: 'é' })
    expect(decodeOpReturn('6a0341ff42')).toEqual({ prefix: undefined, message: 'AB' })
  })
})
