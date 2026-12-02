/**
 * Media helpers: what a fetched page contains besides text.
 *
 * Three separate questions, deliberately kept apart because they have three
 * different owners:
 *
 * - Words baked into an image (a chart, a screenshot, a scanned notice) are
 *   read by the runtime itself with `--image-text`, and arrive inside the
 *   extracted markdown under an `image text (OCR)` heading.
 * - A picture the model should actually look at is captured with
 *   `donsetch screenshot`, written to disk, and handed over as a path.
 * - A video is not read here at all. The page is only asked whether it embeds
 *   one, and the URL is handed to the harness video lane, which already owns
 *   frames, OCR and transcripts.
 *
 * Nothing in this module spawns a process or touches the network: it is pure
 * text and byte handling, so the rules above can be tested without a runtime.
 *
 * @module donsetch-studio/media
 */

/** Hosts whose pages are a video, or embed one worth handing to the video lane. */
const VIDEO_HOSTS = [
  { host: 'youtube.com', kind: 'youtube' },
  { host: 'youtu.be', kind: 'youtube' },
  { host: 'vimeo.com', kind: 'vimeo' },
  { host: 'dailymotion.com', kind: 'dailymotion' },
  { host: 'twitch.tv', kind: 'twitch' },
  { host: 'bilibili.com', kind: 'bilibili' },
  { host: 'tiktok.com', kind: 'tiktok' },
  { host: 'rumble.com', kind: 'rumble' },
  { host: 'odysee.com', kind: 'odysee' },
  { host: 'streamable.com', kind: 'streamable' },
]

/**
 * Path fragments that mean "this is a player page", not a channel or a feed.
 *
 * `youtu.be` is the exception: the whole path *is* the id, so any non-empty
 * path is a video and there is no pattern to match.
 */
const VIDEO_PATHS = {
  youtube: [/^\/watch\b/, /^\/shorts\//, /^\/embed\//, /^\/live\//],
  vimeo: [/^\/\d+/, /^\/video\//],
  dailymotion: [/^\/video\//],
  twitch: [/^\/videos\//, /^\/[^/]+\/clip\//],
  bilibili: [/^\/video\//],
  tiktok: [/^\/@[^/]+\/video\//],
  rumble: [/^\/v[0-9a-z]+/],
  odysee: [/^\/@[^/]+\/[^/]+/],
  streamable: [/^\/[0-9a-z]+$/],
}

/** Cap on harvested videos: a page that embeds forty is a listing, not a source. */
const VIDEO_CAP = 8

/** Strip the tracking noise a share button adds, keeping the identity. */
function canonicalVideoUrl(url) {
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase()
    if (host === 'youtu.be') {
      const id = parsed.pathname.slice(1).split('/')[0]
      return id.length > 0 ? `https://www.youtube.com/watch?v=${id}` : undefined
    }
    if (host === 'youtube.com' || host === 'm.youtube.com') {
      const id = parsed.searchParams.get('v')
      if (id !== null && id.length > 0) return `https://www.youtube.com/watch?v=${id}`
      const shorts = parsed.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]+)/)
      if (shorts !== null) return `https://www.youtube.com/watch?v=${shorts[1]}`
    }
    // Everything else keeps its path and drops the query: `?t=42` and
    // `?utm_source=` do not change which video it is.
    return `${parsed.origin}${parsed.pathname.replace(/\/$/, '')}`
  } catch {
    return undefined
  }
}

/**
 * Classify one URL as a video, or return undefined.
 * @param {string} url
 * @returns {{url: string, host: string, kind: string} | undefined}
 */
export function videoOf(url) {
  let parsed
  try {
    parsed = new URL(String(url))
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  const host = parsed.hostname.replace(/^www\./, '').toLowerCase()
  const entry = VIDEO_HOSTS.find((candidate) => host === candidate.host || host.endsWith(`.${candidate.host}`))
  if (entry === undefined) return undefined
  const patterns = VIDEO_PATHS[entry.kind] ?? []
  // A bare host with no path is a home page, not a video.
  if (host === 'youtu.be') {
    if (parsed.pathname.replace(/\/+$/, '').length <= 1) return undefined
  } else if (patterns.length > 0 && !patterns.some((pattern) => pattern.test(parsed.pathname))) {
    return undefined
  }
  const canonical = canonicalVideoUrl(parsed.href)
  if (canonical === undefined) return undefined
  return { url: canonical, host: entry.host, kind: entry.kind }
}

/**
 * Every video a page points at, deduplicated, in the order the page mentions
 * them.
 *
 * Reads markdown links and bare URLs out of the extracted text. That is the
 * only channel available: no view of the runtime enumerates `<video>` or
 * `<iframe>` elements, so a page whose player is built by script and never
 * printed as a link is invisible here, and the caller is told so rather than
 * being handed an empty list that looks like "no video".
 *
 * @param {string} text extracted markdown
 * @param {string} [baseUrl] the page the text came from
 * @returns {{videos: Array<{url: string, host: string, kind: string, title?: string}>, pageIsVideo: boolean}}
 */
export function harvestVideos(text, baseUrl) {
  const found = new Map()
  const source = String(text ?? '')

  const add = (url, title) => {
    const video = videoOf(url)
    if (video === undefined) return
    const existing = found.get(video.url)
    if (existing === undefined) {
      found.set(video.url, title !== undefined && title.trim().length > 0 ? { ...video, title: title.trim().slice(0, 160) } : video)
    } else if (existing.title === undefined && title !== undefined && title.trim().length > 0) {
      existing.title = title.trim().slice(0, 160)
    }
  }

  // `[text](url)` — the label is the best title a page usually offers.
  for (const match of source.matchAll(/\[([^\]\n]{0,200})\]\((https?:\/\/[^\s)]+)\)/g)) add(match[2], match[1])
  // Bare URLs, which is how a player URL usually appears in a description.
  // Sentence punctuation is not part of the address: `see https://youtu.be/x.`
  // ends a sentence, it does not name a video whose id ends in a dot.
  for (const match of source.matchAll(/(?<![(\w])(https?:\/\/[^\s<>()[\]"']+)/g)) add(match[1].replace(/[.,;:!?]+$/, ''), undefined)

  const page = videoOf(baseUrl ?? '')
  if (page !== undefined) add(page.url, undefined)

  const videos = [...found.values()].slice(0, VIDEO_CAP)
  return { videos, pageIsVideo: page !== undefined }
}

/**
 * Pull the runtime's OCR section out of extracted markdown.
 *
 * `--image-text` appends a `## image text (OCR)` heading followed by one bullet
 * per image. The bullet has two shapes, and which one you get depends on the
 * page, not on the flag:
 *
 *   - <alt text> (<url>): <text>     the image had alt text
 *   - <url>: <text>                  it did not
 *
 * The section is the last thing in the document, so it is cut out and kept
 * apart: it is evidence about the page's pictures, not part of the page's prose.
 *
 * @param {string} content extracted markdown
 * @returns {{content: string, imageText: {entries: Array<{url: string, alt: string, text: string}>, chars: number} | undefined}}
 */
export function splitImageText(content) {
  const text = String(content ?? '')
  const heading = /^#{1,6}[ \t]*image text[^\n]*$/im
  const match = heading.exec(text)
  if (match === null) return { content: text, imageText: undefined }

  const body = text.slice(match.index + match[0].length)
  const entries = []
  for (const line of body.split(/\r?\n/)) {
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line)
    if (bullet === null) continue
    const entry = parseImageBullet(bullet[1].trim())
    if (entry !== undefined) entries.push(entry)
  }

  const kept = text.slice(0, match.index).replace(/\s+$/, '')
  return {
    content: kept,
    imageText: { entries, chars: entries.reduce((sum, entry) => sum + entry.text.length, 0) },
  }
}

/**
 * One OCR bullet, in either shape the runtime writes.
 *
 * The address is found first and the text is everything after the `): ` or `: `
 * that follows it. Splitting on the *last* colon would swallow half the address
 * into the text, and OCR text is full of colons of its own (`Price: 12 EUR`).
 *
 * @param {string} line a bullet with its marker removed
 * @returns {{url: string, alt: string, text: string} | undefined}
 */
function parseImageBullet(line) {
  // `- <alt> (<url>): <text>` — the address is inside the last parentheses
  // before the colon, and alt text may itself contain parentheses.
  const withAlt = /^(.*)\((https?:\/\/[^\s()]+)\):[ \t]*(.*)$/s.exec(line)
  if (withAlt !== null) {
    return { url: withAlt[2], alt: withAlt[1].trim(), text: withAlt[3].trim() }
  }
  // `- <url>: <text>` — no alt text, so the address leads.
  const bare = /^(https?:\/\/\S+?):[ \t]*(.*)$/s.exec(line)
  if (bare !== null) return { url: bare[1], alt: '', text: bare[2].trim() }
  return undefined
}

/**
 * Width and height from a PNG's IHDR chunk.
 *
 * The panel needs the aspect ratio before the bytes arrive, and the ledger
 * should not carry a 40 KB image just to remember that it is 1264×649.
 *
 * @param {Buffer} buffer
 * @returns {{width: number, height: number} | undefined}
 */
export function pngSize(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 24) return undefined
  const signature = buffer.subarray(0, 8).toString('hex')
  if (signature !== '89504e470d0a1a0a') return undefined
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') return undefined
  const width = buffer.readUInt32BE(16)
  const height = buffer.readUInt32BE(20)
  if (width === 0 || height === 0) return undefined
  return { width, height }
}
