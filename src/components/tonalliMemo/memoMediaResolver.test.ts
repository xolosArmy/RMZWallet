import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import * as parser from './memoRichTextParser'
import {
  classifyRawMediaUrl,
  extractSupportedMediaRef,
  formatVideoDuration,
  parsePeerTubeVideoResponse,
  MAX_RAW_MEDIA_URL_LENGTH,
  MAX_VIDEO_DURATION_SECONDS,
  MAX_PEERTUBE_TITLE_CHARS,
  MAX_PEERTUBE_DESCRIPTION_CHARS,
  MAX_PEERTUBE_CHANNEL_CHARS
} from './memoMediaResolver'

const network = vi.hoisted(() => vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
  throw new Error('C45: unexpected network access')
}))

afterEach(() => {
  vi.unstubAllGlobals()
  expect(network).not.toHaveBeenCalled()
})
afterAll(() => { network.mockRestore() })

const origin = 'https://video.xolosramirez.com'
const shortUUID = 'pWZkjs1n5GDuJ7gqYPc1qN'
const watch = `${origin}/w/${shortUUID}`
const embed = `${origin}/videos/embed/${shortUUID}`
const image = 'https://i.imgur.com/Ab123.png'
const episode34 = {
  shortUUID,
  name: 'The Xolos Ramirez Show — Episodio 34',
  isLocal: true,
  privacy: { id: 1 },
  duration: 1374,
  thumbnailPath: '/lazy-static/thumbnails/65281949-520d-47ea-931f-d471c16021e6.jpg',
  previewPath: '/static/previews/episode_34-v2.webp',
  truncatedDescription: 'Episodio 34 🐾',
  channel: { displayName: 'Xolos Ramírez' }
}

function parseEpisode(overrides: Record<string, unknown> = {}) {
  return parsePeerTubeVideoResponse({ ...episode34, ...overrides }, shortUUID)
}

function rejectUrls(...candidates: unknown[]) {
  const constructor = vi.spyOn(globalThis, 'URL')
  try {
    for (const candidate of candidates) {
      expect(classifyRawMediaUrl(candidate), String(candidate)).toBeNull()
    }
    expect(constructor).not.toHaveBeenCalled()
  } finally {
    constructor.mockRestore()
  }
}

describe('raw media URL classification', () => {
  it('C01 derives the PeerTube reference and trust tier for episode 34', () => {
    expect(classifyRawMediaUrl(watch)).toEqual({
      kind: 'peertube-video', provider: 'xolos-peertube', trustTier: 'first-party-external',
      shortUUID, rawUrl: watch, canonicalUrl: watch,
      apiUrl: `${origin}/api/v1/videos/${shortUUID}`, embedUrl: embed
    })
  })

  it.each(['jpg', 'jpeg', 'png', 'webp', 'gif'])('C02 classifies direct Imgur .%s images', extension => {
    const rawUrl = `https://i.imgur.com/Ab123.${extension}`
    expect(classifyRawMediaUrl(rawUrl)).toEqual({
      kind: 'imgur-direct-image', provider: 'imgur-direct', trustTier: 'third-party-external',
      imageId: 'Ab123', extension, rawUrl, canonicalUrl: rawUrl
    })
  })

  it.each(['PNG', 'Jpg', 'JPEG', 'WebP', 'GIF', 'JPG', 'Png'])('C03 D03 rejects Imgur .%s', ext => {
    rejectUrls(image.replace('png', ext))
  })

  it('C04 enforces the direct Imgur ID and extension grammar', () => {
    const longest = 'a1'.repeat(10)
    expect(classifyRawMediaUrl(image.replace('Ab123', longest))?.kind).toBe('imgur-direct-image')
    for (const id of ['Ab12', longest + 'a', 'abc_d', 'abc-d', 'ábcde', 'a/Ab123', 'gallery/Ab123']) {
      rejectUrls(image.replace('Ab123', id))
    }
    for (const ext of ['svg', 'gifv', 'mp4', 'jpg.exe', '']) {
      rejectUrls(image.replace('png', ext))
    }
    rejectUrls('https://i.imgur.com/Ab123.html', 'https://i.imgur.com/Ab123')
  })

  it.each([
    'https://imgur.com/a/Ab123',
    'https://imgur.com/gallery/Ab123',
    'https://imgur.com/Ab123',
    'https://www.imgur.com/Ab123'
  ])('C05 rejects Imgur page or album %s', url => {
    rejectUrls(url)
  })

  it('C06 rejects PeerTube playlists', () => {
    rejectUrls('https://video.xolosramirez.com/w/p/26qASebXNQahbh4Aug2o49')
  })

  it('C07 accepts only /w/ with a 22-character alphanumeric short UUID', () => {
    const hyphenated = 'https://video.xolosramirez.com/w/pWZkjs1n5GDuJ7gqYPc1-N'
    expect(hyphenated.split('/').pop()).toHaveLength(22)
    rejectUrls(hyphenated, embed, watch.slice(0, -1), watch + 'x', watch.slice(0, -1) + '_',
      watch.replace('/w/', '/videos/watch/'), watch.replace('/w/', '/api/v1/videos/'))
  })

  it.each(['?', '?foo=1', '#', '#a'])('C08 D01 rejects query or fragment %s on both origins', suffix => {
    rejectUrls(watch + suffix, image + suffix)
  })

  it('C09 rejects traversal, dot segments, double slashes and trailing slashes', () => {
    rejectUrls(
      watch.replace('/w/', '/a/../w/'), watch.replace('/w/', '/./w/'), image.replace('/Ab', '//Ab'),
      watch + '/', image + '/'
    )
  })

  it('C10 rejects backslashes, whitespace and ASCII controls', () => {
    rejectUrls(image.replace('/Ab', '\\Ab'))
    for (const char of [' ', '\u00a0', '\t', '\r', '\n', '\u0000', '\u001f', '\u007f']) {
      rejectUrls(char + watch, image + char, watch.replace('/w/', `/w${char}/`))
    }
  })

  it('C11 rejects percent-encoded characters before URL normalization', () => {
    rejectUrls(watch.replace('/w/', '/%77/'), image.replace('A', '%41'), image.replace('/Ab', '/%2e/Ab'))
  })

  it('C12 requires lowercase https and rejects userinfo and explicit ports including 443', () => {
    rejectUrls(
      watch.replace('https:', 'http:'), image.replace('https:', 'HTTPS:'), image.slice(6),
      'data:image/png,Ab123', 'javascript:alert(1)', watch + '@', image + '@'
    )
    for (const url of [watch, image]) {
      rejectUrls(url.replace('//', '//user:pass@'), url.replace('//', '//@'),
        url.replace('.com', '.com:443'), url.replace('.com', '.com:8443'))
    }
  })

  it('C13 rejects spoofed, prefixed, uppercase and trailing-dot hosts', () => {
    rejectUrls(
      watch.replace('video.', 'VIDEO.'), watch.replace('.com', '.com.evil.test'),
      watch.replace('video.', 'www.video.'), image.replace('i.', ''), image.replace('i.', 'I.'),
      image.replace('.com', '.com.')
    )
  })

  it('C14 enforces the 256-character limit, origin and exact URL round trip', () => {
    expect(MAX_RAW_MEDIA_URL_LENGTH).toBe(256)
    rejectUrls('', 'x'.repeat(257), null, undefined, 0, {}, [image], new URL(watch))
    const NativeURL = URL
    for (const changes of [
      { protocol: 'http:' }, { origin: 'https://example.org' }, { username: 'user' },
      { password: 'secret' }, { port: '443' }, { search: '?x' }, { hash: '#x' }, { href: watch + '/' }
    ]) {
      const parsed = new NativeURL(watch)
      for (const [field, value] of Object.entries(changes)) Object.defineProperty(parsed, field, { value })
      vi.stubGlobal('URL', vi.fn(function () { return parsed }))
      expect(classifyRawMediaUrl(watch)).toBeNull()
    }
  })
})

describe('rich-text extraction', () => {
  const jpg = 'https://i.imgur.com/Ab123.jpg'

  function expectExtractedUrl(memo: string, expected: string | null) {
    const ref = extractSupportedMediaRef(memo)
    if (expected === null) expect(ref).toBeNull()
    else expect(ref).toMatchObject({ rawUrl: expected, canonicalUrl: expected })
  }

  it.each([
    [watch, watch],
    [watch + '?', null],
    [watch + '?start=12s', null],
    [watch + '#', null],
    [watch + '#t=12', null],
    [watch + '.', watch],
    [`(${watch})`, watch],
    [jpg + '?', null],
    [jpg + '#', null],
    [`${watch}? ${jpg}`, jpg],
    [`${jpg}? ${watch}`, watch]
  ] as const)('C08 D01 R1 extracts from %s with the real parser', (memo, expected) => {
    if (memo === watch + '?' || memo === jpg + '?') {
      const url = memo === watch + '?' ? watch : jpg
      expect(parser.parseRichTextSegments(memo)).toEqual([
        { type: 'link', content: url, href: url },
        { type: 'text', content: '?' }
      ])
    }
    expectExtractedUrl(memo, expected)
  })

  describe.each([[watch, jpg], [jpg, watch]])('C08 D01 R2 adjacency for %s', (url, other) => {
    it.each([
      [url + '??', null],
      [url + '?!', null],
      [url + '?.', null],
      [`(${url}?)`, null],
      [`(${url})?`, url],
      [`${url} ?`, url],
      [`${url}? ${url}`, url],
      [`${url}?\n${other}`, other],
      [`${url}? ${other}?`, null]
    ] as const)('extracts from %s', expectExtractedUrl)
  })

  it('C15 D04 skips plain text and unsupported links, returning only the first supported link', () => {
    expect(extractSupportedMediaRef('')).toBeNull()
    expect(extractSupportedMediaRef('Sin medios https://example.org/test')).toBeNull()
    expect(extractSupportedMediaRef(`Mira https://example.org ${image} y ${watch}`))
      .toEqual(classifyRawMediaUrl(image))
    expect(extractSupportedMediaRef(`${watch} ${image}`)).toEqual(classifyRawMediaUrl(watch))

    const parse = vi.spyOn(parser, 'parseRichTextSegments')
    try {
      parse.mockReturnValueOnce([
        { type: 'text', content: watch, href: watch },
        { type: 'link', content: watch },
        { type: 'link', content: watch, href: image },
        { type: 'link', content: watch + '.', href: watch + '.' }
      ])
      expect(extractSupportedMediaRef(watch)).toBeNull()
      expect(parse).toHaveBeenCalledExactlyOnceWith(watch)
    } finally {
      parse.mockRestore()
    }
  })

  it('C16 O02 delegates terminal punctuation and rejects normalized href mismatches', () => {
    for (const suffix of [')', '.', ',', '!', ';', ':']) {
      const prefix = suffix === ')' ? 'Mira (' : 'Mira '
      const memo = prefix + watch + suffix
      expect(parser.parseRichTextSegments(memo)).toEqual([
        { type: 'text', content: prefix },
        { type: 'link', content: watch, href: watch },
        { type: 'text', content: suffix }
      ])
      expect(extractSupportedMediaRef(memo)).toEqual(classifyRawMediaUrl(watch))
      expect(classifyRawMediaUrl(watch + suffix)).toBeNull()
    }

    const content = watch.replace('.com', '.com:443')
    expect(parser.parseRichTextSegments(content)).toEqual([{ type: 'link', content, href: watch }])
    expect(extractSupportedMediaRef(content)).toBeNull()
    expect(extractSupportedMediaRef(`${content} ${image}`)).toEqual(classifyRawMediaUrl(image))
  })
})

describe('PeerTube metadata', () => {
  it('C17 validates the complete episode 34 fixture', () => {
    expect(parseEpisode()).toEqual({
      provider: 'xolos-peertube', trustTier: 'first-party-external', shortUUID,
      title: episode34.name, description: episode34.truncatedDescription, channelName: 'Xolos Ramírez',
      durationSeconds: 1374, formattedDuration: '22:54',
      thumbnailUrl: origin + episode34.thumbnailPath, previewUrl: origin + episode34.previewPath,
      canonicalWatchUrl: watch, embedUrl: embed
    })
  })

  it('C18 ignores hostile embedPath and url when deriving PeerTube URLs', () => {
    const payload = Object.freeze({
      ...episode34, url: 'https://example.org/w/other', embedPath: '//example.org/video'
    })
    expect(parsePeerTubeVideoResponse(payload, shortUUID)).toEqual(parseEpisode())
    const other = 'a'.repeat(22)
    expect(parsePeerTubeVideoResponse({ ...payload, shortUUID: other }, other)).toMatchObject({
      canonicalWatchUrl: `${origin}/w/${other}`, embedUrl: `${origin}/videos/embed/${other}`
    })
  })

  it('C19 derives watch and embed URLs when embedPath and url are absent or null', () => {
    const expected = { canonicalWatchUrl: watch, embedUrl: embed }
    expect(parseEpisode()).toMatchObject(expected)
    expect(parseEpisode({ embedPath: null, url: null })).toMatchObject(expected)
  })

  it('C20 requires a valid expected UUID and exact payload identity', () => {
    for (const id of [null, undefined, [shortUUID], '', shortUUID + 'a', shortUUID.slice(1), '_'.repeat(22)]) {
      expect(parsePeerTubeVideoResponse({ ...episode34, shortUUID: id }, id as string)).toBeNull()
    }
    expect(parseEpisode({ shortUUID: shortUUID.toLowerCase() })).toBeNull()
    expect(parseEpisode({ shortUUID: undefined })).toBeNull()
  })

  it('C21 requires strict local ownership', () => {
    for (const isLocal of [undefined, null, false, 1, 'true']) expect(parseEpisode({ isLocal })).toBeNull()
  })

  it('C22 only accepts public privacy with numeric id 1', () => {
    for (const privacy of [undefined, null, 1, Object.assign([], { id: 1 }), {}, { id: '1' }, { id: 2 }]) {
      expect(parseEpisode({ privacy })).toBeNull()
    }
  })

  it('C23 D02 resolves both directories, media classes and four image formats on the same origin', () => {
    for (const base of ['static', 'lazy-static']) {
      for (const folder of ['thumbnails', 'previews']) {
        for (const filename of ['a.jpg', 'a-b_2.jpeg', '1.2.png', 'a'.repeat(128) + '.webp']) {
          const path = `/${base}/${folder}/${filename}`
          expect(parseEpisode({ thumbnailPath: path, previewPath: path }))
            .toMatchObject({ thumbnailUrl: origin + path, previewUrl: origin + path })
        }
      }
    }
  })

  it('C24 D02 treats only undefined, null and empty media paths as absent', () => {
    for (const path of [undefined, null, '']) {
      expect(parseEpisode({ thumbnailPath: path, previewPath: path }))
        .toMatchObject({ thumbnailUrl: null, previewUrl: null })
    }
  })

  it.each(['thumbnailPath', 'previewPath'])('C25 D02 rejects the whole response on invalid %s', field => {
    const path = '/static/previews/a.png'
    for (const invalid of [
      false, 0, {}, [], ' ', origin + path, '//example.org' + path, path.slice(1),
      path + '?v=1', path + '#x', path + '\n', path + '/', '/static//previews/a.png',
      '/static/../previews/a.png', '/static/avatars/a.png', '/other/previews/a.png',
      ...['a..b.jpg', '.a.jpg', '-a.jpg', 'a/b.jpg', 'a\\b.jpg', 'a%2fb.jpg', 'a b.jpg',
        'a\u0000b.jpg', 'a\u007fb.jpg', 'a.svg', 'a.gif', 'a.JPG', 'a'.repeat(129) + '.jpg']
        .map(name => '/static/previews/' + name)
    ]) {
      expect(parseEpisode({ [field]: invalid }), String(invalid)).toBeNull()
    }
  })

  it.each([
    [0, '0:00'], [5, '0:05'], [59, '0:59'], [60, '1:00'], [1374, '22:54'], [3599, '59:59'],
    [3600, '1:00:00'], [3661, '1:01:01'], [604800, '168:00:00']
  ] as const)('C26 O03 formats %i seconds as %s', (duration, expected) => {
    expect(MAX_VIDEO_DURATION_SECONDS).toBe(604800)
    expect(formatVideoDuration(duration)).toBe(expected)
    expect(parseEpisode({ duration })?.formattedDuration).toBe(expected)
  })

  it('C27 O03 rejects invalid durations in both the formatter and the payload', () => {
    for (const duration of [null, undefined, '1374', -1, 0.1, NaN, Infinity, -Infinity, 604801]) {
      expect(formatVideoDuration(duration as number)).toBeNull()
      expect(parseEpisode({ duration })).toBeNull()
    }
  })

  it('C28 requires a plain response and a nonempty title after whitespace and control cleanup', () => {
    for (const payload of [null, undefined, false, 'video', 1, Object.assign([], episode34),
      Object.create(episode34), Object.assign(new Date(), episode34)]) {
      expect(parsePeerTubeVideoResponse(payload, shortUUID)).toBeNull()
    }
    expect(parsePeerTubeVideoResponse(Object.assign(Object.create(null), episode34), shortUUID))
      .toEqual(parseEpisode())

    expect(parseEpisode({ name: '   ' })).toBeNull()
    for (const name of [null, undefined, 123, [], '', '  \r\n\t\u0000\u007f']) {
      expect(parseEpisode({ name })).toBeNull()
    }
  })

  it.each(['🐾', '🔥', '❤️'])('C29 O04 preserves %s at all three code point limits', emoji => {
    expect([MAX_PEERTUBE_TITLE_CHARS, MAX_PEERTUBE_DESCRIPTION_CHARS, MAX_PEERTUBE_CHANNEL_CHARS])
      .toEqual([180, 320, 100])
    const boundary = (limit: number) => 'a'.repeat(limit - Array.from(emoji).length) + emoji
    const result = parseEpisode({
      name: boundary(180) + '🔥',
      truncatedDescription: boundary(320) + '🐾',
      channel: { displayName: boundary(100) + '❤️' }
    })
    for (const [value, limit] of [
      [result?.title, 180], [result?.description, 320], [result?.channelName, 100]
    ] as const) {
      expect(value).toBe(boundary(limit))
      expect(Array.from(value ?? '')).toHaveLength(limit)
      expect(value).not.toMatch(/[\uD800-\uDFFF]/u)
    }
  })

  it('C30 preserves literal text, cleans controls and whitespace and nulls empty optional text', () => {
    const literal = '<b>Texto</b> & "🐾"'
    expect(parseEpisode({ name: literal })?.title).toBe(literal)
    const text = ' \t A\rB\nC\tD   E\u0000\u001b\u007fF  '
    expect(parseEpisode({ name: text, truncatedDescription: text, channel: { displayName: text } }))
      .toMatchObject({ title: 'A B C D EF', description: 'A B C D EF', channelName: 'A B C D EF' })
    for (const value of [undefined, null, 5, {}, '', ' \t\u0000']) {
      expect(parseEpisode({ truncatedDescription: value, channel: { displayName: value } }))
        .toMatchObject({ description: null, channelName: null })
    }
    for (const channel of [null, undefined, 'test', Object.assign([], { displayName: 'test' })]) {
      expect(parseEpisode({ channel })?.channelName).toBeNull()
    }
  })

  it('C45 never calls globalThis.fetch during import, classification, extraction or validation', () => {
    expect(extractSupportedMediaRef(watch)?.kind).toBe('peertube-video')
    expect(classifyRawMediaUrl(image)?.kind).toBe('imgur-direct-image')
    expect(parseEpisode()?.formattedDuration).toBe('22:54')
    expect(network).not.toHaveBeenCalled()
  })
})
