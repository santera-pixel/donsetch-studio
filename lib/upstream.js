/**
 * Upstream release discovery.
 *
 * The runtime is a separate download from a GitHub release, so the release this
 * package was built against is not the release it could run: upstream moves on
 * and a pinned constant cannot see that happen. This module answers exactly one
 * question — which release exists right now — and it answers it in the order
 * that costs the least and degrades the softest:
 *
 *   1. the REST API, which also carries the notes and the asset sizes but is
 *      rate limited per IP;
 *   2. the `/releases/latest` redirect, which is one header and no body, so it
 *      keeps working where a sandbox blocks the API host;
 *   3. the releases page itself, scanned for tag links.
 *
 * All three paths return the same descriptor. The descriptor only ever names a
 * version that matched {@link RELEASE_PATTERN}: a version is interpolated into a
 * download URL later, so it is never taken from a response unchecked.
 *
 * @module donsetch-studio/upstream
 */

/** Upstream project that publishes the donsetch runtime. */
export const UPSTREAM_REPO = 'dondai44423/donsetch'

/** How long one answer is reused before the network is asked again. */
export const CACHE_TTL_MS = 10 * 60_000

/** Strict release version shape. Everything else is refused, not repaired. */
export const RELEASE_PATTERN = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z][0-9A-Za-z.-]{0,23})?$/

const API_URL = `https://api.github.com/repos/${UPSTREAM_REPO}/releases?per_page=8`
const LATEST_URL = `https://github.com/${UPSTREAM_REPO}/releases/latest`
const PAGE_URL = `https://github.com/${UPSTREAM_REPO}/releases`
const BODY_CAP = 4_000_000
const NOTES_CAP = 4_000
const USER_AGENT = 'donsetch-studio'

function text(value, cap) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed.length === 0) return undefined
  return trimmed.length > cap ? trimmed.slice(0, cap) : trimmed
}

/**
 * Normalise a tag or version string to `MAJOR.MINOR.PATCH[-pre]`.
 *
 * `v` prefixes are dropped because upstream tags both ways; anything that is
 * not a release version returns undefined rather than a guess.
 */
export function parseVersion(value) {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().replace(/^v/i, '')
  return RELEASE_PATTERN.test(trimmed) ? trimmed : undefined
}

/** True only for an already-normalised release version. */
export function isReleaseVersion(value) {
  return typeof value === 'string' && RELEASE_PATTERN.test(value)
}

function splitVersion(value) {
  const normalised = parseVersion(value)
  if (normalised === undefined) return undefined
  const dash = normalised.indexOf('-')
  const core = dash === -1 ? normalised : normalised.slice(0, dash)
  const pre = dash === -1 ? undefined : normalised.slice(dash + 1)
  const numbers = core.split('.').map((part) => Number.parseInt(part, 10))
  return { numbers, pre }
}

/**
 * Order two release versions: -1 when `a` is older, 0 when equal, 1 when newer.
 *
 * Unparsable input compares equal, so a caller that forgets to validate cannot
 * mistake garbage for "newer" and offer an install.
 */
export function compareVersions(a, b) {
  const left = splitVersion(a)
  const right = splitVersion(b)
  if (left === undefined || right === undefined) return 0
  for (let index = 0; index < 3; index += 1) {
    if (left.numbers[index] !== right.numbers[index]) return left.numbers[index] > right.numbers[index] ? 1 : -1
  }
  if (left.pre === right.pre) return 0
  // A release outranks any of its own prereleases.
  if (left.pre === undefined) return 1
  if (right.pre === undefined) return -1
  const leftParts = left.pre.split('.')
  const rightParts = right.pre.split('.')
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const one = leftParts[index]
    const two = rightParts[index]
    if (one === undefined) return -1
    if (two === undefined) return 1
    const oneNumeric = /^\d+$/.test(one)
    const twoNumeric = /^\d+$/.test(two)
    if (oneNumeric && twoNumeric) {
      if (Number(one) !== Number(two)) return Number(one) > Number(two) ? 1 : -1
      continue
    }
    if (oneNumeric !== twoNumeric) return oneNumeric ? -1 : 1
    if (one !== two) return one > two ? 1 : -1
  }
  return 0
}

function descriptor(version, fields = {}) {
  return {
    version,
    tag: `v${version}`,
    name: `donsetch v${version}`,
    url: `https://github.com/${UPSTREAM_REPO}/releases/tag/v${version}`,
    notes: '',
    assets: [],
    prerelease: false,
    ...fields,
  }
}

/** Turn one REST release object into the descriptor the panel reads. */
export function parseRelease(body) {
  if (body === null || typeof body !== 'object') return undefined
  const version = parseVersion(body.tag_name) ?? parseVersion(body.name)
  if (version === undefined) return undefined
  const assets = Array.isArray(body.assets)
    ? body.assets
      .filter((asset) => asset !== null && typeof asset === 'object' && typeof asset.name === 'string')
      .map((asset) => ({
        name: asset.name,
        size: Number(asset.size) > 0 ? Number(asset.size) : 0,
        url: text(asset.browser_download_url, 500),
      }))
    : []
  return descriptor(version, {
    tag: text(body.tag_name, 80) ?? `v${version}`,
    name: text(body.name, 160) ?? `donsetch v${version}`,
    url: text(body.html_url, 500) ?? `https://github.com/${UPSTREAM_REPO}/releases/tag/v${version}`,
    publishedAt: text(body.published_at, 40),
    notes: text(body.body, NOTES_CAP) ?? '',
    prerelease: body.prerelease === true,
    assets,
  })
}

/**
 * Pick the newest usable release out of a REST list.
 *
 * Drafts are dropped (they are not public), and a list that only holds
 * prereleases yields the newest of those rather than nothing: an installer that
 * refuses to mention what exists is worse than one that labels it.
 */
export function pickLatest(body) {
  const list = Array.isArray(body) ? body : [body]
  const releases = list
    .filter((entry) => entry !== null && typeof entry === 'object' && entry.draft !== true)
    .map(parseRelease)
    .filter((release) => release !== undefined)
  if (releases.length === 0) return undefined
  const stable = releases.filter((release) => release.prerelease !== true)
  const pool = stable.length > 0 ? stable : releases
  return pool.reduce((best, release) => (compareVersions(release.version, best.version) > 0 ? release : best))
}

/** Extract a release version out of a `/releases/tag/<tag>` url. */
export function parseTagUrl(url) {
  if (typeof url !== 'string') return undefined
  const match = /\/releases\/tag\/([^/?#]+)/.exec(url)
  if (match === null) return undefined
  let decoded
  try {
    decoded = decodeURIComponent(match[1])
  } catch {
    return undefined
  }
  return parseVersion(decoded)
}

/** Highest `/releases/tag/...` version mentioned by a releases page. */
export function parseReleasesHtml(html) {
  if (typeof html !== 'string' || html.length === 0) return undefined
  const found = new Set()
  const pattern = /\/releases\/tag\/([A-Za-z0-9._-]{1,40})/g
  let match
  while ((match = pattern.exec(html)) !== null) {
    const version = parseVersion(match[1])
    if (version !== undefined) found.add(version)
  }
  if (found.size === 0) return undefined
  return [...found].reduce((best, version) => (compareVersions(version, best) > 0 ? version : best))
}

/** The asset a release publishes under `name`, when it publishes one. */
export function releaseAsset(release, name) {
  if (release === undefined || typeof name !== 'string') return undefined
  const assets = Array.isArray(release.assets) ? release.assets : []
  return assets.find((asset) => asset.name === name)
}

// --------------------------------------------------------------- discovery

let cache = { at: 0, release: undefined, attempts: [] }

/** Forget the cached answer (tests, and the panel's forced refresh). */
export function resetReleaseCache() {
  cache = { at: 0, release: undefined, attempts: [] }
}

function reason(error) {
  const message = error instanceof Error ? error.message : String(error)
  return message.trim().length > 0 ? message : 'unknown error'
}

async function fetchText(url, { timeoutMs, redirect = 'follow', accept }) {
  const call = typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined
  if (call === undefined) throw new Error('this Node build has no fetch')
  const response = await call(url, {
    redirect,
    headers: { accept, 'user-agent': USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  })
  return response
}

async function fromApi(timeoutMs) {
  const response = await fetchText(API_URL, { timeoutMs, accept: 'application/vnd.github+json' })
  if (!response.ok) {
    const remaining = response.headers?.get?.('x-ratelimit-remaining')
    throw new Error(`HTTP ${response.status}${remaining === '0' ? ' (rate limited)' : ''}`)
  }
  const release = pickLatest(await response.json())
  if (release === undefined) throw new Error('no release in the response')
  return { ...release, source: 'api' }
}

async function fromRedirect(timeoutMs) {
  const response = await fetchText(LATEST_URL, { timeoutMs, redirect: 'manual', accept: 'text/html' })
  const location = response.headers?.get?.('location')
  const version = parseTagUrl(location)
  if (version !== undefined) return descriptor(version, { source: 'redirect' })
  // Some proxies stop rewriting Location but still hand back the page.
  const page = parseReleasesHtml(await response.text())
  if (page === undefined) throw new Error(`HTTP ${response.status} with no release tag in the redirect`)
  return descriptor(page, { source: 'redirect' })
}

async function fromPage(timeoutMs) {
  const response = await fetchText(PAGE_URL, { timeoutMs, accept: 'text/html' })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const html = (await response.text()).slice(0, BODY_CAP)
  const version = parseReleasesHtml(html)
  if (version === undefined) throw new Error(`HTTP ${response.status} with no release tag on the page`)
  return descriptor(version, { source: 'page' })
}

/**
 * Newest published release, cached for {@link CACHE_TTL_MS}.
 *
 * Each source is tried in turn and every failure is kept, so an unreadable
 * answer says which host refused and how instead of "update check failed".
 *
 * @param {{refresh?: boolean, timeoutMs?: number}} [options]
 * @returns {Promise<{version: string, tag: string, name: string, url: string,
 *   notes: string, assets: {name: string, size: number, url?: string}[],
 *   prerelease: boolean, publishedAt?: string, source: string,
 *   cached: boolean, checkedAt: string}>}
 */
export async function latestRelease(options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? Math.min(options.timeoutMs, 30_000) : 8_000
  if (options.refresh !== true && cache.release !== undefined && Date.now() - cache.at < CACHE_TTL_MS) {
    return { ...cache.release, cached: true, attempts: cache.attempts, checkedAt: new Date(cache.at).toISOString() }
  }
  const attempts = []
  for (const [label, probe] of [['api', fromApi], ['redirect', fromRedirect], ['page', fromPage]]) {
    try {
      const release = await probe(timeoutMs)
      cache = { at: Date.now(), release, attempts }
      return { ...release, cached: false, attempts, checkedAt: new Date(cache.at).toISOString() }
    } catch (error) {
      attempts.push({ source: label, error: reason(error) })
    }
  }
  throw new Error(`could not reach the upstream release list (${attempts.map((attempt) => `${attempt.source}: ${attempt.error}`).join('; ')})`)
}
