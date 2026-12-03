import {
  FORBIDDEN_JSON_KEYS,
  MAX_RECEIPT_JSON_UTF8_BYTES,
  PORTABLE_RECEIPT_FIELDS,
  PORTABLE_RECEIPT_FORMAT,
  PORTABLE_RECEIPT_SCHEME,
  PORTABLE_RECEIPT_VERSION,
  type PortableSignedMessageReceipt,
  type SignVerifyErrorCode
} from './constants'
import {
  encodeStrictUtf8,
  validateCanonicalP2pkhAddress,
  validateCompactSignatureBase64,
  validateCompressedPublicKeyHex,
  validateRawMessage,
  type ValidationResult
} from './validation'

class StrictJsonParseError extends Error {
  readonly code: SignVerifyErrorCode

  constructor(code: SignVerifyErrorCode, message: string) {
    super(message)
    this.name = 'StrictJsonParseError'
    this.code = code
  }
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue }

const MAX_JSON_DEPTH = 16

/**
 * Strict RFC 8259 lexical JSON parser that:
 * - Resolves JSON Unicode escapes (\uXXXX and surrogate pairs) during parsing
 * - Rejects lone UTF-16 surrogates (raw or escaped) fail-closed
 * - Rejects duplicate object keys after unescaping (P2-02: "message" vs "\u006dessage")
 * - Rejects forbidden prototype keys after unescaping (__proto__, constructor, prototype)
 * - Uses null-prototype objects to structurally prevent prototype pollution
 */
class StrictJsonParser {
  private readonly input: string
  private pos = 0

  constructor(input: string) {
    this.input = input
  }

  parse(): JsonValue {
    this.skipWhitespace()
    const value = this.parseValue(0)
    this.skipWhitespace()
    if (this.pos !== this.input.length) {
      throw new StrictJsonParseError(
        'MALFORMED_INPUT: INVALID_JSON',
        `Unexpected trailing token at position ${this.pos}.`
      )
    }
    return value
  }

  private skipWhitespace(): void {
    while (this.pos < this.input.length) {
      const ch = this.input.charCodeAt(this.pos)
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        this.pos += 1
      } else {
        break
      }
    }
  }

  private parseValue(depth: number): JsonValue {
    if (depth > MAX_JSON_DEPTH) {
      throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', 'JSON nesting depth exceeded.')
    }
    this.skipWhitespace()
    if (this.pos >= this.input.length) {
      throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', 'Unexpected end of JSON input.')
    }
    const ch = this.input[this.pos]
    if (ch === '{') return this.parseObject(depth + 1)
    if (ch === '[') return this.parseArray(depth + 1)
    if (ch === '"') return this.parseString()
    if (ch === 't') return this.parseLiteral('true', true)
    if (ch === 'f') return this.parseLiteral('false', false)
    if (ch === 'n') return this.parseLiteral('null', null)
    if (ch === '-' || (ch >= '0' && ch <= '9')) return this.parseNumber()
    throw new StrictJsonParseError(
      'MALFORMED_INPUT: INVALID_JSON',
      `Unexpected character at position ${this.pos}.`
    )
  }

  private parseObject(depth: number): { [key: string]: JsonValue } {
    this.pos += 1 // consume '{'
    const obj = Object.create(null) as { [key: string]: JsonValue }
    const seenKeys = new Set<string>()
    this.skipWhitespace()
    if (this.input[this.pos] === '}') {
      this.pos += 1
      return obj
    }
    while (true) {
      this.skipWhitespace()
      if (this.input[this.pos] !== '"') {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: INVALID_JSON',
          `Expected property name string at position ${this.pos}.`
        )
      }
      const key = this.parseString()
      if (FORBIDDEN_JSON_KEYS.has(key)) {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: FORBIDDEN_JSON_KEY',
          `Forbidden JSON property key "${key}" rejected.`
        )
      }
      if (seenKeys.has(key)) {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: DUPLICATE_JSON_KEY',
          `Duplicate JSON property key "${key}" rejected.`
        )
      }
      seenKeys.add(key)

      this.skipWhitespace()
      if (this.input[this.pos] !== ':') {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: INVALID_JSON',
          `Expected ':' after property name at position ${this.pos}.`
        )
      }
      this.pos += 1

      const value = this.parseValue(depth)
      obj[key] = value

      this.skipWhitespace()
      const sep = this.input[this.pos]
      if (sep === '}') {
        this.pos += 1
        return obj
      }
      if (sep !== ',') {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: INVALID_JSON',
          `Expected ',' or '}' at position ${this.pos}.`
        )
      }
      this.pos += 1
    }
  }

  private parseArray(depth: number): JsonValue[] {
    this.pos += 1 // consume '['
    const arr: JsonValue[] = []
    this.skipWhitespace()
    if (this.input[this.pos] === ']') {
      this.pos += 1
      return arr
    }
    while (true) {
      arr.push(this.parseValue(depth))
      this.skipWhitespace()
      const sep = this.input[this.pos]
      if (sep === ']') {
        this.pos += 1
        return arr
      }
      if (sep !== ',') {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: INVALID_JSON',
          `Expected ',' or ']' at position ${this.pos}.`
        )
      }
      this.pos += 1
    }
  }

  private parseString(): string {
    this.pos += 1 // consume opening '"'
    let result = ''
    while (this.pos < this.input.length) {
      const code = this.input.charCodeAt(this.pos)
      if (code === 0x22) {
        // '"'
        this.pos += 1
        return result
      }
      if (code < 0x20) {
        throw new StrictJsonParseError(
          'MALFORMED_INPUT: INVALID_JSON',
          `Unescaped control character in JSON string at position ${this.pos}.`
        )
      }
      if (code === 0x5c) {
        // '\'
        this.pos += 1
        if (this.pos >= this.input.length) {
          throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', 'Unterminated escape sequence.')
        }
        const esc = this.input[this.pos]
        this.pos += 1
        switch (esc) {
          case '"':
            result += '"'
            break
          case '\\':
            result += '\\'
            break
          case '/':
            result += '/'
            break
          case 'b':
            result += '\b'
            break
          case 'f':
            result += '\f'
            break
          case 'n':
            result += '\n'
            break
          case 'r':
            result += '\r'
            break
          case 't':
            result += '\t'
            break
          case 'u': {
            const unit = this.parseHex4()
            if (unit >= 0xd800 && unit <= 0xdbff) {
              // High surrogate must be followed immediately by \uXXXX low surrogate.
              if (this.input[this.pos] !== '\\' || this.input[this.pos + 1] !== 'u') {
                throw new StrictJsonParseError(
                  'MALFORMED_INPUT: INVALID_UNICODE',
                  'Escaped lone high UTF-16 surrogate rejected.'
                )
              }
              this.pos += 2
              const low = this.parseHex4()
              if (low < 0xdc00 || low > 0xdfff) {
                throw new StrictJsonParseError(
                  'MALFORMED_INPUT: INVALID_UNICODE',
                  'Escaped high surrogate not followed by valid low surrogate.'
                )
              }
              result += String.fromCharCode(unit, low)
            } else if (unit >= 0xdc00 && unit <= 0xdfff) {
              throw new StrictJsonParseError(
                'MALFORMED_INPUT: INVALID_UNICODE',
                'Escaped lone low UTF-16 surrogate rejected.'
              )
            } else {
              result += String.fromCharCode(unit)
            }
            break
          }
          default:
            throw new StrictJsonParseError(
              'MALFORMED_INPUT: INVALID_JSON',
              `Invalid escape character "\\${esc}" at position ${this.pos - 1}.`
            )
        }
      } else {
        result += this.input[this.pos]
        this.pos += 1
      }
    }
    throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', 'Unterminated JSON string.')
  }

  private parseHex4(): number {
    if (this.pos + 4 > this.input.length) {
      throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', 'Incomplete \\uXXXX escape.')
    }
    const hex = this.input.slice(this.pos, this.pos + 4)
    if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
      throw new StrictJsonParseError(
        'MALFORMED_INPUT: INVALID_JSON',
        `Invalid \\uXXXX hex digits "${hex}".`
      )
    }
    this.pos += 4
    return Number.parseInt(hex, 16)
  }

  private parseLiteral<T extends boolean | null>(literal: string, value: T): T {
    if (this.input.startsWith(literal, this.pos)) {
      this.pos += literal.length
      return value
    }
    throw new StrictJsonParseError(
      'MALFORMED_INPUT: INVALID_JSON',
      `Invalid JSON literal at position ${this.pos}.`
    )
  }

  private parseNumber(): number {
    const start = this.pos
    if (this.input[this.pos] === '-') this.pos += 1
    if (this.input[this.pos] === '0') {
      this.pos += 1
    } else if (this.input[this.pos] >= '1' && this.input[this.pos] <= '9') {
      while (this.input[this.pos] >= '0' && this.input[this.pos] <= '9') this.pos += 1
    } else {
      throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', `Invalid number at position ${start}.`)
    }
    if (this.input[this.pos] === '.') {
      this.pos += 1
      if (!(this.input[this.pos] >= '0' && this.input[this.pos] <= '9')) {
        throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', `Invalid fraction at position ${this.pos}.`)
      }
      while (this.input[this.pos] >= '0' && this.input[this.pos] <= '9') this.pos += 1
    }
    if (this.input[this.pos] === 'e' || this.input[this.pos] === 'E') {
      this.pos += 1
      if (this.input[this.pos] === '+' || this.input[this.pos] === '-') this.pos += 1
      if (!(this.input[this.pos] >= '0' && this.input[this.pos] <= '9')) {
        throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', `Invalid exponent at position ${this.pos}.`)
      }
      while (this.input[this.pos] >= '0' && this.input[this.pos] <= '9') this.pos += 1
    }
    const num = Number(this.input.slice(start, this.pos))
    if (!Number.isFinite(num)) {
      throw new StrictJsonParseError('MALFORMED_INPUT: INVALID_JSON', 'Non-finite JSON number.')
    }
    return num
  }
}

export function parseStrictPortableReceipt(
  rawJson: string
): ValidationResult<PortableSignedMessageReceipt> {
  const encoded = encodeStrictUtf8(rawJson)
  if (!encoded.ok) return encoded

  if (encoded.value.length === 0) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_JSON',
      reason: 'Receipt JSON is empty.'
    })
  }
  if (encoded.value.length > MAX_RECEIPT_JSON_UTF8_BYTES) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: RECEIPT_TOO_LARGE',
      reason: `Receipt JSON exceeds maximum size of ${MAX_RECEIPT_JSON_UTF8_BYTES} UTF-8 bytes (${encoded.value.length} bytes).`
    })
  }

  let parsed: JsonValue
  try {
    parsed = new StrictJsonParser(rawJson).parse()
  } catch (err) {
    if (err instanceof StrictJsonParseError) {
      return Object.freeze({ ok: false, code: err.code, reason: err.message })
    }
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_JSON',
      reason: 'Receipt JSON failed strict lexical parsing.'
    })
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
      reason: 'Receipt root must be a JSON object.'
    })
  }

  const keys = Object.keys(parsed)
  if (keys.length !== PORTABLE_RECEIPT_FIELDS.length) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
      reason: `Receipt must contain exact ${PORTABLE_RECEIPT_FIELDS.length} fields (received ${keys.length}).`
    })
  }

  for (const field of PORTABLE_RECEIPT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(parsed, field)) {
      return Object.freeze({
        ok: false,
        code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
        reason: `Receipt is missing required field "${field}".`
      })
    }
    if (typeof parsed[field] !== 'string') {
      return Object.freeze({
        ok: false,
        code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
        reason: `Receipt field "${field}" must be a string.`
      })
    }
  }

  const format = parsed.format as string
  const version = parsed.version as string
  const scheme = parsed.scheme as string
  const address = parsed.address as string
  const publicKey = parsed.publicKey as string
  const message = parsed.message as string
  const signature = parsed.signature as string

  if (format !== PORTABLE_RECEIPT_FORMAT) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
      reason: `Unsupported receipt format "${format}".`
    })
  }
  if (version !== PORTABLE_RECEIPT_VERSION) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
      reason: `Unsupported receipt version "${version}".`
    })
  }
  if (scheme !== PORTABLE_RECEIPT_SCHEME) {
    return Object.freeze({
      ok: false,
      code: 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA',
      reason: `Unsupported signature scheme "${scheme}".`
    })
  }

  const messageCheck = validateRawMessage(message)
  if (!messageCheck.ok) return messageCheck

  const addressCheck = validateCanonicalP2pkhAddress(address)
  if (!addressCheck.ok) return addressCheck

  const pubKeyCheck = validateCompressedPublicKeyHex(publicKey)
  if (!pubKeyCheck.ok) return pubKeyCheck

  const sigCheck = validateCompactSignatureBase64(signature)
  if (!sigCheck.ok) return sigCheck

  return Object.freeze({
    ok: true,
    value: Object.freeze({
      format: PORTABLE_RECEIPT_FORMAT,
      version: PORTABLE_RECEIPT_VERSION,
      scheme: PORTABLE_RECEIPT_SCHEME,
      address,
      publicKey: pubKeyCheck.value,
      message,
      signature
    })
  })
}

export function serializePortableReceipt(receipt: PortableSignedMessageReceipt): string {
  // Emit exact 7 fields in canonical order.
  const ordered = {
    format: receipt.format,
    version: receipt.version,
    scheme: receipt.scheme,
    address: receipt.address,
    publicKey: receipt.publicKey,
    message: receipt.message,
    signature: receipt.signature
  }
  return JSON.stringify(ordered, null, 2)
}
