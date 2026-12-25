export type MediaProvider = 'xolos-peertube' | 'imgur-direct'
export type MemoMediaPrivacyMode = 'first-party-auto' | 'all-on-demand' | 'disabled'
export type MemoMediaPreferences = {
  readonly version: 1
  readonly mode: MemoMediaPrivacyMode
}
export type MediaLoadPolicyAction = 'auto' | 'click-to-load' | 'disabled'

export type StorageLike = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export const MEMO_MEDIA_PREFERENCES_STORAGE_KEY = Object.freeze('tonalli.memo.mediaPreferences.v1' as const)
export const DEFAULT_MEMO_MEDIA_PREFERENCES: MemoMediaPreferences = Object.freeze({
  version: 1,
  mode: 'first-party-auto'
} as const)
export const SAFE_FALLBACK_MEMO_MEDIA_PREFERENCES: MemoMediaPreferences = Object.freeze({
  version: 1,
  mode: 'disabled'
} as const)

export function isMemoMediaPrivacyMode(value: unknown): value is MemoMediaPrivacyMode {
  return value === 'first-party-auto' || value === 'all-on-demand' || value === 'disabled'
}

function validatedMode(value: unknown): MemoMediaPrivacyMode | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  if (!('version' in value) || value.version !== 1 || !('mode' in value)) return null
  const mode = value.mode
  return isMemoMediaPrivacyMode(mode) ? mode : null
}

export function parseMemoMediaPreferences(raw: string | null): MemoMediaPreferences {
  // Only a confirmed missing key can enable the default automatic policy.
  if (raw === null) return DEFAULT_MEMO_MEDIA_PREFERENCES
  try {
    const mode = validatedMode(JSON.parse(raw))
    return mode === null ? SAFE_FALLBACK_MEMO_MEDIA_PREFERENCES : { version: 1, mode }
  } catch {
    return SAFE_FALLBACK_MEMO_MEDIA_PREFERENCES
  }
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  return storage === undefined ? globalThis.localStorage ?? null : storage
}

export function readMemoMediaPreferences(storage?: StorageLike | null): MemoMediaPreferences {
  try {
    const resolvedStorage = resolveStorage(storage)
    if (!resolvedStorage) return SAFE_FALLBACK_MEMO_MEDIA_PREFERENCES
    return parseMemoMediaPreferences(resolvedStorage.getItem(MEMO_MEDIA_PREFERENCES_STORAGE_KEY))
  } catch {
    return SAFE_FALLBACK_MEMO_MEDIA_PREFERENCES
  }
}

export function writeMemoMediaPreferences(
  preferences: MemoMediaPreferences,
  storage?: StorageLike | null
): boolean {
  try {
    const mode = validatedMode(preferences)
    if (mode === null) return false
    const resolvedStorage = resolveStorage(storage)
    if (!resolvedStorage) return false
    resolvedStorage.setItem(MEMO_MEDIA_PREFERENCES_STORAGE_KEY, JSON.stringify({ version: 1, mode }))
    return true
  } catch {
    return false
  }
}

export function resolveMediaLoadAction(
  provider: MediaProvider,
  preferences: MemoMediaPreferences
): MediaLoadPolicyAction {
  if (provider !== 'xolos-peertube' && provider !== 'imgur-direct') return 'disabled'
  const mode = validatedMode(preferences)
  if (mode === 'first-party-auto' && provider === 'xolos-peertube') return 'auto'
  if (mode === 'first-party-auto' || mode === 'all-on-demand') return 'click-to-load'
  return 'disabled'
}
