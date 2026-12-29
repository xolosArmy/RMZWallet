import { fromHex, OP_RETURN, pushBytesOp, Script } from 'ecash-lib'

export const TONALLI_PREFIX_HEX = '6d02'

// Tonalli XEC messages use ONE push of 6d02 || text, not two separate pushes.
// Standard relay limits the complete script, including OP_RETURN, PUSHDATA1 and its size.
const PREFIX = fromHex(TONALLI_PREFIX_HEX)
const MAX_RELAY_SCRIPT_BYTES = 223
export const MAX_TONALLI_MESSAGE_BYTES = MAX_RELAY_SCRIPT_BYTES - 3 - PREFIX.length
const utf8 = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// Reject lone surrogates (TextEncoder would silently replace them), directional
// overrides and non-text controls. Keep tabs, newlines, accents and emoji intact.
const invalidText = /[\p{Cs}\p{Bidi_Control}]|(?![\t\n\r])\p{Cc}/u

export function inspectTonalliMessage(message: string) {
  const bytes = utf8.encode(message)
  const byteLength = bytes.length
  let error: string | null = null
  if (byteLength > MAX_TONALLI_MESSAGE_BYTES) {
    error = 'El mensaje supera el máximo de ' + MAX_TONALLI_MESSAGE_BYTES + ' bytes UTF-8.'
  } else if (invalidText.test(message)) {
    error = 'El mensaje contiene caracteres de control o texto Unicode no válido.'
  }
  return { bytes, byteLength, error }
}

export function prepareTonalliScript(message: string): Uint8Array | null {
  const { bytes, error } = inspectTonalliMessage(message)
  if (error) throw new Error(error)
  if (!message.trim()) return null
  const data = new Uint8Array(PREFIX.length + bytes.length)
  data.set(PREFIX)
  data.set(bytes, PREFIX.length)
  const script = Script.fromOps([OP_RETURN, pushBytesOp(data)]).bytecode
  if (script.length > MAX_RELAY_SCRIPT_BYTES) throw new Error('OP_RETURN demasiado grande.')
  return script
}

export function tonalliOutputBytes(message: string) {
  const script = prepareTonalliScript(message)
  // 8 bytes for the amount, 1 CompactSize byte for a script of at most 223 bytes.
  return script ? 8 + 1 + script.length : 0
}

function decodeTonalliText(hex: string) {
  try {
    const text = decoder.decode(fromHex(hex))
    return invalidText.test(text) ? '' : text
  } catch {
    return ''
  }
}

const OP_RETURN_HEX = '6a'
const MAX_SCRIPT_BYTES = 10000

const isHex = (value: string) => /^[0-9a-f]+$/i.test(value)

const readLittleEndian = (hex: string) => {
  const bytes = hex.match(/.{1,2}/g)
  if (!bytes) return null
  return parseInt(bytes.reverse().join(''), 16)
}

const decodePrintableAscii = (hex: string) => {
  if (!hex || hex.length % 2 !== 0 || !isHex(hex)) return ''
  let result = ''
  for (let i = 0; i < hex.length; i += 2) {
    const byte = parseInt(hex.slice(i, i + 2), 16)
    if (Number.isNaN(byte)) return ''
    if (byte >= 32 && byte <= 126) {
      result += String.fromCharCode(byte)
    }
  }
  return result
}

export const decodeOpReturn = (scriptHex: string): { prefix?: string; message?: string } | null => {
  if (!scriptHex) return null
  const script = scriptHex.toLowerCase()
  if (!script.startsWith(OP_RETURN_HEX)) return null
  if (script.length % 2 !== 0 || !isHex(script)) return { prefix: undefined, message: undefined }
  if (script.length / 2 > MAX_SCRIPT_BYTES) return { prefix: undefined, message: undefined }

  let cursor = 2
  const payloads: string[] = []

  while (cursor < script.length) {
    if (cursor + 2 > script.length) return { prefix: undefined, message: undefined }
    const opcode = parseInt(script.slice(cursor, cursor + 2), 16)
    if (Number.isNaN(opcode)) return { prefix: undefined, message: undefined }
    cursor += 2

    let pushLength: number | null = null
    if (opcode <= 75) {
      pushLength = opcode
    } else if (opcode === 76) {
      if (cursor + 2 > script.length) return { prefix: undefined, message: undefined }
      pushLength = parseInt(script.slice(cursor, cursor + 2), 16)
      cursor += 2
    } else if (opcode === 77) {
      if (cursor + 4 > script.length) return { prefix: undefined, message: undefined }
      const lengthHex = script.slice(cursor, cursor + 4)
      pushLength = readLittleEndian(lengthHex)
      cursor += 4
    } else if (opcode === 78) {
      if (cursor + 8 > script.length) return { prefix: undefined, message: undefined }
      const lengthHex = script.slice(cursor, cursor + 8)
      pushLength = readLittleEndian(lengthHex)
      cursor += 8
    } else {
      return { prefix: undefined, message: undefined }
    }

    if (pushLength === null || pushLength < 0) return { prefix: undefined, message: undefined }
    const dataLength = pushLength * 2
    if (cursor + dataLength > script.length) return { prefix: undefined, message: undefined }
    if (dataLength > 0) {
      payloads.push(script.slice(cursor, cursor + dataLength))
    }
    cursor += dataLength
  }

  const payloadHex = payloads.join('')
  if (!payloadHex) return { prefix: undefined, message: undefined }

  let prefix: string | undefined
  let messageHex = payloadHex

  if (payloadHex.startsWith(TONALLI_PREFIX_HEX)) {
    prefix = TONALLI_PREFIX_HEX
    messageHex = payloadHex.slice(TONALLI_PREFIX_HEX.length)
  }

  const message = prefix ? decodeTonalliText(messageHex) : decodePrintableAscii(messageHex)
  return { prefix, message: message || undefined }
}
