export type InspectedTokenKind =
  | 'text'
  | 'bidi'
  | 'invisible'
  | 'control'
  | 'newline'
  | 'edge-whitespace'

export type InspectedMessageToken = Readonly<{
  kind: InspectedTokenKind
  raw: string
  label: string
  codePointHex?: string
}>

export type MessageVisualInspection = Readonly<{
  tokens: readonly InspectedMessageToken[]
  hasLeadingBom: boolean
  hasLeadingWhitespace: boolean
  hasTrailingWhitespace: boolean
  hasBidiControls: boolean
  hasInvisibleChars: boolean
  hasControlChars: boolean
  hasCrlf: boolean
  hasLf: boolean
  hasCrOnly: boolean
  warningFlags: readonly string[]
}>

const BIDI_LABELS: Readonly<Record<number, string>> = Object.freeze({
  0x061c: 'ALM',
  0x200e: 'LRM',
  0x200f: 'RLM',
  0x202a: 'LRE',
  0x202b: 'RLE',
  0x202c: 'PDF',
  0x202d: 'LRO',
  0x202e: 'RLO',
  0x2066: 'LRI',
  0x2067: 'RLI',
  0x2068: 'FSI',
  0x2069: 'PDI'
})

const INVISIBLE_LABELS: Readonly<Record<number, string>> = Object.freeze({
  0x00ad: 'SHY',
  0x034f: 'CGJ',
  0x180e: 'MVS',
  0x200b: 'ZWSP',
  0x200c: 'ZWNJ',
  0x200d: 'ZWJ',
  0x2060: 'WJ',
  0x2061: 'FA',
  0x2062: 'IT',
  0x2063: 'IS',
  0x2064: 'IP',
  0xfeff: 'BOM/ZWNBSP'
})

const NON_ASCII_SPACE_LABELS: Readonly<Record<number, string>> = Object.freeze({
  0x00a0: 'NBSP',
  0x1680: 'OGHAM-SP',
  0x2000: 'EN-QUAD',
  0x2001: 'EM-QUAD',
  0x2002: 'EN-SP',
  0x2003: 'EM-SP',
  0x2004: '3/EM-SP',
  0x2005: '4/EM-SP',
  0x2006: '6/EM-SP',
  0x2007: 'FIG-SP',
  0x2008: 'PUNC-SP',
  0x2009: 'THIN-SP',
  0x200a: 'HAIR-SP',
  0x202f: 'NNBSP',
  0x205f: 'MMSP',
  0x3000: 'IDEO-SP'
})

function formatCodePoint(cp: number): string {
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
}

function isWhitespaceCodePoint(cp: number): boolean {
  return (
    cp === 0x20 ||
    cp === 0x09 ||
    cp === 0x0a ||
    cp === 0x0d ||
    cp === 0x0b ||
    cp === 0x0c ||
    cp === 0x85 ||
    cp in NON_ASCII_SPACE_LABELS ||
    cp === 0x2028 ||
    cp === 0x2029
  )
}

/**
 * Produces a read-only visual inspection breakdown of a raw message for the consent screen (P2-01).
 * Never mutates or normalizes the input string; the exact rawMessage bytes remain untouched.
 */
export function inspectMessageForConsent(rawMessage: string): MessageVisualInspection {
  const codePoints: { cp: number; raw: string }[] = []
  for (const ch of rawMessage) {
    const cp = ch.codePointAt(0)
    if (cp !== undefined) {
      codePoints.push({ cp, raw: ch })
    }
  }

  let leadingWsCount = 0
  while (leadingWsCount < codePoints.length && isWhitespaceCodePoint(codePoints[leadingWsCount].cp)) {
    leadingWsCount += 1
  }

  let trailingWsStart = codePoints.length
  while (
    trailingWsStart > leadingWsCount &&
    isWhitespaceCodePoint(codePoints[trailingWsStart - 1].cp)
  ) {
    trailingWsStart -= 1
  }

  const hasLeadingWhitespace = leadingWsCount > 0
  const hasTrailingWhitespace =
    trailingWsStart < codePoints.length || (codePoints.length > 0 && leadingWsCount === codePoints.length)

  let hasBidiControls = false
  let hasInvisibleChars = false
  let hasControlChars = false
  let hasCrlf = false
  let hasLf = false
  let hasCrOnly = false

  const tokens: InspectedMessageToken[] = []
  let textBuffer = ''

  const flushText = () => {
    if (textBuffer.length > 0) {
      tokens.push(Object.freeze({ kind: 'text', raw: textBuffer, label: textBuffer }))
      textBuffer = ''
    }
  }

  for (let i = 0; i < codePoints.length; i += 1) {
    const { cp, raw } = codePoints[i]
    const isPeripheral = i < leadingWsCount || i >= trailingWsStart

    // Handle CRLF as a single visual token
    if (cp === 0x0d && i + 1 < codePoints.length && codePoints[i + 1].cp === 0x0a) {
      flushText()
      hasCrlf = true
      tokens.push(
        Object.freeze({
          kind: 'newline',
          raw: '\r\n',
          label: '[CRLF]',
          codePointHex: 'U+000D U+000A'
        })
      )
      i += 1
      continue
    }

    if (cp === 0x0a) {
      flushText()
      hasLf = true
      tokens.push(
        Object.freeze({
          kind: 'newline',
          raw: '\n',
          label: '[LF]',
          codePointHex: 'U+000A'
        })
      )
      continue
    }

    if (cp === 0x0d) {
      flushText()
      hasCrOnly = true
      tokens.push(
        Object.freeze({
          kind: 'newline',
          raw: '\r',
          label: '[CR]',
          codePointHex: 'U+000D'
        })
      )
      continue
    }

    if (cp in BIDI_LABELS) {
      flushText()
      hasBidiControls = true
      const hex = formatCodePoint(cp)
      tokens.push(
        Object.freeze({
          kind: 'bidi',
          raw,
          label: `[${BIDI_LABELS[cp]} ${hex}]`,
          codePointHex: hex
        })
      )
      continue
    }

    if (cp in INVISIBLE_LABELS) {
      flushText()
      hasInvisibleChars = true
      const hex = formatCodePoint(cp)
      tokens.push(
        Object.freeze({
          kind: 'invisible',
          raw,
          label: `[${INVISIBLE_LABELS[cp]} ${hex}]`,
          codePointHex: hex
        })
      )
      continue
    }

    if (cp in NON_ASCII_SPACE_LABELS) {
      flushText()
      hasInvisibleChars = true
      const hex = formatCodePoint(cp)
      tokens.push(
        Object.freeze({
          kind: 'invisible',
          raw,
          label: `[${NON_ASCII_SPACE_LABELS[cp]} ${hex}]`,
          codePointHex: hex
        })
      )
      continue
    }

    if (cp === 0x09) {
      flushText()
      hasControlChars = true
      tokens.push(
        Object.freeze({
          kind: isPeripheral ? 'edge-whitespace' : 'control',
          raw,
          label: '[TAB U+0009]',
          codePointHex: 'U+0009'
        })
      )
      continue
    }

    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029) {
      flushText()
      hasControlChars = true
      const hex = formatCodePoint(cp)
      tokens.push(
        Object.freeze({
          kind: 'control',
          raw,
          label: `[CTRL ${hex}]`,
          codePointHex: hex
        })
      )
      continue
    }

    if (cp === 0x20 && isPeripheral) {
      flushText()
      tokens.push(
        Object.freeze({
          kind: 'edge-whitespace',
          raw,
          label: '[SPACE]',
          codePointHex: 'U+0020'
        })
      )
      continue
    }

    textBuffer += raw
  }

  flushText()

  const hasLeadingBom = codePoints.length > 0 && codePoints[0].cp === 0xfeff
  const warningFlags: string[] = []
  if (hasLeadingBom) {
    warningFlags.push('Comienza con UTF-8 BOM / ZWNBSP (U+FEFF); se preservará exactamente en los bytes firmados.')
  }
  if (hasBidiControls) {
    warningFlags.push('Contiene controles bidireccionales Unicode (Bidi override/isolate) que pueden alterar el orden visual del texto.')
  }
  if (hasInvisibleChars) {
    warningFlags.push('Contiene caracteres invisibles o espacios Unicode no estándar.')
  }
  if (hasControlChars) {
    warningFlags.push('Contiene caracteres de control Unicode/ASCII.')
  }
  if (hasLeadingWhitespace || hasTrailingWhitespace) {
    warningFlags.push('Contiene espacios o saltos de línea al inicio o al final; se firmarán los bytes exactos sin recortar.')
  }
  if (hasCrlf || hasCrOnly) {
    warningFlags.push('Contiene saltos de línea CRLF/CR; se preservarán exactamente sin normalizar.')
  }

  return Object.freeze({
    tokens: Object.freeze(tokens),
    hasLeadingBom,
    hasLeadingWhitespace,
    hasTrailingWhitespace,
    hasBidiControls,
    hasInvisibleChars,
    hasControlChars,
    hasCrlf,
    hasLf,
    hasCrOnly,
    warningFlags: Object.freeze(warningFlags)
  })
}
