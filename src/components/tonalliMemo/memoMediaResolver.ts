import type { MediaProvider } from './memoMediaPreferences'
import { parseRichTextSegments } from './memoRichTextParser'

export const PEERTUBE_ORIGIN = 'https://video.xolosramirez.com' as const
export const IMGUR_IMAGE_ORIGIN = 'https://i.imgur.com' as const
export const MAX_RAW_MEDIA_URL_LENGTH = 256
export const MAX_VIDEO_DURATION_SECONDS = 604800
export const MAX_PEERTUBE_TITLE_CHARS = 180
export const MAX_PEERTUBE_DESCRIPTION_CHARS = 320
export const MAX_PEERTUBE_CHANNEL_CHARS = 100

export const PEERTUBE_SHORT_UUID_REGEX = /^[A-Za-z0-9]{22}$/
export const PEERTUBE_WATCH_URL_RAW_REGEX = /^https:\/\/video\.xolosramirez\.com\/w\/([A-Za-z0-9]{22})$/
export const IMGUR_DIRECT_URL_RAW_REGEX = /^https:\/\/i\.imgur\.com\/([A-Za-z0-9]{5,20})\.(jpg|jpeg|png|webp|gif)$/
export const PEERTUBE_MEDIA_PATH_RAW_REGEX = /^\/(?:lazy-static|static)\/(?:thumbnails|previews)\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.(?:jpg|jpeg|png|webp)$/

export type ExternalMediaTrustTier = 'first-party-external' | 'third-party-external'
export type ImgurImageExtension = 'jpg' | 'jpeg' | 'png' | 'webp' | 'gif'

type MediaRef<Provider extends MediaProvider> = {
  provider: Provider
  rawUrl: string
  canonicalUrl: string
}

export type PeerTubeMediaRef = MediaRef<'xolos-peertube'> & {
  kind: 'peertube-video'
  trustTier: 'first-party-external'
  shortUUID: string
  apiUrl: string
  embedUrl: string
}

export type ImgurDirectMediaRef = MediaRef<'imgur-direct'> & {
  kind: 'imgur-direct-image'
  trustTier: 'third-party-external'
  imageId: string
  extension: ImgurImageExtension
}

export type SupportedMediaRef = PeerTubeMediaRef | ImgurDirectMediaRef

export type ValidatedPeerTubeVideoMetadata = {
  provider: 'xolos-peertube'
  trustTier: 'first-party-external'
  shortUUID: string
  title: string
  description: string | null
  channelName: string | null
  durationSeconds: number
  formattedDuration: string
  thumbnailUrl: string | null
  previewUrl: string | null
  canonicalWatchUrl: string
  embedUrl: string
}

function peerTubeUrls(shortUUID: string) {
  return {
    canonicalWatchUrl: `${PEERTUBE_ORIGIN}/w/${shortUUID}`,
    embedUrl: `${PEERTUBE_ORIGIN}/videos/embed/${shortUUID}`
  }
}

// eslint-disable-next-line no-control-regex -- Reject ASCII controls before URL normalization.
const UNSAFE_RAW_CHAR = /[\s\u0000-\u001F\u007F\\%@?#]/

function isCanonicalUrl(rawUrl: string, expectedOrigin: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' &&
      parsed.origin === expectedOrigin &&
      parsed.username === '' && parsed.password === '' && parsed.port === '' &&
      parsed.search === '' && parsed.hash === '' && parsed.href === rawUrl
  } catch {
    return false
  }
}

export function classifyRawMediaUrl(rawUrl: unknown): SupportedMediaRef | null {
  if (typeof rawUrl !== 'string' || rawUrl.length < 1 || rawUrl.length > MAX_RAW_MEDIA_URL_LENGTH) {
    return null
  }
  if (UNSAFE_RAW_CHAR.test(rawUrl) || rawUrl.includes('..') || rawUrl.includes('/.') ||
      rawUrl.includes('//', 'https://'.length) || rawUrl.endsWith('/')) return null

  const video = PEERTUBE_WATCH_URL_RAW_REGEX.exec(rawUrl)
  if (video && isCanonicalUrl(rawUrl, PEERTUBE_ORIGIN)) {
    const shortUUID = video[1]
    const { canonicalWatchUrl, embedUrl } = peerTubeUrls(shortUUID)
    return {
      kind: 'peertube-video',
      provider: 'xolos-peertube',
      trustTier: 'first-party-external',
      shortUUID,
      rawUrl,
      canonicalUrl: canonicalWatchUrl,
      apiUrl: `${PEERTUBE_ORIGIN}/api/v1/videos/${shortUUID}`,
      embedUrl
    }
  }

  const image = IMGUR_DIRECT_URL_RAW_REGEX.exec(rawUrl)
  if (image && isCanonicalUrl(rawUrl, IMGUR_IMAGE_ORIGIN)) {
    return {
      kind: 'imgur-direct-image',
      provider: 'imgur-direct',
      trustTier: 'third-party-external',
      imageId: image[1],
      extension: image[2] as ImgurImageExtension,
      rawUrl,
      canonicalUrl: rawUrl
    }
  }
  return null
}

export function extractSupportedMediaRef(memoText: string): SupportedMediaRef | null {
  const segments = parseRichTextSegments(memoText)
  for (const [index, segment] of segments.entries()) {
    if (segment.type !== 'link' || typeof segment.content !== 'string' ||
        typeof segment.href !== 'string' || segment.content !== segment.href) continue

    // The parser separates terminal punctuation, including an empty query delimiter.
    const next = segments[index + 1]
    if (next?.type === 'text' && next.content.startsWith('?')) continue

    const ref = classifyRawMediaUrl(segment.content)
    if (ref) return ref
  }
  return null
}

export function formatVideoDuration(durationSeconds: number): string | null {
  if (!Number.isInteger(durationSeconds) || durationSeconds < 0 ||
      durationSeconds > MAX_VIDEO_DURATION_SECONDS) return null

  const hours = Math.floor(durationSeconds / 3600)
  const minutes = Math.floor(durationSeconds / 60) % 60
  const seconds = (durationSeconds % 60).toString().padStart(2, '0')
  return hours === 0
    ? `${minutes}:${seconds}`
    : `${hours}:${minutes.toString().padStart(2, '0')}:${seconds}`
}

function cleanText(value: unknown, limit: number): string | null {
  if (typeof value !== 'string') return null
  const cleaned = value
    .replace(/[\r\n\t]/g, ' ')
    // eslint-disable-next-line no-control-regex -- Strip remaining ASCII controls from display text.
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return cleaned ? Array.from(cleaned).slice(0, limit).join('') : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// null means absent. An invalid supplied path rejects the entire video.
function parseMediaPath(rawPath: unknown): string | null | undefined {
  if (rawPath === undefined || rawPath === null || rawPath === '') return null
  if (typeof rawPath !== 'string' || UNSAFE_RAW_CHAR.test(rawPath) ||
      rawPath.includes('..') || rawPath.includes('//') ||
      !PEERTUBE_MEDIA_PATH_RAW_REGEX.test(rawPath)) return undefined

  const composed = PEERTUBE_ORIGIN + rawPath
  return isCanonicalUrl(composed, PEERTUBE_ORIGIN) ? composed : undefined
}

export function parsePeerTubeVideoResponse(
  payload: unknown,
  expectedShortUUID: string
): ValidatedPeerTubeVideoMetadata | null {
  if (typeof expectedShortUUID !== 'string' || !PEERTUBE_SHORT_UUID_REGEX.test(expectedShortUUID)) {
    return null
  }
  if (!isRecord(payload)) return null
  const prototype = Object.getPrototypeOf(payload)
  if (prototype !== Object.prototype && prototype !== null) return null
  if (payload.shortUUID !== expectedShortUUID || payload.isLocal !== true ||
      !isRecord(payload.privacy) || payload.privacy.id !== 1) return null

  const title = cleanText(payload.name, MAX_PEERTUBE_TITLE_CHARS)
  const durationSeconds = payload.duration
  if (!title || typeof durationSeconds !== 'number') return null
  const formattedDuration = formatVideoDuration(durationSeconds)
  if (formattedDuration === null) return null

  const thumbnailUrl = parseMediaPath(payload.thumbnailPath)
  const previewUrl = parseMediaPath(payload.previewPath)
  if (thumbnailUrl === undefined || previewUrl === undefined) return null

  return {
    provider: 'xolos-peertube',
    trustTier: 'first-party-external',
    shortUUID: expectedShortUUID,
    title,
    description: cleanText(payload.truncatedDescription, MAX_PEERTUBE_DESCRIPTION_CHARS),
    channelName: isRecord(payload.channel)
      ? cleanText(payload.channel.displayName, MAX_PEERTUBE_CHANNEL_CHARS)
      : null,
    durationSeconds,
    formattedDuration,
    thumbnailUrl,
    previewUrl,
    ...peerTubeUrls(expectedShortUUID)
  }
}
