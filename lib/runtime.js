/**
 * donsetch runtime provisioning.
 *
 * The npm package carries no binaries: a 40 MB payload inside a plugin tarball
 * is hostile to every install path (pnpm store, CI caches, offline mirrors) and
 * drags AGPL redistribution along with it. Instead the runtime is fetched once
 * from the upstream release, verified against the published SHA-256, and kept
 * in a user cache shared by every harness profile:
 *
 *   %USERPROFILE%\.dsh\.donsetch-studio\runtime\<version>\bin\donsetch.exe
 *
 * Nothing here writes into the plugin directory, so it also works when
 * node_modules is read-only (pnpm) or lives in a content-addressed store.
 *
 * @module donsetch-studio/runtime
 */
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import tls from 'node:tls'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { compareVersions, parseVersion } from './upstream.js'

/**
 * Upstream release the studio is built and tested against.
 *
 * This is the default a fresh machine gets, not a ceiling: {@link resolveRuntimeVersion}
 * prefers a runtime that is already installed here, so a newer release that the
 * panel installed keeps being the one that runs.
 */
export const RUNTIME_VERSION = '4.10.5'

const REPO = 'dondai44423/donsetch'
const EXE_NAME = process.platform === 'win32' ? 'donsetch.exe' : 'donsetch'
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * Digests pinned in this package, per release and target.
 *
 * The .sha256 published beside an asset comes from the same GitHub release as
 * the asset itself, so it proves the download is intact but not who produced
 * it: whoever can replace an asset can replace its checksum in the same edit.
 * Pinning the digest here means a forged archive has to match bytes this
 * repository already names, which takes a second compromised account.
 *
 * Entries exist only for targets that were downloaded and checked on a real
 * machine; anything else falls back to the release checksum and is labelled
 * unpinned in the marker and in describeRuntime().
 */
const PINNED_SHA256 = {
  '4.10.5': {
    'win32-x64': '437876243936063c2f9148cb842073b531469787ee0f344da35d3646fa9a7df8',
  },
}

/** Release asset published for each supported target. */
const ASSETS = {
  'win32-x64': 'donsetch-win32-x64.tar.gz',
  'darwin-arm64': 'donsetch-darwin-arm64.tar.gz',
  'darwin-x64': 'donsetch-darwin-x64.tar.gz',
  'linux-x64': 'donsetch-linux-x64.tar.gz',
  'linux-arm64': 'donsetch-linux-arm64.tar.gz',
}

/** Root of the shared runtime cache (override with DONSETCH_STUDIO_HOME). */
export function runtimeHome() {
  const custom = process.env.DONSETCH_STUDIO_HOME
  if (typeof custom === 'string' && custom.trim().length > 0) return path.resolve(custom.trim())
  return path.join(os.homedir(), '.dsh', '.donsetch-studio', 'runtime')
}

/** Paths for one runtime version. */
export function runtimeLayout(version = RUNTIME_VERSION) {
  const home = runtimeHome()
  const dir = path.join(home, version)
  return {
    home,
    dir,
    binary: path.join(dir, 'bin', EXE_NAME),
    marker: path.join(dir, 'runtime.json'),
    cert: path.join(home, 'node-roots.pem'),
  }
}

/**
 * Targets that run someone else's asset.
 *
 * Upstream publishes no ARM64 Windows build, but Windows 11 on ARM runs x64
 * binaries under emulation, and a native ARM64 Node reports `win32-arm64`.
 * Pointing that at the x64 archive is the supported route; refusing to start
 * would have looked like the plugin being broken on exactly those machines.
 */
const TARGET_ALIASES = {
  'win32-arm64': 'win32-x64',
}

/** Target key used for asset lookup and digest pinning. */
export function targetKey(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`
  return TARGET_ALIASES[key] ?? key
}

/** Release asset name for a platform/arch pair, if upstream ships one. */
export function assetName(platform = process.platform, arch = process.arch) {
  return ASSETS[targetKey(platform, arch)]
}

/** Digest this package pins for one release target, or undefined. */
export function pinnedDigest(version = RUNTIME_VERSION, key = targetKey()) {
  return PINNED_SHA256[version]?.[key]
}

/**
 * Compare archive bytes against a digest known in advance. Pure and exported
 * so the tampered path can be tested without a 17 MB download.
 */
export function verifyArchiveDigest(archive, expected, label = 'runtime archive') {
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/i.test(expected)) {
    throw new Error(`${label}: no valid digest to verify against`)
  }
  const actual = sha256(archive)
  if (actual !== expected.toLowerCase()) {
    throw new Error(`${label} checksum mismatch: expected ${expected}, got ${actual}`)
  }
  return actual
}

function readMarker(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : undefined
  } catch {
    return undefined
  }
}

function certIfPresent(file) {
  try {
    return existsSync(file) && statSync(file).size > 0 ? file : undefined
  } catch {
    return undefined
  }
}

/**
 * Write a PEM bundle of Node's own trust store once, for sandboxes where
 * donsetch cannot read the OS certificate store (it fails closed with
 * "tls: no root certs loaded" instead of falling back).
 */
export function ensureCertFile() {
  const layout = runtimeLayout()
  const existing = certIfPresent(layout.cert)
  if (existing !== undefined) return existing
  const roots = Array.isArray(tls.rootCertificates) ? tls.rootCertificates : []
  if (roots.length === 0) return undefined
  try {
    mkdirSync(layout.home, { recursive: true })
    writeFileSync(layout.cert, `${roots.join('\n')}\n`, 'utf8')
    return layout.cert
  } catch {
    return undefined
  }
}

/** A runtime that already exists on this machine, without touching the network. */
export function cachedRuntime(version = RUNTIME_VERSION) {
  const layout = runtimeLayout(version)
  if (!existsSync(layout.binary)) return undefined
  const marker = readMarker(layout.marker)
  return {
    source: 'cache',
    version,
    binary: layout.binary,
    cert: certIfPresent(layout.cert) ?? ensureCertFile(),
    dir: layout.dir,
    bytes: Number(marker?.bytes) || undefined,
    digest: typeof marker?.sha256 === 'string' ? marker.sha256 : undefined,
    pinned: marker?.pinned === true,
    installedAt: typeof marker?.installedAt === 'string' ? marker.installedAt : undefined,
  }
}

/**
 * Every runtime already unpacked in the cache, newest first.
 *
 * The directory name is the version, so the set of directories *is* the set of
 * installs; a directory without a binary is a failed install and is skipped
 * rather than counted.
 */
export function installedRuntimes() {
  const home = runtimeHome()
  let entries
  try {
    entries = readdirSync(home, { withFileTypes: true })
  } catch {
    return []
  }
  const installed = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const version = parseVersion(entry.name)
    if (version === undefined) continue
    const runtime = cachedRuntime(version)
    if (runtime === undefined) continue
    installed.push({
      version,
      binary: runtime.binary,
      dir: runtime.dir,
      bytes: runtime.bytes,
      digest: runtime.digest,
      pinned: runtime.pinned,
      installedAt: runtime.installedAt,
    })
  }
  installed.sort((one, two) => compareVersions(two.version, one.version))
  return installed
}

/**
 * Which runtime this host should run.
 *
 * An explicit request wins (plugin config, then DONSETCH_VERSION), then the
 * install this machine last chose, then the newest install, then the release
 * this package was built against. Nonsense in either override throws instead of
 * silently running a different version than the one that was asked for.
 */
export function resolveRuntimeVersion(requested) {
  const explicit = requested ?? process.env.DONSETCH_VERSION
  const origin = requested !== undefined && requested !== null ? 'the configured runtime version' : 'DONSETCH_VERSION'
  if (explicit !== undefined && explicit !== null && String(explicit).trim().length > 0) {
    const version = parseVersion(String(explicit))
    if (version === undefined) {
      throw new Error(`${origin} "${String(explicit).trim()}" is not a donsetch release version (expected something like 5.7.3)`)
    }
    return version
  }
  const installed = installedRuntimes()
  const chosen = preferredVersion()
  if (chosen !== undefined && installed.some((runtime) => runtime.version === chosen)) return chosen
  if (installed.length > 0) return installed[0].version
  return RUNTIME_VERSION
}

function preferenceFile() {
  return path.join(runtimeHome(), 'preferred.json')
}

/** The install this machine last switched to, if it is still on disk. */
export function preferredVersion() {
  const parsed = readMarker(preferenceFile())
  if (parsed === undefined) return undefined
  const version = parseVersion(parsed.version)
  return version !== undefined && existsSync(runtimeLayout(version).binary) ? version : undefined
}

/**
 * Remember which install to start next time.
 *
 * Without this, "install an older release" would look like it worked and then
 * silently revert on the next host start, because the newest install would win.
 */
export function preferRuntime(version) {
  const target = parseVersion(version)
  if (target === undefined) throw new Error(`"${String(version)}" is not a donsetch release version`)
  const file = preferenceFile()
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify({ version: target, chosenAt: new Date().toISOString() }, null, 2))
  return target
}

/**
 * Best-effort synchronous view used for status display before anything runs.
 * Never downloads.
 *
 * The bundled copy under `bin/` is a development convenience and is exactly one
 * release, so it only answers for that release: reporting a bundled 4.10.5 as
 * the requested 5.7.3 would put a version the user asked for in the header while
 * running the one they replaced.
 */
export function peekRuntime(version = RUNTIME_VERSION) {
  const explicit = process.env.DONSETCH_BIN
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    const binary = path.resolve(explicit.trim())
    if (existsSync(binary)) return { source: 'env', binary, cert: ensureCertFile(), dir: path.dirname(binary) }
  }
  const cached = cachedRuntime(version)
  if (cached !== undefined) return cached
  if (version === RUNTIME_VERSION) {
    const bundled = path.join(PACKAGE_ROOT, 'bin', EXE_NAME)
    if (existsSync(bundled)) {
      const bundledCert = path.join(PACKAGE_ROOT, 'certs', 'node-roots.pem')
      return { source: 'bundled', version, binary: bundled, cert: certIfPresent(bundledCert) ?? ensureCertFile(), dir: path.dirname(bundled) }
    }
  }
  return undefined
}

const inflight = new Map()

/**
 * Resolve a usable runtime, downloading it once when it is not present.
 *
 * Resolution order: explicit binary (config) → DONSETCH_BIN → cached download →
 * bundled copy (development checkout, and only for its own version) → fresh
 * download. Downloads are memoised per version, so a tool call that arrives
 * while the panel is installing that same version joins it instead of racing.
 *
 * @param {{version?: string, binary?: string, onProgress?: (event: {phase: string, [key: string]: unknown}) => void}} [options]
 * @returns {Promise<{source: string, version?: string, binary: string, cert?: string, dir: string, bytes?: number}>}
 */
export function ensureRuntime(options = {}) {
  const version = options.version ?? RUNTIME_VERSION
  const explicit = options.binary ?? process.env.DONSETCH_BIN
  if (typeof explicit === 'string' && explicit.trim().length > 0) {
    const binary = path.resolve(explicit.trim())
    if (!existsSync(binary)) throw new Error(`donsetch binary not found at ${binary}`)
    return Promise.resolve({ source: 'config', binary, cert: ensureCertFile(), dir: path.dirname(binary) })
  }
  const ready = peekRuntime(version)
  if (ready !== undefined) return Promise.resolve(ready)
  let pending = inflight.get(version)
  if (pending === undefined) {
    pending = provision(version, options.onProgress).finally(() => inflight.delete(version))
    inflight.set(version, pending)
  }
  return pending
}

/**
 * Download and unpack one release into the cache.
 *
 * Separate from {@link ensureRuntime} because it is a deliberate upgrade of a
 * version that is not the one in use, and because it must not be skipped by the
 * "already have a runtime" shortcut.
 */
export async function installVersion(version, options = {}) {
  const target = parseVersion(version)
  if (target === undefined) throw new Error(`"${String(version)}" is not a donsetch release version (expected something like 5.7.3)`)
  const pending = inflight.get(target)
  if (pending !== undefined) return pending
  const installing = provision(target, options.onProgress).finally(() => inflight.delete(target))
  inflight.set(target, installing)
  return installing
}

/** Clear the memoised in-flight downloads (tests). */
export function resetRuntimeCache() {
  inflight.clear()
}

/** Human-readable state for the panel header. */
export function describeRuntime(version = RUNTIME_VERSION) {
  const asset = assetName()
  const layout = runtimeLayout(version)
  const current = peekRuntime(version)
  return {
    version,
    platform: process.platform,
    arch: process.arch,
    asset,
    supported: asset !== undefined,
    pinned: pinnedDigest(version) !== undefined,
    emulated: targetKey() !== `${process.platform}-${process.arch}`,
    home: layout.home,
    binary: current?.binary,
    source: current?.source ?? 'download-needed',
    bytes: current?.bytes,
    installedAt: current?.installedAt,
    defaultVersion: RUNTIME_VERSION,
    bundled: existsSync(path.join(PACKAGE_ROOT, 'bin', EXE_NAME)),
    installed: installedRuntimes().map((runtime) => ({
      version: runtime.version,
      bytes: runtime.bytes,
      pinned: runtime.pinned,
      installedAt: runtime.installedAt,
    })),
  }
}

/**
 * Fetch a release asset into memory, reporting bytes as they arrive.
 *
 * A 17 MB download behind a spinner is indistinguishable from a hang, so the
 * stream is read by hand and the panel gets `received`/`total` while it runs.
 */
async function download(url, onBytes) {
  const response = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'donsetch-studio' } })
  if (!response.ok) throw new Error(`GET ${url} → HTTP ${response.status}`)
  const total = Number(response.headers.get('content-length')) || 0
  const reader = typeof response.body?.getReader === 'function' ? response.body.getReader() : undefined
  if (reader === undefined) {
    const buffer = Buffer.from(await response.arrayBuffer())
    if (buffer.length === 0) throw new Error(`GET ${url} returned an empty body`)
    onBytes?.({ received: buffer.length, total: buffer.length })
    return buffer
  }
  const chunks = []
  let received = 0
  let reported = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done === true) break
    const chunk = Buffer.from(value)
    chunks.push(chunk)
    received += chunk.length
    const now = Date.now()
    if (onBytes !== undefined && (now - reported > 400 || received === total)) {
      reported = now
      onBytes({ received, total })
    }
  }
  const buffer = Buffer.concat(chunks)
  if (buffer.length === 0) throw new Error(`GET ${url} returned an empty body`)
  return buffer
}

function parseSha256(text) {
  const match = /^([0-9a-f]{64})\b/i.exec(String(text).trim())
  if (match === null) throw new Error('the upstream .sha256 file did not contain a checksum')
  return match[1].toLowerCase()
}

/** The release's own checksum file, when it can be fetched at all. */
async function publishedChecksum(url) {
  try {
    return parseSha256((await download(url)).toString('utf8'))
  } catch {
    return undefined
  }
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

async function provision(version, onProgress) {
  const asset = assetName()
  if (asset === undefined) {
    throw new Error(`donsetch publishes no prebuilt runtime for ${process.platform}-${process.arch}; set DONSETCH_BIN to a donsetch executable`)
  }
  const layout = runtimeLayout(version)
  const pinned = pinnedDigest(version, targetKey())
  const base = `https://github.com/${REPO}/releases/download/v${version}`
  mkdirSync(layout.home, { recursive: true })
  const previous = readMarker(layout.marker)

  onProgress?.({ phase: 'download', asset, url: `${base}/${asset}`, pinned: pinned !== undefined, version })
  const archive = await download(`${base}/${asset}`, (bytes) => {
    onProgress?.({ phase: 'download', asset, version, received: bytes.received, total: bytes.total, pinned: pinned !== undefined })
  })
  onProgress?.({ phase: 'verify', bytes: archive.length, pinned: pinned !== undefined, version })
  const published = await publishedChecksum(`${base}/${asset}.sha256`)
  const label = `donsetch ${version} (${asset})`
  if (pinned !== undefined && published !== undefined && published !== pinned) {
    throw new Error(`${label}: the release now advertises ${published}, but this package pins ${pinned}; refusing to install bytes this version does not describe`)
  }
  const expected = pinned ?? published
  if (expected === undefined) {
    throw new Error(`${label}: no digest is pinned in this package and the release publishes none; refusing to extract`)
  }
  // Trust on first use: an unpinned release has no digest this package can vouch
  // for, so the digest recorded by the first install becomes the reference. A
  // release that silently changes its bytes afterwards is exactly the re-upload
  // the pin exists to catch, and it is refused rather than accepted twice.
  const recorded = typeof previous?.sha256 === 'string' && previous.pinned !== true ? previous.sha256 : undefined
  if (recorded !== undefined && recorded !== expected) {
    throw new Error(`${label}: this machine installed ${version} as ${recorded}, but the release now advertises ${expected}; refusing to replace it with different bytes (delete ${layout.dir} to accept the re-upload)`)
  }
  const actual = verifyArchiveDigest(archive, expected, label)

  onProgress?.({ phase: 'extract', bytes: archive.length })
  const staging = `${layout.dir}.staging-${process.pid}-${Date.now().toString(36)}`
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true })
  try {
    extractTarGz(archive, staging)
    // Upstream ships a flat archive (donsetch.exe next to its DLLs); the cache
    // keeps them together in bin/ so the loader finds the DLLs beside the exe.
    const flatBinary = path.join(staging, EXE_NAME)
    if (!existsSync(path.join(staging, 'bin', EXE_NAME)) && existsSync(flatBinary)) {
      const binDir = path.join(staging, 'bin')
      mkdirSync(binDir, { recursive: true })
      for (const entry of readdirSync(staging)) {
        if (entry === 'bin') continue
        renameSync(path.join(staging, entry), path.join(binDir, entry))
      }
    }
    const binary = path.join(staging, 'bin', EXE_NAME)
    if (!existsSync(binary)) throw new Error(`donsetch archive ${asset} did not contain ${EXE_NAME}`)
    if (process.platform !== 'win32') chmodSync(binary, 0o755)
    writeFileSync(path.join(staging, 'runtime.json'), JSON.stringify({
      version,
      asset,
      sha256: actual,
      pinned: pinned !== undefined,
      checksumSource: pinned !== undefined ? 'package' : 'release',
      bytes: archive.length,
      installedAt: new Date().toISOString(),
    }, null, 2))
    // Another process may have won the race; either way the files are identical.
    if (existsSync(layout.dir)) rmSync(layout.dir, { recursive: true, force: true })
    renameSync(staging, layout.dir)
  } catch (error) {
    rmSync(staging, { recursive: true, force: true })
    throw error
  }

  onProgress?.({ phase: 'ready', bytes: archive.length })
  const runtime = cachedRuntime(version)
  if (runtime === undefined) throw new Error('donsetch runtime vanished after extraction')
  return { ...runtime, source: 'download', bytes: archive.length }
}

/** Read a NUL-terminated string out of a tar header slice. */
function field(header, offset, length) {
  const slice = header.subarray(offset, offset + length)
  const zero = slice.indexOf(0)
  return slice.subarray(0, zero === -1 ? slice.length : zero).toString('utf8').trim()
}

/**
 * Minimal ustar/gzip extraction. donsetch ships a flat archive (three files in
 * bin/), so only regular files, directories and PAX/GNU long names matter.
 */
export function extractTarGz(buffer, destination) {
  const tar = gunzipSync(buffer)
  let offset = 0
  let longName
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512)
    if (header.every((byte) => byte === 0)) break
    const name = field(header, 0, 100)
    const prefix = field(header, 345, 155)
    const size = Number.parseInt(field(header, 124, 12) || '0', 8)
    const type = String.fromCharCode(header[156] || 0x30)
    const dataStart = offset + 512
    const data = tar.subarray(dataStart, dataStart + size)
    offset = dataStart + Math.ceil(size / 512) * 512

    if (type === 'L') {
      longName = data.subarray(0, data.indexOf(0) === -1 ? data.length : data.indexOf(0)).toString('utf8')
      continue
    }
    if (type === 'x' || type === 'g' || type === 'K') continue

    const relative = (longName ?? (prefix.length > 0 ? `${prefix}/${name}` : name)).replace(/^\.\//, '')
    longName = undefined
    if (relative.length === 0) continue
    if (path.isAbsolute(relative) || relative.split(/[\\/]/).includes('..')) {
      throw new Error(`refusing to extract a tar entry outside the target: ${relative}`)
    }
    const target = path.join(destination, relative)
    if (type === '5') {
      mkdirSync(target, { recursive: true })
      continue
    }
    if (type !== '0' && type !== '\u0000') continue
    mkdirSync(path.dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
}
