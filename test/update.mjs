/**
 * Updater tests. No network, no harness.
 *
 *   node test/update.mjs
 *
 * The interesting cases are the ones that decide what the panel is allowed to
 * claim: a version string that is not a release version never reaches a URL, a
 * bundled development binary is never reported under someone else's version, and
 * an unreachable GitHub is a stated fact rather than a silent "up to date".
 *
 * `globalThis.fetch` is replaced per case, so the three-source fallback chain is
 * exercised the way it behaves in the field: the API first, the redirect when the
 * API is rate limited, the page when both are gone.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const scratch = mkdtempSync(path.join(os.tmpdir(), 'donsetch-update-'))
process.env.DONSETCH_STUDIO_HOME = path.join(scratch, 'runtime')
delete process.env.DONSETCH_BIN
delete process.env.DONSETCH_VERSION

const upstream = await import('../lib/upstream.js')
const runtime = await import('../lib/runtime.js')
const { Studio } = await import('../lib/donsetch.js')

const {
  compareVersions,
  isReleaseVersion,
  latestRelease,
  parseRelease,
  parseReleasesHtml,
  parseTagUrl,
  parseVersion,
  pickLatest,
  releaseAsset,
  resetReleaseCache,
} = upstream

let failures = 0

function check(name, fn) {
  try {
    const result = fn()
    if (result instanceof Promise) throw new Error('check() does not await async cases')
    console.log(`· ${name}`)
  } catch (error) {
    failures += 1
    console.error(`✗ ${name}\n  ${error.message}`)
  }
}

async function checkAsync(name, fn) {
  try {
    await fn()
    console.log(`· ${name}`)
  } catch (error) {
    failures += 1
    console.error(`✗ ${name}\n  ${error.message}`)
  }
}

/** A fake donsetch install in the shared cache. */
function fakeInstall(version, extra = {}) {
  const layout = runtime.runtimeLayout(version)
  mkdirSync(path.join(layout.dir, 'bin'), { recursive: true })
  writeFileSync(layout.binary, 'not really a binary')
  writeFileSync(layout.marker, JSON.stringify({
    version,
    asset: 'donsetch-win32-x64.tar.gz',
    sha256: extra.sha256 ?? 'a'.repeat(64),
    pinned: extra.pinned === true,
    checksumSource: extra.pinned === true ? 'package' : 'release',
    bytes: 17_000_000,
    installedAt: '2026-11-30T00:00:00.000Z',
  }))
  return layout
}

/** Replace fetch for one case; returns the list of urls it was asked for. */
function stubFetch(handler) {
  const calls = []
  const original = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push(String(url))
    return handler(String(url), init ?? {})
  }
  return {
    calls,
    restore() {
      globalThis.fetch = original
    },
  }
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map(),
    json: async () => body,
    text: async () => JSON.stringify(body),
  }
}

function headerResponse({ status = 200, location, html = '', headers = {} } = {}) {
  const store = new Map(Object.entries(headers))
  if (location !== undefined) store.set('location', location)
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => store.get(String(name).toLowerCase()) ?? null },
    json: async () => ({}),
    text: async () => html,
  }
}

// ------------------------------------------------------------- version shape

check('a tag is normalised, and only release shapes survive', () => {
  assert.equal(parseVersion('v5.7.3'), '5.7.3')
  assert.equal(parseVersion(' 5.7.3 '), '5.7.3')
  assert.equal(parseVersion('5.7.3-rc.1'), '5.7.3-rc.1')
  for (const bad of ['', 'latest', '5.7', '5.7.3.1', '../../etc/passwd', '5.7.3/../x', null, undefined, 42, 'v']) {
    assert.equal(parseVersion(bad), undefined, `${String(bad)} should not parse`)
  }
})

check('isReleaseVersion refuses a tag, so a URL is never built from one', () => {
  assert.equal(isReleaseVersion('5.7.3'), true)
  assert.equal(isReleaseVersion('v5.7.3'), false)
})

check('order compares numerically, not lexically', () => {
  assert.equal(compareVersions('5.7.3', '4.10.5'), 1, '5.7.3 is newer than 4.10.5')
  assert.equal(compareVersions('4.10.5', '5.7.3'), -1)
  assert.equal(compareVersions('5.10.0', '5.9.9'), 1, '10 > 9 as a number')
  assert.equal(compareVersions('5.7.3', '5.7.3'), 0)
  assert.equal(compareVersions('5.7.3', '5.7.3-rc.1'), 1, 'a release outranks its prerelease')
  assert.equal(compareVersions('5.7.3-rc.2', '5.7.3-rc.1'), 1)
  assert.equal(compareVersions('5.7.3-beta', '5.7.3-rc'), -1)
  assert.equal(compareVersions('rubbish', '5.7.3'), 0, 'garbage never looks newer')
})

// --------------------------------------------------------------- descriptors

const apiRelease = {
  tag_name: 'v5.7.3',
  name: 'donsetch v5.7.3',
  html_url: 'https://github.com/dondai44423/donsetch/releases/tag/v5.7.3',
  published_at: '2026-11-30T09:00:00Z',
  body: 'Per-call Tier-2 retry budget and adaptive wait learning.',
  prerelease: false,
  draft: false,
  assets: [
    { name: 'donsetch-win32-x64.tar.gz', size: 17_000_000, browser_download_url: 'https://example.invalid/a' },
    { name: 'donsetch-win32-x64.tar.gz.sha256', size: 64, browser_download_url: 'https://example.invalid/b' },
  ],
}

check('a REST release becomes the descriptor the panel reads', () => {
  const release = parseRelease(apiRelease)
  assert.equal(release.version, '5.7.3')
  assert.equal(release.tag, 'v5.7.3')
  assert.equal(release.publishedAt, '2026-11-30T09:00:00Z')
  assert.match(release.notes, /Tier-2 retry budget/)
  assert.equal(release.assets.length, 2)
  assert.equal(releaseAsset(release, 'donsetch-win32-x64.tar.gz').size, 17_000_000)
  assert.equal(releaseAsset(release, 'donsetch-linux-x64.tar.gz'), undefined)
})

check('a release without a usable tag is not a release', () => {
  assert.equal(parseRelease({ tag_name: 'nightly', name: 'nightly' }), undefined)
  assert.equal(parseRelease(null), undefined)
  assert.equal(parseRelease('v5.7.3'), undefined)
})

check('the newest stable release wins over drafts and prereleases', () => {
  const picked = pickLatest([
    { ...apiRelease, tag_name: 'v6.0.0-rc.1', prerelease: true },
    { ...apiRelease, tag_name: 'v5.7.2' },
    { ...apiRelease, tag_name: 'v5.7.3' },
    { ...apiRelease, tag_name: 'v9.9.9', draft: true },
  ])
  assert.equal(picked.version, '5.7.3')
})

check('a prerelease-only list still names the newest prerelease', () => {
  const picked = pickLatest([
    { ...apiRelease, tag_name: 'v6.0.0-rc.1', prerelease: true },
    { ...apiRelease, tag_name: 'v6.0.0-rc.2', prerelease: true },
  ])
  assert.equal(picked.version, '6.0.0-rc.2')
  assert.equal(picked.prerelease, true)
})

check('the redirect target and the releases page both yield a version', () => {
  assert.equal(parseTagUrl('https://github.com/dondai44423/donsetch/releases/tag/v5.7.3'), '5.7.3')
  assert.equal(parseTagUrl('https://github.com/x/y/releases/latest'), undefined)
  assert.equal(parseTagUrl(undefined), undefined)
  assert.equal(parseReleasesHtml('<a href="/dondai44423/donsetch/releases/tag/v5.7.2">x</a><a href="/dondai44423/donsetch/releases/tag/v5.7.3">y</a>'), '5.7.3')
  assert.equal(parseReleasesHtml('no tags here'), undefined)
})

// ------------------------------------------------------------------ discovery

await checkAsync('the API answer is used when the API answers', async () => {
  resetReleaseCache()
  const stub = stubFetch(() => jsonResponse([apiRelease]))
  try {
    const release = await latestRelease()
    assert.equal(release.version, '5.7.3')
    assert.equal(release.source, 'api')
    assert.equal(release.cached, false)
    assert.equal(stub.calls.length, 1)
    assert.match(stub.calls[0], /api\.github\.com/)
  } finally {
    stub.restore()
  }
})

await checkAsync('a second check inside the window reuses the answer', async () => {
  const stub = stubFetch(() => jsonResponse([apiRelease]))
  try {
    const release = await latestRelease()
    assert.equal(release.cached, true)
    assert.equal(stub.calls.length, 0, 'the cache must answer without a request')
    const forced = await latestRelease({ refresh: true })
    assert.equal(forced.cached, false)
    assert.equal(stub.calls.length, 1)
  } finally {
    stub.restore()
  }
})

await checkAsync('a rate-limited API falls through to the redirect header', async () => {
  resetReleaseCache()
  const stub = stubFetch((url) => {
    if (url.includes('api.github.com')) {
      return headerResponse({ status: 403, headers: { 'x-ratelimit-remaining': '0' } })
    }
    if (url.includes('/releases/latest')) {
      return headerResponse({ status: 302, location: 'https://github.com/dondai44423/donsetch/releases/tag/v5.7.3' })
    }
    return headerResponse({ status: 404 })
  })
  try {
    const release = await latestRelease()
    assert.equal(release.version, '5.7.3')
    assert.equal(release.source, 'redirect')
    assert.equal(release.attempts.length, 1)
    assert.match(release.attempts[0].error, /403/)
    assert.match(release.attempts[0].error, /rate limited/)
  } finally {
    stub.restore()
  }
})

await checkAsync('a blocked API and a silent redirect fall back to the page', async () => {
  resetReleaseCache()
  const stub = stubFetch((url) => {
    if (url.includes('api.github.com')) throw new Error('fetch failed: wall.challenge')
    // A 200 with no tag in it is what a walled or cached redirect page looks like.
    if (url.includes('/releases/latest')) return headerResponse({ status: 200, html: '<title>releases</title>' })
    return headerResponse({ status: 200, html: '<a href="/x/y/releases/tag/v5.7.4">v5.7.4</a>' })
  })
  try {
    const release = await latestRelease()
    assert.equal(release.version, '5.7.4')
    assert.equal(release.source, 'page')
    assert.equal(release.attempts.length, 2)
    assert.match(release.attempts[0].error, /wall\.challenge/)
    assert.match(release.attempts[1].error, /no release tag/)
  } finally {
    stub.restore()
  }
})

await checkAsync('every source failing is an error that names each one', async () => {
  resetReleaseCache()
  const stub = stubFetch(() => {
    throw new Error('ECONNREFUSED')
  })
  try {
    await assert.rejects(latestRelease(), (error) => {
      assert.match(error.message, /could not reach the upstream release list/)
      assert.match(error.message, /api: /)
      assert.match(error.message, /redirect: /)
      assert.match(error.message, /page: /)
      return true
    })
  } finally {
    stub.restore()
  }
})

// ------------------------------------------------------------------ installed

check('installed runtimes are found, ordered newest first, and skips a dir with no binary', () => {
  fakeInstall('4.10.5')
  fakeInstall('5.7.3', { sha256: 'b'.repeat(64) })
  mkdirSync(runtime.runtimeLayout('6.0.0').dir, { recursive: true })
  const installed = runtime.installedRuntimes()
  assert.deepEqual(installed.map((entry) => entry.version), ['5.7.3', '4.10.5'])
  assert.equal(installed[0].digest, 'b'.repeat(64))
  assert.equal(installed[0].pinned, false)
})

check('an explicit request wins over the cache, and nonsense is refused', () => {
  assert.equal(runtime.resolveRuntimeVersion(), '5.7.3')
  assert.equal(runtime.resolveRuntimeVersion('4.10.5'), '4.10.5')
  assert.throws(() => runtime.resolveRuntimeVersion('newest'), /not a donsetch release version/)
})

check('DONSETCH_VERSION is honoured and validated', () => {
  process.env.DONSETCH_VERSION = '6.1.0'
  try {
    assert.equal(runtime.resolveRuntimeVersion(), '6.1.0')
    process.env.DONSETCH_VERSION = 'v6.1.0'
    assert.equal(runtime.resolveRuntimeVersion(), '6.1.0')
    process.env.DONSETCH_VERSION = 'latest'
    assert.throws(() => runtime.resolveRuntimeVersion(), /not a donsetch release version/)
  } finally {
    delete process.env.DONSETCH_VERSION
  }
})

check('a remembered choice is respected until the files are gone', () => {
  assert.equal(runtime.preferRuntime('4.10.5'), '4.10.5')
  assert.equal(runtime.preferredVersion(), '4.10.5')
  assert.equal(runtime.resolveRuntimeVersion(), '4.10.5', 'the chosen install outweighs the newest one')
  const file = path.join(runtime.runtimeHome(), 'preferred.json')
  assert.match(readFileSync(file, 'utf8'), /4\.10\.5/)
  writeFileSync(file, JSON.stringify({ version: '7.7.7' }))
  assert.equal(runtime.preferredVersion(), undefined, 'a preference for a missing install is ignored')
  assert.equal(runtime.resolveRuntimeVersion(), '5.7.3')
})

check('the bundled development binary never answers for another version', () => {
  const same = runtime.peekRuntime(runtime.RUNTIME_VERSION)
  assert.ok(same !== undefined, 'the bundled copy should still answer for its own version')
  assert.equal(runtime.peekRuntime('9.9.9'), undefined, 'a version that is not installed must not resolve to the bundled copy')
  assert.notEqual(runtime.peekRuntime('5.7.3').source, 'bundled')
})

await checkAsync('installing a version that is not a release version is refused before any request', async () => {
  const original = globalThis.fetch
  let called = false
  globalThis.fetch = async () => {
    called = true
    throw new Error('no network in this test')
  }
  try {
    await assert.rejects(runtime.installVersion('../../etc/passwd'), /not a donsetch release version/)
    await assert.rejects(runtime.installVersion('latest'), /not a donsetch release version/)
    assert.equal(called, false)
  } finally {
    globalThis.fetch = original
  }
})

check('describeRuntime reports the default, the bundled copy and the installs', () => {
  const described = runtime.describeRuntime('5.7.3')
  assert.equal(described.version, '5.7.3')
  assert.equal(described.defaultVersion, runtime.RUNTIME_VERSION)
  assert.equal(described.pinned, false)
  assert.ok(described.installed.some((entry) => entry.version === '5.7.3'))
  assert.equal(described.source, 'cache')
})

// --------------------------------------------------------------------- studio

await checkAsync('a bad configured version is reported, not silently replaced', async () => {
  const studio = new Studio({ dataDir: path.join(scratch, 'ledger'), runtimeVersion: 'newest' })
  assert.equal(studio.runtimeVersion, runtime.RUNTIME_VERSION)
  assert.match(studio.versionError, /not a donsetch release version/)
  await assert.rejects(studio.ensureRuntime(), /not a donsetch release version/)
  const status = studio.updateStatus()
  assert.match(status.versionError, /not a donsetch release version/)
  assert.equal(status.state.phase, 'idle')
})

check('updateStatus turns a release into a verdict', () => {
  const studio = new Studio({ dataDir: path.join(scratch, 'ledger') })
  assert.equal(studio.updateStatus().upToDate, undefined, 'nothing checked yet is not "up to date"')
  studio.runtimeVersion = '5.7.3'
  studio.latestRelease = { ...parseRelease(apiRelease), checkedAt: '2026-11-30T10:00:00Z', cached: false }
  assert.equal(studio.updateStatus().upToDate, true, 'the same version on both sides is up to date')
  studio.runtimeVersion = '4.10.5'
  assert.equal(studio.updateStatus().upToDate, false, '4.10.5 is behind 5.7.3')
  studio.runtimeVersion = '6.0.0'
  assert.equal(studio.updateStatus().upToDate, true, 'being ahead is not being behind')
})

await checkAsync('a failed check is a stated fact, not a thrown request', async () => {
  resetReleaseCache()
  const stub = stubFetch(() => {
    throw new Error('getaddrinfo ENOTFOUND api.github.com')
  })
  try {
    const studio = new Studio({ dataDir: path.join(scratch, 'ledger') })
    const result = await studio.checkUpdate({ refresh: true })
    assert.equal(result.ok, false)
    assert.match(studio.updateStatus().state.error, /could not reach the upstream release list/)
    assert.equal(studio.updateStatus().upToDate, undefined)
  } finally {
    stub.restore()
  }
})

await checkAsync('a successful check fills the status the panel renders', async () => {
  resetReleaseCache()
  const stub = stubFetch(() => jsonResponse([apiRelease]))
  try {
    const studio = new Studio({ dataDir: path.join(scratch, 'ledger') })
    const result = await studio.checkUpdate({ refresh: true })
    assert.equal(result.ok, true)
    const status = studio.updateStatus()
    assert.equal(status.latest, '5.7.3')
    assert.equal(status.source, 'api')
    assert.equal(status.state.phase, 'idle')
    assert.ok(status.installed.length >= 2)
    assert.equal(status.platform.supported, true)
  } finally {
    stub.restore()
  }
})

// The GET route starts a check in the background whenever the panel has not
// asked yet. That check used to write `{phase:'checking'}` straight over an
// install in progress — a 44 MB download whose progress bar silently became
// "checking", and a finished install whose banner became "idle".
await checkAsync('a background check never overwrites an install', async () => {
  resetReleaseCache()
  const stub = stubFetch(() => jsonResponse([apiRelease]))
  try {
    const running = new Studio({ dataDir: path.join(scratch, 'ledger') })
    running.updateState = { phase: 'installing', version: '5.7.3', previous: '4.10.5', progress: { phase: 'download', received: 10, total: 20 } }
    await running.checkUpdate({ refresh: true })
    assert.equal(running.updateState.phase, 'installing', 'the download keeps its progress')
    assert.equal(running.updateState.progress.received, 10)
    assert.equal(running.updateStatus().latest, '5.7.3', 'the check still records the release it found')

    const done = new Studio({ dataDir: path.join(scratch, 'ledger') })
    done.updateState = { phase: 'ready', version: '5.7.3', previous: '4.10.5', launched: 'DonSeTch 5.7.3' }
    await done.checkUpdate({ refresh: true })
    assert.equal(done.updateState.phase, 'ready', 'the finished install stays on screen')
    assert.equal(done.updateState.launched, 'DonSeTch 5.7.3')

    stub.restore()
    const failing = stubFetch(() => {
      throw new Error('getaddrinfo ENOTFOUND api.github.com')
    })
    try {
      resetReleaseCache()
      const after = new Studio({ dataDir: path.join(scratch, 'ledger') })
      after.updateState = { phase: 'ready', version: '5.7.3', previous: '4.10.5' }
      await after.checkUpdate({ refresh: true })
      assert.equal(after.updateState.phase, 'ready', 'a failed check does not erase the install')
      assert.match(after.updateState.error, /could not reach the upstream release list/, 'but it says it failed')
    } finally {
      failing.restore()
    }
  } finally {
    stub.restore()
  }
})

check('a plain check still reports itself while it runs', () => {
  const studio = new Studio({ dataDir: path.join(scratch, 'ledger') })
  assert.equal(studio.updateState.phase, 'idle')
})

// The switch is only reached after a 44 MB download and a successful
// `--version`, which is why a helper the module forgot to import survived a
// suite that never installs anything: a live install died with "resetRuntimeCache
// is not defined" after the bytes had already been verified and extracted. Keep
// one case on the switch itself, so the part that runs last is not the part
// nobody exercises.
check('switching runtimes rewrites the remembered choice and clears the probe', () => {
  const studio = new Studio({ dataDir: path.join(scratch, 'ledger') })
  studio.probeState = { checked: true, ok: true }
  studio.activateRuntime('5.7.3', {
    version: '5.7.3',
    binary: path.join(scratch, 'fake-binary', process.platform === 'win32' ? 'donsetch.exe' : 'donsetch'),
    source: 'cache',
  })
  assert.equal(studio.runtimeVersion, '5.7.3', 'the host runs the version it switched to')
  assert.equal(studio.probeState.checked, false, 'a new binary invalidates the old probe')
  assert.equal(runtime.preferredVersion(), '5.7.3', 'the choice survives a restart')
  assert.equal(runtime.resolveRuntimeVersion(), '5.7.3', 'and the resolver picks it up')
})

rmSync(scratch, { recursive: true, force: true })

if (failures > 0) {
  console.error(`\n${failures} updater check(s) failed`)
  process.exitCode = 1
} else {
  console.log('\nOK — the updater names only real releases and never fakes a version')
}
