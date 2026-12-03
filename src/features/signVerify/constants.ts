export const ECASH_SIGNED_MESSAGE_PREFIX = '\x16eCash Signed Message:\n'

export const PORTABLE_RECEIPT_FORMAT = 'tonalli-signed-message' as const
export const PORTABLE_RECEIPT_VERSION = '1.0' as const
export const PORTABLE_RECEIPT_SCHEME = 'ecash-signed-message-secp256k1' as const

export const MIN_MESSAGE_UTF8_BYTES = 1
export const MAX_MESSAGE_UTF8_BYTES = 16384
export const MAX_RECEIPT_JSON_UTF8_BYTES = 102400
export const CASHTAB_MANUAL_UI_CHAR_LIMIT = 200

export const PORTABLE_RECEIPT_FIELDS = Object.freeze([
  'format',
  'version',
  'scheme',
  'address',
  'publicKey',
  'message',
  'signature'
] as const)

export const FORBIDDEN_JSON_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
])

export type SignVerifyErrorCode =
  | 'MALFORMED_INPUT'
  | 'MALFORMED_INPUT: P2SH_NOT_SUPPORTED'
  | 'MALFORMED_INPUT: INVALID_UNICODE'
  | 'MALFORMED_INPUT: EMPTY_MESSAGE'
  | 'MALFORMED_INPUT: MESSAGE_TOO_LARGE'
  | 'MALFORMED_INPUT: RECEIPT_TOO_LARGE'
  | 'MALFORMED_INPUT: INVALID_JSON'
  | 'MALFORMED_INPUT: DUPLICATE_JSON_KEY'
  | 'MALFORMED_INPUT: FORBIDDEN_JSON_KEY'
  | 'MALFORMED_INPUT: INVALID_RECEIPT_SCHEMA'
  | 'MALFORMED_INPUT: INVALID_ADDRESS'
  | 'MALFORMED_INPUT: INVALID_PUBLIC_KEY'
  | 'MALFORMED_INPUT: INVALID_SIGNATURE'
  | 'WALLET_LOCKED'
  | 'SIGN_ABORTED_STATE_CHANGED'
  | 'SIGN_DISCARDED_STALE_SESSION'
  | 'SIGN_CONSENT_ALREADY_CONSUMED'
  | 'SELF_VERIFY_FAILED'
  | 'VERIFICATION_FAILED'

export type PortableSignedMessageReceipt = Readonly<{
  format: typeof PORTABLE_RECEIPT_FORMAT
  version: typeof PORTABLE_RECEIPT_VERSION
  scheme: typeof PORTABLE_RECEIPT_SCHEME
  address: string
  publicKey: string
  message: string
  signature: string
}>
