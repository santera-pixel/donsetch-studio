/**
 * donsetch process runner + run ledger.
 *
 * The studio never re-implements search: it spawns the bundled `donsetch`
 * binary with `--json`, measures the wall clock around the child process,
 * and records what came back — every engine, every result, every stage
 * duration the binary reports in `meta`. That record is the single source
 * for the agent tools and for the browser panel, so both see the same trace.
 *
 * @module donsetch-studio/runner
 */
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { harvestVideos, pngSize, splitImageText } from './media.js'
import { RUNTIME_VERSION, assetName, cachedRuntime, describeRuntime, ensureRuntime as provisionRuntime, installVersion, installedRuntimes, peekRuntime, preferRuntime, preferredVersion, resetRuntimeCache, resolveRuntimeVersion, targetKey } from './runtime.js'
import { compareVersions, latestRelease, parseVersion, releaseAsset, resetReleaseCache } from './upstream.js'

/** Package root (`lib/..`). */
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const IS_WIN = process.platform === 'win32'
const EXE_NAME = IS_WIN ? 'donsetch.exe' : 'donsetch'
const LEDGER_VERSION = 1
const STDERR_LINE_CAP = 40

/** Bundled binary path. */
export function bundledBinaryPath() {
  return path.join(PACKAGE_ROOT, 'bin', EXE_NAME)
}

/** Bundled root certificates handed to the child through SSL_CERT_FILE. */
export function bundledCertPath() {
  const file = path.join(PACKAGE_ROOT, 'certs', 'node-roots.pem')
  return existsSync(file) ? file : undefined
}

/** True when a path points at an existing file. */
export function isFile(candidate) {
  try {
    return existsSync(candidate)
  } catch {
    return false
  }
}

/** New ledger id — time sortable, human readable in logs. */
function newId() {
  const stamp = Date.now().toString(36)
  const noise = Math.random().toString(36).slice(2, 7)
  return `ds_${stamp}_${noise}`
}

/** Host without `www.`; empty string for unparsable urls. */
export function domainOf(url) {
  try {
    const host = new URL(String(url)).hostname.toLowerCase()
    return host.startsWith('www.') ? host.slice(4) : host
  } catch {
    return ''
  }
}

/**
 * A row label for a fetch run: one url is its own label, several name the
 * hosts they came from. "3 urls" is a count, and a count does not help anyone
 * pick a run out of a ledger.
 */
export function fetchLabel(list) {
  if (list.length === 1) return list[0]
  const hosts = []
  for (const entry of list) {
    const host = domainOf(entry)
    if (host !== '' && !hosts.includes(host)) hosts.push(host)
  }
  if (hosts.length === 0) return `${list.length} urls`
  const head = hosts.length === 1 ? hosts[0] : `${hosts[0]} +${hosts.length - 1}`
  return `${list.length} urls · ${head}`
}

// `--mode` was never a mode: it was three byte budgets for the extracted
// markdown (scan 800, read 4000, deep 16000), and an explicit `--max-chars`
// always won. 5.7.3 dropped the alias, so the budget is requested directly
// rather than dropped on the floor.
export const MODE_BUDGET = { scan: 800, read: 4_000, deep: 16_000 }

// 5.7.3 spells escalation `--tier2` with words instead of numbers: "1" meant
// HTTP only (off), "2" meant the browser directly (force).
const TIER_ALIAS = { auto: 'auto', 1: 'off', 2: 'force' }

/** Long flags a `--help` text advertises, one per line at option indentation. */
export function parseHelpFlags(help) {
  const flags = new Set()
  for (const match of String(help ?? '').matchAll(/^\s{2,}--([a-z0-9][a-z0-9-]*)/gmu)) flags.add(match[1])
  return flags
}

const CLI_FLAGS = new Map()

/**
 * The flags this binary accepts for a subcommand, or null when the probe told
 * us nothing. The updater can install a release this package has never seen,
 * and the CLI has already renamed flags once: asking one `--help` per binary is
 * cheaper than being wrong about which flags exist.
 */
export async function cliFlags(binary, command = 'fetch') {
  const key = `${binary}::${command}`
  if (CLI_FLAGS.has(key)) return CLI_FLAGS.get(key)
  let flags = null
  try {
    const probe = await execute(binary, [command, '--help'], { timeoutMs: 20_000 })
    const text = `${probe.stdout ?? ''}\n${probe.stderr ?? ''}`
    const found = parseHelpFlags(text)
    if (found.size > 0) flags = found
  } catch {
    flags = null
  }
  CLI_FLAGS.set(key, flags)
  return flags
}

/**
 * Build the `fetch` argv for the CLI this runtime actually has.
 * `flags` is the set from cliFlags(); null means the probe failed, and the
 * pinned-era flags are assumed. Every substitution is returned in `notes` so
 * the trace says what the run really asked for.
 */
export function fetchArgsFor(list, options = {}, flags = null) {
  const known = flags instanceof Set
  const has = (flag) => (known ? flags.has(flag) : true)
  const args = ['fetch', ...list, '--json']
  const notes = []

  let budget = options.maxChars
  if (options.mode !== undefined) {
    if (has('mode')) args.push('--mode', options.mode)
    else if (budget === undefined) {
      budget = MODE_BUDGET[options.mode]
      notes.push(`this runtime has no --mode; ${options.mode} is the same byte budget, requested as --max-chars ${budget}`)
    } else {
      notes.push(`this runtime has no --mode; it reads by --max-chars, and you asked for ${budget}`)
    }
  }
  if (budget !== undefined) args.push('--max-chars', String(budget))

  if (options.tier !== undefined) {
    if (has('tier')) args.push('--tier', String(options.tier))
    else if (has('tier2') && TIER_ALIAS[options.tier] !== undefined) {
      args.push('--tier2', TIER_ALIAS[options.tier])
      notes.push(`this runtime spells escalation --tier2; tier ${options.tier} is ${TIER_ALIAS[options.tier]}`)
    } else {
      notes.push(`this runtime has no escalation flag; tier ${options.tier} was not passed`)
    }
  }

  if (options.toc === true) {
    if (has('toc')) args.push('--toc')
    else notes.push('this runtime has no --toc; the outline was not requested')
  }
  if (options.links === true) {
    if (has('links')) args.push('--links')
    else notes.push('this runtime has no --links; link addresses were not requested')
  }
  // Media is opt-in and never assumed: OCR costs an extra fetch per image, and
  // a transcript can be tens of thousands of characters on its own.
  if (options.imageText === true) {
    if (has('image-text')) args.push('--image-text')
    else notes.push('this runtime has no --image-text; the words inside the page images were not read')
  }
  if (options.transcript !== undefined && options.transcript !== false) {
    if (has('transcript')) {
      const lang = typeof options.transcript === 'string' ? options.transcript.trim() : ''
      args.push(lang.length > 0 ? `--transcript=${lang}` : '--transcript')
    } else {
      notes.push('this runtime has no --transcript; the video transcript was not requested')
    }
  }
  return { args, notes }
}


/** Filter child stderr down to lines a person wants to see. */
function captureStderr(text) {
  const lines = []
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim()
    if (line.length === 0) continue
    // The vault lock notice is an environment quirk with no bearing on a run.
    if (line.includes('[ghost]') && line.includes('cookie vault')) continue
    if (line.startsWith('#')) continue
    lines.push(line.slice(0, 400))
    if (lines.length >= STDERR_LINE_CAP) break
  }
  return lines
}

/** Parse the `--json` payload: one object, an array, or newline-delimited objects. */
export function parseEnvelope(stdout) {
  const text = String(stdout ?? '').replace(/^\uFEFF/, '').trim()
  if (text.length === 0) return { envelopes: [], format: 'empty' }
  try {
    const value = JSON.parse(text)
    return { envelopes: Array.isArray(value) ? value : [value], format: Array.isArray(value) ? 'array' : 'object' }
  } catch {
    const envelopes = []
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) continue
      try {
        envelopes.push(JSON.parse(trimmed))
      } catch {
        // Not an envelope line — the trailing human summary lives here.
      }
    }
    return { envelopes, format: envelopes.length > 0 ? 'ndjson' : 'unparsed' }
  }
}

/** Word count for extracted markdown. */
export function wordCount(text) {
  const words = String(text ?? '').trim().split(/\s+/).filter(Boolean)
  return words.length
}

const STDOUT_CAP = 12_000_000
const STDERR_CAP = 400_000

/**
 * Read at most `cap` bytes from a file.
 * @returns {string} the decoded prefix, or '' when the file is unreadable.
 */
function readCapped(file, cap) {
  let fd
  try {
    const size = statSync(file).size
    if (size === 0) return ''
    const length = Math.min(size, cap)
    const buffer = Buffer.allocUnsafe(length)
    fd = openSync(file, 'r')
    const read = readSync(fd, buffer, 0, length, 0)
    return buffer.subarray(0, read).toString('utf8')
  } catch {
    return ''
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Already closed.
      }
    }
  }
}

/**
 * Spawn one donsetch invocation and collect everything a trace needs.
 *
 * Child output is redirected to regular files rather than pipes: a confined
 * host may refuse to open the named pipes behind `stdio: 'pipe'`, and a file
 * cannot deadlock when the child fills the pipe buffer.
 *
 * @param {string} binary absolute path to the executable.
 * @param {string[]} args argv after the subcommand.
 * @param {{env?: Record<string,string>, timeoutMs?: number, cwd?: string}} options
 */
export function execute(binary, args, options = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now()
    const startedHr = process.hrtime.bigint()
    const timeoutMs = options.timeoutMs ?? 120_000
    let timedOut = false
    let settled = false
    let spawnError
    let workDir
    let timer

    const settle = (exitCode, error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const durationMs = Number(process.hrtime.bigint() - startedHr) / 1e6
      const stdout = workDir === undefined ? '' : readCapped(path.join(workDir, 'stdout'), STDOUT_CAP)
      const stderr = workDir === undefined ? '' : readCapped(path.join(workDir, 'stderr'), STDERR_CAP)
      if (workDir !== undefined) {
        try {
          rmSync(workDir, { recursive: true, force: true })
        } catch {
          // The temp dir is a scratch area; a failed cleanup is harmless.
        }
      }
      resolve({
        startedAt,
        durationMs: Math.round(durationMs),
        exitCode,
        stdout,
        stderr,
        timedOut,
        error: error !== undefined ? String(error?.message ?? error) : undefined,
      })
    }

    let child
    try {
      workDir = mkdtempSync(path.join(os.tmpdir(), 'donsetch-studio-'))
      const outFd = openSync(path.join(workDir, 'stdout'), 'w')
      const errFd = openSync(path.join(workDir, 'stderr'), 'w')
      child = spawn(binary, args, {
        cwd: options.cwd ?? PACKAGE_ROOT,
        env: options.env ?? process.env,
        windowsHide: true,
        stdio: ['ignore', outFd, errFd],
      })
      // The child owns duplicates; the parent must not keep the files open or
      // the handles stay busy on Windows.
      closeSync(outFd)
      closeSync(errFd)
    } catch (error) {
      settle(null, error)
      return
    }

    timer = setTimeout(() => {
      timedOut = true
      try {
        child.kill('SIGKILL')
      } catch {
        // Already gone.
      }
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()

    child.on('error', (error) => {
      spawnError = error
      settle(null, error)
    })
    child.on('close', (code) => settle(code, spawnError))
  })
}

/** Normalize one search envelope into the trace shape. */
export function normalizeSearch(envelope, base) {
  const meta = (envelope && typeof envelope === 'object' ? envelope.meta : undefined) ?? {}
  const engines = Array.isArray(meta.engines) ? meta.engines : []
  const results = Array.isArray(meta.results) ? meta.results : []
  const stages = []
  if (meta.stage_ms && typeof meta.stage_ms === 'object') {
    for (const [name, ms] of Object.entries(meta.stage_ms)) {
      const value = Number(ms)
      if (Number.isFinite(value) && value > 0) stages.push({ name, ms: Math.round(value) })
    }
    stages.sort((a, b) => b.ms - a.ms)
  }
  return {
    ...base,
    intent: typeof meta.intent === 'string' ? meta.intent : undefined,
    requested: Number(meta.requested_results) || 0,
    returned: Number(meta.returned_results) || results.length,
    cached: meta.cached === true,
    degraded: meta.degraded === true,
    weak: meta.weak === true,
    instant: meta.instant === true,
    internalMs: Number(meta.elapsed_ms) || 0,
    failedEngines: Number(meta.failed_engines) || 0,
    stages,
    engines: engines.map((entry) => ({
      engine: String(entry.engine ?? '?'),
      status: String(entry.status ?? 'unknown'),
      hits: Number(entry.hits) || 0,
      ms: Number(entry.ms) || 0,
      egress: entry.egress === undefined ? undefined : String(entry.egress),
    })),
    results: results.map((entry, index) => ({
      rank: index + 1,
      title: String(entry.title ?? '').slice(0, 500),
      url: String(entry.url ?? ''),
      domain: domainOf(entry.url),
      snippet: String(entry.snippet ?? ''),
      score: Number(entry.score) || 0,
      consensus: Number(entry.consensus) || 1,
      engines: Array.isArray(entry.engines) ? entry.engines.map(String) : [],
    })),
    content: typeof envelope?.content === 'string' ? envelope.content : '',
    ok: Boolean(envelope?.ok ?? meta.ok),
  }
}

/** Normalize one fetch envelope into the trace shape. */
export function normalizeFetch(envelope) {
  const meta = (envelope && typeof envelope === 'object' ? envelope.meta : undefined) ?? {}
  const raw = typeof envelope?.content === 'string' ? envelope.content : ''
  // The OCR section is evidence about the page's pictures, not prose: it is
  // lifted out so the panel can show it as its own block and the model gets it
  // labelled, instead of it trailing the article as if it were a paragraph.
  const { content, imageText } = splitImageText(raw)
  const escalation = Array.isArray(meta.escalation)
    ? meta.escalation.map((step) => ({
      tier: String(step.tier ?? ''),
      action: String(step.action ?? ''),
      ms: Number(step.ms) || 0,
      outcome: String(step.outcome ?? ''),
    }))
    : []
  const counts = meta.image_text
  const transcript = meta.transcript
  return {
    url: String(meta.url ?? envelope?.url ?? ''),
    ok: Boolean(envelope?.ok ?? meta.ok),
    status: meta.status === undefined ? undefined : Number(meta.status),
    code: typeof meta.code === 'string' ? meta.code : undefined,
    errorKind: typeof meta.errorKind === 'string' ? meta.errorKind : undefined,
    readStatus: typeof meta.read_status === 'string' ? meta.read_status : undefined,
    contentKind: typeof meta.content_kind === 'string' ? meta.content_kind : undefined,
    lang: typeof meta.lang === 'string' ? meta.lang : undefined,
    script: typeof meta.script === 'string' ? meta.script : undefined,
    changed: typeof meta.changed === 'string' ? meta.changed : undefined,
    complete: meta.content_complete === true,
    nextAction: typeof meta.next_action === 'string' ? meta.next_action : undefined,
    fetchError: typeof meta.fetch_error === 'string' ? meta.fetch_error : undefined,
    recentNetworkFailures: Number(meta.recent_network_failures) || 0,
    // How many images the runtime looked at, and how many it could read. Zero
    // images is a fact about the page, not a failure, so it is recorded rather
    // than hidden: "0 words extracted" and "the page was one screenshot" are
    // different answers and the panel has to be able to tell them apart.
    images: counts === undefined
      ? undefined
      : { found: Number(counts.images) || 0, ocred: Number(counts.ocred) || 0 },
    imageText,
    transcript: transcript === undefined || typeof transcript !== 'object'
      ? undefined
      : {
        status: String(transcript.status ?? ''),
        lang: typeof transcript.lang === 'string' ? transcript.lang : undefined,
        auto: transcript.auto_generated === true,
        cues: Number(transcript.cues) || 0,
        tracks: Array.isArray(transcript.tracks_available) ? transcript.tracks_available.map(String) : [],
      },
    escalation,
    content,
    chars: content.length,
    words: wordCount(content),
  }
}

/** Clamp an integer coming from the model or the browser. */
function clampInteger(value, min, max, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(Math.round(parsed), min), max)
}

/**
 * Character budget for stored page text.
 *
 * Zero is a real setting — keep the metrics, drop the markdown — so it has to
 * bypass the clamp's 1,000-character floor.
 */
function contentCapOf(value) {
  if (value === null || value === undefined || value === '') return 20_000
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) return 20_000
  return Math.round(parsed) === 0 ? 0 : clampInteger(parsed, 1_000, 200_000, 20_000)
}

/**
 * Run ledger + donsetch invocations. One instance per host plugin.
 */
export class Studio {
  constructor(options = {}) {
    this.binary = options.binary
    this.certFile = options.certFile
    /**
     * The release this host runs. Resolved, not assumed: an explicit config
     * value, then DONSETCH_VERSION, then whatever is installed here, then the
     * release this package was built against.
     */
    this.runtimeVersion
    this.versionError
    try {
      this.runtimeVersion = resolveRuntimeVersion(options.runtimeVersion)
    } catch (error) {
      this.runtimeVersion = RUNTIME_VERSION
      this.versionError = error instanceof Error ? error.message : String(error)
    }
    /** Latest upstream release, filled by {@link checkUpdate}. */
    this.latestRelease
    /** What the updater is doing right now; the panel renders it verbatim. */
    this.updateState = { phase: 'idle' }
    this.updateCheck
    /** Resolved runtime ({binary, cert, source}); undefined until first use. */
    this.runtime
    this.runtimePromise
    /** Live provisioning state shown while a first-run download is in flight. */
    this.setupState = { phase: 'idle' }
    this.dataDir = options.dataDir
    this.maxRuns = clampInteger(options.maxRuns, 20, 1000, 200)
    this.searchTimeoutMs = clampInteger(options.searchTimeoutMs, 5_000, 300_000, 120_000)
    this.fetchTimeoutMs = clampInteger(options.fetchTimeoutMs, 5_000, 300_000, 90_000)
    // A screenshot is a browser launch, not a page read: it gets its own budget
    // so a slow render cannot eat the fetch timeout of the pages beside it.
    this.shotTimeoutMs = clampInteger(options.shotTimeoutMs, 5_000, 300_000, 60_000)
    this.contentCap = contentCapOf(options.contentCap)
    this.runs = []
    this.listeners = new Set()
    this.revision = 0
    this.active = 0
    this.probeState = { checked: false, ok: false, version: undefined, error: undefined, path: this.binary }
    this.saveTimer
    this.loaded = false
  }

  /** Resolve the executable for display: provisioned runtime first, then PATH. */
  resolveBinary() {
    if (this.runtime !== undefined) return this.runtime.binary
    if (typeof this.binary === 'string' && this.binary.length > 0) return this.binary
    const ready = peekRuntime(this.runtimeVersion)
    if (ready !== undefined) return ready.binary
    return EXE_NAME
  }

  /**
   * Resolve (and, on first use, download) the donsetch runtime.
   *
   * Memoised per host process: concurrent tool calls share one download, and a
   * failed download is not cached, so the next call retries.
   */
  async ensureRuntime() {
    if (this.versionError !== undefined) throw new Error(this.versionError)
    if (this.runtime !== undefined) return this.runtime
    if (this.runtimePromise === undefined) {
      this.runtimePromise = provisionRuntime({
        version: this.runtimeVersion,
        binary: this.binary,
        onProgress: (event) => {
          this.setupState = event
          this.emit()
        },
      }).then(
        (runtime) => {
          this.runtime = runtime
          this.runtimePromise = undefined
          this.setupState = { phase: 'ready', source: runtime.source }
          this.emit()
          return runtime
        },
        (error) => {
          this.runtimePromise = undefined
          this.setupState = { phase: 'failed', error: error instanceof Error ? error.message : String(error) }
          this.emit()
          throw error
        },
      )
    }
    return this.runtimePromise
  }

  /** Child environment: provisioned roots only when the user has not chosen their own. */
  childEnv(runtime = this.runtime) {
    const env = { ...process.env, NO_COLOR: '1', CLICOLOR: '0' }
    const cert = runtime?.cert ?? bundledCertPath()
    if (cert !== undefined && !env.SSL_CERT_FILE) env.SSL_CERT_FILE = cert
    return env
  }

  /** Load the persisted ledger (best effort — a corrupt file starts a fresh one). */
  load() {
    if (this.loaded) return
    this.loaded = true
    try {
      const file = path.join(this.dataDir, 'runs.json')
      if (!existsSync(file)) return
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed?.version !== LEDGER_VERSION || !Array.isArray(parsed.runs)) return
      this.runs = parsed.runs.filter((run) => run && typeof run.id === 'string')
      // A run that was in flight when the host stopped can never finish.
      for (const run of this.runs) {
        if (run.status === 'running') {
          run.status = 'failed'
          run.ok = false
          run.error = run.error ?? 'interrupted: the host stopped while this run was in flight'
          run.endedAt = run.endedAt ?? run.startedAt
        }
      }
      this.revision += 1
    } catch {
      // Ignore: a broken ledger must not take the plugin down.
    }
  }

  /** Trim + persist the ledger. */
  trim() {
    if (this.runs.length > this.maxRuns) this.runs = this.runs.slice(0, this.maxRuns)
  }

  /** Debounced atomic write of the ledger. */
  scheduleSave() {
    if (this.saveTimer !== undefined) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.save()
    }, 600)
    if (typeof this.saveTimer.unref === 'function') this.saveTimer.unref()
  }

  /** Write the ledger now. */
  save() {
    try {
      mkdirSync(this.dataDir, { recursive: true })
      const file = path.join(this.dataDir, 'runs.json')
      const temp = `${file}.tmp`
      writeFileSync(temp, JSON.stringify({ version: LEDGER_VERSION, savedAt: new Date().toISOString(), runs: this.runs }), 'utf8')
      renameSync(temp, file)
    } catch {
      // Persistence is a convenience; the in-memory ledger keeps working.
    }
  }

  /** Subscribe to ledger changes. */
  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Notify subscribers (never throws into the runtime). */
  emit() {
    this.revision += 1
    for (const listener of [...this.listeners]) {
      try {
        listener(this.revision)
      } catch {
        // A broken subscriber must not affect a run.
      }
    }
  }

  /** Insert or replace a run and notify subscribers. */
  upsert(run) {
    const index = this.runs.findIndex((entry) => entry.id === run.id)
    if (index === -1) this.runs.unshift(run)
    else this.runs[index] = run
    this.trim()
    this.scheduleSave()
    this.emit()
    return run
  }

  /** Every recorded run, newest first. */
  list() {
    return this.runs
  }

  /** One run by id. */
  get(id) {
    return this.runs.find((run) => run.id === id)
  }

  /** Drop the history (files stay on disk until the next save). */
  clear() {
    this.runs = []
    this.save()
    this.emit()
  }

  /** Engine health derived from the ledger. */
  stats() {
    const engines = new Map()
    let searches = 0
    let fetches = 0
    let searchMs = 0
    let searchOk = 0
    let fetchOk = 0
    let resultsTaken = 0
    for (const run of this.runs) {
      if (run.kind === 'search') {
        searches += 1
        if (run.ok) {
          searchOk += 1
          searchMs += run.durationMs
        }
        resultsTaken += run.results?.length ?? 0
        for (const engine of run.engines ?? []) {
          const current = engines.get(engine.engine) ?? { engine: engine.engine, runs: 0, ok: 0, empty: 0, blocked: 0, failed: 0, hits: 0, ms: 0, msSamples: 0 }
          current.runs += 1
          const status = String(engine.status ?? '')
          if (status === 'ok') {
            current.ok += 1
            if (engine.hits === 0) current.empty += 1
            current.hits += engine.hits ?? 0
            if (engine.ms > 0) {
              current.ms += engine.ms
              current.msSamples += 1
            }
          } else if (status.startsWith('blocked')) {
            current.blocked += 1
          } else {
            current.failed += 1
          }
          engines.set(engine.engine, current)
        }
      } else if (run.kind === 'fetch') {
        fetches += 1
        if (run.ok) fetchOk += 1
      }
    }
    return {
      revisions: this.revision,
      runs: this.runs.length,
      searches,
      fetches,
      searchOk,
      fetchOk,
      avgSearchMs: searchOk > 0 ? Math.round(searchMs / searchOk) : 0,
      resultsTaken,
      engines: [...engines.values()]
        .map((entry) => ({
          engine: entry.engine,
          runs: entry.runs,
          ok: entry.ok,
          empty: entry.empty,
          blocked: entry.blocked,
          failed: entry.failed,
          hits: entry.hits,
          avgMs: entry.msSamples > 0 ? Math.round(entry.ms / entry.msSamples) : 0,
        }))
        .sort((a, b) => b.ok - a.ok || a.avgMs - b.avgMs),
    }
  }

  /**
   * Compact a run for list payloads: extracted text clipped, heavy fields dropped.
   * Page text travels with the run, so it needs the same budget as the search
   * markdown — otherwise one crawl-sized fetch would dominate the state payload.
   */
  digest(run, contentChars = 4000, pageChars = 8_000) {
    const { content, ...rest } = run
    const clipped = typeof content === 'string' ? content.slice(0, contentChars) : ''
    const pages = Array.isArray(run.pages)
      ? run.pages.map((page) => {
        const text = typeof page.content === 'string' ? page.content : ''
        return {
          ...page,
          content: text.slice(0, pageChars),
          contentClipped: text.length > pageChars,
        }
      })
      : run.pages
    return {
      ...rest,
      pages,
      content: clipped,
      contentChars: typeof content === 'string' ? content.length : 0,
      contentClipped: typeof content === 'string' ? content.length > contentChars : false,
    }
  }

  /** Snapshot for the browser panel. */
  snapshot(limit = 60) {
    return {
      revision: this.revision,
      stats: this.stats(),
      probe: this.probeState,
      setup: this.setupState,
      runtime: describeRuntime(this.runtimeVersion),
      update: this.updateStatus(),
      runs: this.runs.slice(0, limit).map((run) => this.digest(run)),
      total: this.runs.length,
    }
  }

  /** Probe the binary once; cached until {@link resetProbe}. */
  async probe(force = false) {
    if (this.probeState.checked && !force) return this.probeState
    let runtime
    try {
      runtime = await this.ensureRuntime()
    } catch (error) {
      this.probeState = {
        checked: true,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        path: undefined,
        runtime: describeRuntime(this.runtimeVersion),
        checkedAt: new Date().toISOString(),
      }
      this.emit()
      return this.probeState
    }
    const binary = runtime.binary
    const result = await execute(binary, ['--version'], { env: this.childEnv(), timeoutMs: 15_000 })
    const text = `${result.stdout}\n${result.stderr}`.trim()
    const versionLine = text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0)
    this.probeState = {
      checked: true,
      ok: !result.timedOut && result.exitCode === 0,
      version: versionLine === undefined ? undefined : versionLine.slice(0, 160),
      error: result.error ?? (result.timedOut ? 'probe timed out' : result.exitCode === 0 ? undefined : text.slice(0, 400)),
      path: binary,
      bundled: runtime.source === 'bundled',
      source: runtime.source,
      runtimeVersion: runtime.version,
      certFile: runtime.cert,
      checkedAt: new Date().toISOString(),
    }
    this.emit()
    return this.probeState
  }

  /** Reset the probe cache (after a binary change). */
  resetProbe() {
    this.probeState = { checked: false, ok: false, path: this.resolveBinary() }
  }

  // ------------------------------------------------------------- updates

  /**
   * Everything the panel needs to answer "am I current?".
   *
   * `upToDate` is undefined rather than false when nothing was checked yet: a
   * panel that claims "update available" because it has not looked is worse
   * than one that says it has not looked.
   */
  updateStatus() {
    const current = this.runtimeVersion
    const release = this.latestRelease
    const asset = assetName()
    const published = release === undefined ? undefined : releaseAsset(release, asset)
    return {
      current,
      latest: release?.version,
      upToDate: release === undefined ? undefined : compareVersions(release.version, current) <= 0,
      checkedAt: release?.checkedAt,
      source: release?.source,
      cached: release?.cached === true,
      release: release === undefined ? undefined : {
        version: release.version,
        name: release.name,
        url: release.url,
        notes: release.notes,
        publishedAt: release.publishedAt,
        prerelease: release.prerelease === true,
        asset: asset === undefined
          ? undefined
          : published === undefined
            ? { name: asset, published: false }
            : { name: published.name, size: published.size, published: true },
      },
      platform: { target: targetKey(), asset, supported: asset !== undefined },
      installed: installedRuntimes().map((runtime) => ({
        version: runtime.version,
        bytes: runtime.bytes,
        pinned: runtime.pinned,
        installedAt: runtime.installedAt,
      })),
      preferred: preferredVersion() ?? null,
      defaultVersion: RUNTIME_VERSION,
      versionError: this.versionError ?? null,
      state: this.updateState,
    }
  }

  /**
   * Ask upstream what the newest release is.
   *
   * Deliberately never throws: an unreachable host is a fact to display, not a
   * failed request, and the panel has to stay usable without it.
   */
  async checkUpdate(options = {}) {
    if (this.updateCheck !== undefined) return this.updateCheck
    // A check is bookkeeping; an install is the user's action. The GET route
    // starts a check in the background whenever nothing was asked yet, so a
    // panel that is downloading 44 MB must not have its progress replaced by
    // "checking" — nor lose the banner that says what it just switched to.
    const settled = () => this.updateState.phase === 'installing' || this.updateState.phase === 'ready'
    const record = (next) => {
      if (settled()) {
        // Keep the install state, but a check that failed is still worth saying.
        if (next.error !== undefined) this.updateState = { ...this.updateState, error: next.error }
        return
      }
      this.updateState = next
    }
    if (!settled()) {
      this.updateState = { phase: 'checking' }
      this.emit()
    }
    this.updateCheck = (async () => {
      try {
        const release = await latestRelease({ refresh: options.refresh === true, timeoutMs: options.timeoutMs })
        this.latestRelease = release
        record({ phase: 'idle' })
        return { ok: true, release }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        record({ phase: 'idle', error: message })
        return { ok: false, error: message }
      } finally {
        this.updateCheck = undefined
        this.emit()
      }
    })()
    return this.updateCheck
  }

  /** Switch which install this host runs, from now on and after a restart. */
  activateRuntime(version, runtime) {
    resetRuntimeCache()
    preferRuntime(version)
    this.runtimeVersion = version
    this.runtime = runtime
    this.runtimePromise = undefined
    this.versionError = undefined
    this.resetProbe()
    this.emit()
  }

  /**
   * Download, verify and switch to one release.
   *
   * The candidate has to start before it is adopted: installing bytes that the
   * digest covers but that cannot run would take a working panel down with a
   * runtime it can no longer talk to.
   */
  async installUpdate(version) {
    const target = parseVersion(version)
    const previous = this.runtimeVersion
    // A refusal has to be visible too: the panel is the only place that reports
    // this, and a click that silently does nothing reads as a broken button.
    const refuse = (message, label) => {
      this.updateState = { phase: 'failed', version: label, previous, error: message }
      this.emit()
      throw new Error(message)
    }
    if (target === undefined) {
      refuse(`"${String(version).slice(0, 40)}" is not a donsetch release version`, String(version).slice(0, 40))
    }
    if (this.active > 0) {
      refuse('a donsetch run is in flight; wait for it to finish before switching the runtime', target)
    }
    const report = (progress) => {
      this.updateState = { phase: 'installing', version: target, previous, progress }
      this.emit()
    }
    report({ phase: 'start' })
    try {
      // An install that is already on disk is switched to, not downloaded again:
      // going back to a version that works is a normal move, not a fresh install.
      const local = cachedRuntime(target)
      const runtime = local ?? (await installVersion(target, { onProgress: report }))
      if (local !== undefined) report({ phase: 'cached' })
      report({ phase: 'verify' })
      const smoke = await execute(runtime.binary, ['--version'], { env: this.childEnv(runtime), timeoutMs: 20_000 })
      const line = `${smoke.stdout}\n${smoke.stderr}`.split(/\r?\n/).map((entry) => entry.trim()).find((entry) => entry.length > 0)
      if (smoke.timedOut || smoke.exitCode !== 0) {
        throw new Error(`donsetch ${target} downloaded and verified, but did not start: ${smoke.error ?? line ?? `exit ${smoke.exitCode}`}`)
      }
      this.activateRuntime(target, runtime)
      await this.probe(true)
      this.updateState = { phase: 'ready', version: target, previous, launched: line?.slice(0, 160) }
      this.emit()
      return this.updateStatus()
    } catch (error) {
      this.updateState = { phase: 'failed', version: target, previous, error: error instanceof Error ? error.message : String(error) }
      this.emit()
      throw error
    }
  }

  /** Forget the cached upstream answer (the panel's forced refresh). */
  resetUpdateCache() {
    resetReleaseCache()
    this.latestRelease = undefined
    this.updateState = { phase: 'idle' }
  }

  /** Shared run scaffolding. */
  begin(kind, input, meta) {
    const run = {
      id: newId(),
      kind,
      status: 'running',
      ok: false,
      source: meta.source ?? 'ui',
      tool: meta.tool,
      label: input.label,
      input: input.payload,
      startedAt: new Date().toISOString(),
      startedMs: Date.now(),
      // Which binary produced the trace. Once a host can switch runtimes, the
      // ledger is the only place that explains why the same query started
      // reporting different engines and different timings.
      runtimeVersion: this.runtimeVersion,
      endedAt: null,
      durationMs: 0,
      exitCode: null,
      timedOut: false,
      error: null,
      engines: [],
      results: [],
      pages: [],
      stages: [],
      stderr: [],
      content: '',
      contentChars: 0,
    }
    this.upsert(run)
    return run
  }

  /** Finish a run: attach the process result, derive notes, notify. */
  finish(run, execution, notes = []) {
    run.endedAt = new Date().toISOString()
    run.durationMs = execution.durationMs
    run.exitCode = execution.exitCode
    run.timedOut = execution.timedOut
    run.stderr = captureStderr(execution.stderr)
    run.notes = notes
    if (run.content.length > 0 && run.content.length > this.contentCap) {
      run.contentClipped = true
      run.content = run.content.slice(0, this.contentCap)
    }
    run.contentChars = run.content.length
    run.status = run.ok ? 'ok' : 'failed'
    if (run.error === null) delete run.error
    return this.upsert(run)
  }

  /**
   * Run a web search and record the trace.
   * @param {{query: string, maxResults?: number, intent?: string, source?: string, tool?: string}} params
   */
  async runSearch(params) {
    const query = String(params.query ?? '').trim()
    if (query.length === 0) throw new Error('query is required')
    const maxResults = clampInteger(params.maxResults, 1, 12, 8)
    const intent = params.intent === undefined || params.intent === '' ? undefined : String(params.intent)
    const args = ['search', query, '--json', '--max-results', String(maxResults)]
    if (intent !== undefined) args.push('--intent', intent)

    const run = this.begin('search', {
      label: query,
      payload: { query, maxResults, intent },
    }, { source: params.source, tool: params.tool })

    this.active += 1
    try {
      const setupStarted = Date.now()
      const runtime = await this.ensureRuntime()
      run.runtimeVersion = runtime.version
      const setupMs = Date.now() - setupStarted
      if (setupMs > 250) {
        run.setup = { ms: setupMs, source: runtime.source, version: runtime.version, bytes: runtime.bytes }
      }
      const execution = await execute(runtime.binary, args, {
        env: this.childEnv(),
        timeoutMs: this.searchTimeoutMs,
      })
      const parsed = parseEnvelope(execution.stdout)
      const envelope = parsed.envelopes[0]
      const notes = []
      if (run.setup?.source === 'download') {
        notes.push(`one-time runtime setup: downloaded donsetch ${run.setup.version} (${Math.round((run.setup.bytes ?? 0) / 1_048_576)} MB) in ${(run.setup.ms / 1000).toFixed(1)} s and verified its SHA-256`)
      }
      if (execution.timedOut) {
        run.ok = false
        run.error = `search timed out after ${this.searchTimeoutMs} ms`
      } else if (envelope === undefined) {
        run.ok = false
        const raw = execution.stdout.trim()
        run.error = raw.length > 0 ? `could not parse the search payload: ${raw.slice(0, 400)}` : `search failed with exit code ${execution.exitCode}`
        run.content = raw.slice(0, 4000)
      } else {
        Object.assign(run, normalizeSearch(envelope, {}))
        run.exitCode = execution.exitCode
        run.overheadMs = Math.max(0, execution.durationMs - (run.internalMs || 0))
        const answered = run.engines.filter((engine) => engine.status === 'ok').length
        const blocked = run.engines.filter((engine) => engine.status.startsWith('blocked')).length
        if (run.cached) notes.push('served from the donsetch result cache — no network call')
        if (run.degraded) notes.push(`degraded: ${run.returned} of ${run.requested} requested results, ${run.failedEngines} engine failure(s)`)
        notes.push(`${answered} engine(s) answered, ${blocked} blocked, ${run.engines.length} consulted`)
        if (run.failedEngines > 0) {
          const names = run.engines.filter((engine) => engine.status.startsWith('blocked')).map((engine) => `${engine.engine} (${engine.status})`)
          if (names.length > 0) run.notesBlocked = names
        }
        if (run.results.length === 0 && run.ok) notes.push('no results survived filtering')
        run.ok = Boolean(run.ok)
        if (!run.ok) run.error = run.error ?? 'search reported failure'
      }
      return this.finish(run, execution, notes)
    } catch (error) {
      run.ok = false
      run.error = error instanceof Error ? error.message : String(error)
      return this.finish(run, { durationMs: Date.now() - run.startedMs, exitCode: null, timedOut: false, stderr: '' }, ['the runner threw before the child produced a payload'])
    } finally {
      this.active -= 1
    }
  }

  /**
   * Fetch one or more urls and record the extraction trace.
   * @param {{urls: string[]|string, mode?: string, maxChars?: number, toc?: boolean, links?: boolean, source?: string, tool?: string}} params
   */
  /**
   * Capture one page as a PNG and keep it beside the ledger.
   *
   * The runtime writes the file itself (`screenshot --out`), so the bytes never
   * pass through this process. What is recorded is the path, the size and the
   * pixel dimensions: enough for the panel to draw a thumbnail and for the
   * model to be handed a path it can open, without a 40 KB blob in runs.json.
   *
   * @param {string} binary
   * @param {string} url
   * @param {{fullPage?: boolean, waitMs?: number}} options
   * @returns {Promise<{ok: boolean, path?: string, bytes?: number, width?: number, height?: number, ms: number, error?: string}>}
   */
  async captureShot(binary, url, options = {}) {
    const startedAt = Date.now()
    const dir = path.join(this.dataDir, 'shots')
    const name = `shot-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.png`
    const target = path.join(dir, name)
    try {
      mkdirSync(dir, { recursive: true })
    } catch (error) {
      return { ok: false, ms: Date.now() - startedAt, error: `could not create ${dir}: ${error instanceof Error ? error.message : String(error)}` }
    }
    const args = ['screenshot', url, '--out', target, '--json']
    if (options.fullPage === true) args.push('--full-page')
    if (options.waitMs !== undefined) args.push('--wait-ms', String(clampInteger(options.waitMs, 0, 5_000, 600)))
    const execution = await execute(binary, args, { env: this.childEnv(), timeoutMs: this.shotTimeoutMs })
    const ms = Date.now() - startedAt
    if (execution.timedOut) return { ok: false, ms, error: `screenshot timed out after ${this.shotTimeoutMs} ms` }
    if (!existsSync(target)) {
      const parsed = parseEnvelope(execution.stdout)
      const meta = parsed.envelopes[0]?.meta ?? {}
      const reason = meta.error ?? meta.verdict ?? `exit code ${execution.exitCode}`
      return { ok: false, ms, error: `no image was written (${String(reason).slice(0, 200)})` }
    }
    let bytes = 0
    let size
    try {
      bytes = statSync(target).size
      size = pngSize(readFileSync(target))
    } catch {
      // A file that vanished between the check and the read is reported by the
      // caller as a failed capture rather than as a zero-byte image.
    }
    if (bytes === 0) return { ok: false, ms, error: 'the runtime wrote an empty file' }
    return { ok: true, path: target, name, bytes, width: size?.width, height: size?.height, ms }
  }

  /**
   * Re-read just the OCR section of a page whose text was cut off.
   *
   * The runtime appends `## image text (OCR)` at the *end* of the content, so a
   * page longer than the char budget loses exactly the part that cost an extra
   * fetch per image. `--section` reads one heading's worth of the page, which
   * is the whole section and nothing else, so the recovery is cheap.
   *
   * @param {string} binary
   * @param {string} url
   * @param {Set<string> | null} flags the probed flag set, or null when unknown
   * @returns {Promise<{entries: Array<{url: string, alt: string, text: string}>, chars: number} | undefined>}
   */
  async recoverImageText(binary, url, flags) {
    if (flags instanceof Set && !flags.has('section')) return undefined
    const execution = await execute(binary, ['fetch', url, '--image-text', '--section', 'image text', '--json'], {
      env: this.childEnv(),
      timeoutMs: this.fetchTimeoutMs,
    })
    if (execution.timedOut) return undefined
    const envelope = parseEnvelope(execution.stdout).envelopes[0]
    if (envelope === undefined) return undefined
    const page = normalizeFetch(envelope)
    return (page.imageText?.entries.length ?? 0) > 0 ? page.imageText : undefined
  }

  /**
   * Resolve a screenshot name to a file inside the shots directory.
   *
   * The name comes from a URL, so it is treated as hostile: no separators, no
   * `..`, no drive letters, and the resolved path is re-checked against the
   * directory. Anything that does not survive all three checks is `undefined`,
   * which the route turns into a 404 rather than a file read.
   *
   * @param {string} name
   * @returns {string | undefined}
   */
  shotPath(name) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(name)) return undefined
    if (name.includes('..')) return undefined
    const dir = path.join(this.dataDir, 'shots')
    const file = path.join(dir, name)
    const relative = path.relative(dir, file)
    if (relative.length === 0 || relative.startsWith('..') || path.isAbsolute(relative)) return undefined
    return file
  }

  async runFetch(params) {
    const list = (Array.isArray(params.urls) ? params.urls : String(params.urls ?? '').split(/[\s,]+/))
      .map((entry) => String(entry).trim())
      .filter((entry) => entry.length > 0)
      .slice(0, 12)
    if (list.length === 0) throw new Error('at least one url is required')
    const mode = ['scan', 'read', 'deep'].includes(String(params.mode)) ? String(params.mode) : undefined
    const tier = ['auto', '1', '2'].includes(String(params.tier)) ? String(params.tier) : undefined
    const maxChars = params.maxChars === undefined ? undefined : clampInteger(params.maxChars, 200, 200_000, 20_000)
    const toc = params.toc === true
    const links = params.links === true
    const imageText = params.imageText === true
    const transcript = params.transcript === true ? true : typeof params.transcript === 'string' ? params.transcript : undefined
    const shot = params.shot === true
    const videos = params.videos === true

    // The argv is built once the runtime is known: which flags exist is a
    // property of the binary, and the binary can be any release upstream has
    // published since this package was built.
    const run = this.begin('fetch', {
      // "3 urls" told the reader nothing they could not count in the pages
      // list; the hosts say what the run was about, and one host plus a
      // remainder is still short enough for a row.
      label: fetchLabel(list),
      payload: { urls: list, mode, tier, maxChars, toc, links, imageText, transcript, shot, videos },
    }, { source: params.source, tool: params.tool })

    this.active += 1
    try {
      const setupStarted = Date.now()
      const runtime = await this.ensureRuntime()
      run.runtimeVersion = runtime.version
      const setupMs = Date.now() - setupStarted
      if (setupMs > 250) {
        run.setup = { ms: setupMs, source: runtime.source, version: runtime.version, bytes: runtime.bytes }
      }
      const written = fetchArgsFor(list, { mode, tier, maxChars, toc, links, imageText, transcript }, await cliFlags(runtime.binary))
      const notes = [...written.notes]
      const execution = await execute(runtime.binary, written.args, {
        env: this.childEnv(),
        timeoutMs: this.fetchTimeoutMs,
      })
      const parsed = parseEnvelope(execution.stdout)
      if (run.setup?.source === 'download') {
        notes.push(`one-time runtime setup: downloaded donsetch ${run.setup.version} (${Math.round((run.setup.bytes ?? 0) / 1_048_576)} MB) in ${(run.setup.ms / 1000).toFixed(1)} s and verified its SHA-256`)
      }
      if (execution.timedOut) {
        run.ok = false
        run.error = `fetch timed out after ${this.fetchTimeoutMs} ms`
      } else if (parsed.envelopes.length === 0) {
        run.ok = false
        const raw = execution.stdout.trim()
        run.error = raw.length > 0 ? `could not parse the fetch payload: ${raw.slice(0, 400)}` : `fetch failed with exit code ${execution.exitCode}`
        run.content = raw.slice(0, 4000)
      } else {
        // One URL yields a page object; a batch yields {"results":[page, page, ...]}.
        const pageEnvelopes = parsed.envelopes.flatMap((envelope) =>
          Array.isArray(envelope?.results) ? envelope.results : [envelope],
        )
        run.pages = pageEnvelopes.map((envelope) => normalizeFetch(envelope))
        run.content = run.pages.map((page) => page.content).filter(Boolean).join('\n\n---\n\n')
        run.contentChars = run.content.length
        run.ok = run.pages.some((page) => page.ok)
        const failed = run.pages.filter((page) => !page.ok)
        const okPages = run.pages.filter((page) => page.ok)
        if (okPages.length > 0) {
          const chars = okPages.reduce((sum, page) => sum + page.chars, 0)
          const words = okPages.reduce((sum, page) => sum + page.words, 0)
          notes.push(`${okPages.length} page(s) extracted, ${chars.toLocaleString('en-US')} chars / ${words.toLocaleString('en-US')} words`)
          for (const page of okPages) {
            if (!page.complete) notes.push(`${domainOf(page.url) || page.url}: content hit the char budget and is truncated`)
          }
        }
        for (const page of failed) {
          notes.push(`${domainOf(page.url) || page.url}: ${page.code ?? page.readStatus ?? 'failed'}${page.errorKind ? ` (${page.errorKind})` : ''}${page.nextAction ? ` — ${page.nextAction}` : ''}`)
        }
        if (!run.ok) run.error = failed[0]?.fetchError ?? failed[0]?.code ?? 'every url failed'

        // Media, in the order it costs: what the runtime already returned, then
        // the one extra process a screenshot needs.
        if (imageText) {
          // A page cut at the char budget loses the OCR section, because the
          // runtime writes it last. Re-read just that section rather than
          // reporting words that never arrived.
          const cut = okPages.filter((page) => (page.images?.ocred ?? 0) > 0 && (page.imageText?.entries.length ?? 0) === 0)
          for (const page of cut) {
            const recovered = await this.recoverImageText(runtime.binary, page.url, await cliFlags(runtime.binary))
            if (recovered !== undefined) {
              page.imageText = recovered
              notes.push(`${domainOf(page.url) || page.url}: the OCR section sat past the char budget, so it was re-read on its own`)
            }
          }
          const looked = okPages.filter((page) => page.images !== undefined)
          const found = looked.reduce((sum, page) => sum + (page.images?.found ?? 0), 0)
          const ocred = looked.reduce((sum, page) => sum + (page.images?.ocred ?? 0), 0)
          const withText = okPages.filter((page) => (page.imageText?.entries.length ?? 0) > 0).length
          if (looked.length === 0) notes.push('image text was requested but this runtime reported no image counts')
          else if (found === 0) notes.push('image text was requested; none of the pages had a content image to read')
          else notes.push(`image text: ${ocred} of ${found} image(s) OCRed, ${withText} page(s) carried text`)
        }
        if (transcript !== undefined) {
          const withTranscript = okPages.filter((page) => page.transcript !== undefined)
          if (withTranscript.length === 0) notes.push('a transcript was requested; no page was a video with a transcript track')
          else {
            for (const page of withTranscript) {
              const track = page.transcript
              notes.push(`${domainOf(page.url) || page.url}: transcript ${track.status}${track.lang === undefined ? '' : ` (${track.lang}${track.auto ? ', auto-generated' : ''})`}, ${track.cues} cue(s)`)
            }
          }
        }
        if (videos) {
          const harvested = []
          for (const page of okPages) {
            const result = harvestVideos(page.content, page.url)
            page.pageIsVideo = result.pageIsVideo
            if (result.videos.length > 0) page.videos = result.videos
            for (const video of result.videos) {
              if (!harvested.some((entry) => entry.url === video.url)) harvested.push(video)
            }
          }
          run.videos = harvested
          if (harvested.length === 0) notes.push('no video was found on the fetched pages')
          else notes.push(`${harvested.length} video(s) found: ${harvested.map((video) => video.host).join(', ')}`)
        }
        if (shot) {
          const captured = []
          for (const page of okPages) {
            const result = await this.captureShot(runtime.binary, page.url, { fullPage: params.fullPage === true, waitMs: params.waitMs })
            if (result.ok) {
              page.shot = { name: result.name, path: result.path, bytes: result.bytes, width: result.width, height: result.height, ms: result.ms }
              captured.push(page)
            } else {
              notes.push(`${domainOf(page.url) || page.url}: screenshot failed — ${result.error ?? 'unknown error'}`)
            }
          }
          if (captured.length === 0 && okPages.length > 0) notes.push('no page could be captured as an image')
          else if (captured.length > 0) notes.push(`${captured.length} page(s) captured as PNG in ${path.join(this.dataDir, 'shots')}`)
        }
      }
      return this.finish(run, execution, notes)
    } catch (error) {
      run.ok = false
      run.error = error instanceof Error ? error.message : String(error)
      return this.finish(run, { durationMs: Date.now() - run.startedMs, exitCode: null, timedOut: false, stderr: '' }, ['the runner threw before the child produced a payload'])
    } finally {
      this.active -= 1
    }
  }

  /** Stop timers (plugin dispose). */
  dispose() {
    if (this.saveTimer !== undefined) {
      clearTimeout(this.saveTimer)
      this.saveTimer = undefined
      this.save()
    }
    this.listeners.clear()
  }
}
