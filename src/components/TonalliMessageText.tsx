import type { ReactNode } from 'react'
import { trimTrailingPunctuation, validateHttpUrl } from './tonalliMemo/memoRichTextParser'

// Only recognize standalone URLs, never an embedded scheme in another URI.
const links = /(?:^|[\p{White_Space}([{<"'«“‘¿¡])(https?:\/\/[^\p{White_Space}]+)/giu

function messageHref(label: string) {
  if (/[\\<>"\p{Cc}\p{Cf}\p{Cs}]/u.test(label)) return null
  const parsed = validateHttpUrl(label)
  if (!parsed) return null

  // Keep the visible authority faithful to the actual destination. URL parsing
  // alone would silently rewrite escaped hosts, Unicode lookalikes and odd IPs.
  const rawAuthority = /^https?:\/\/([^/?#]+)/i.exec(label)?.[1]
  if (!rawAuthority || !/^[\x21-\x7e]+$/.test(rawAuthority)) return null
  const authority = rawAuthority.toLowerCase()
  const defaultPort = parsed.protocol === 'https:' ? '443' : '80'
  if (authority !== parsed.host && authority !== parsed.hostname + ':' + defaultPort) return null
  if (!parsed.hostname.startsWith('[') && parsed.hostname.split('.').some(
    part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)
  )) return null
  return parsed.href
}

export default function TonalliMessageText({ text }: { text: string }) {
  const parts: ReactNode[] = []
  let cursor = 0
  for (const match of text.matchAll(links)) {
    const raw = match[1]
    const start = match.index + match[0].length - raw.length
    const { url } = trimTrailingPunctuation(raw.replace(/[»”’…。！？、，.,;:!?]+$/u, ''))
    const href = messageHref(url)
    if (!href) continue
    parts.push(text.slice(cursor, start))
    parts.push(
      <a
        key={start}
        className="tonalli-message-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer nofollow ugc"
        referrerPolicy="no-referrer"
        dir="ltr"
      >{url}</a>
    )
    cursor = start + url.length
  }
  return <>{parts}{text.slice(cursor)}</>
}
