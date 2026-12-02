# donsetch studio

[donsetch](https://github.com/dondai44423/donsetch) as a DeepSeek Harness plugin, with a panel that
shows what actually happened during a run: which engines answered, which were blocked, what each
page gave you, and how long every step took.

A list of results on its own doesn't tell you much. When a query comes back thin, you want to know
whether the other engines were blocked, slow, or just had nothing. That's what the panel is for.

## Tools

| tool | what it does |
| --- | --- |
| `donsetch_search` | search the web, code, papers or news without an API key. Returns results with the engines that produced each one. |
| `donsetch_fetch` | fetch up to 12 URLs as markdown. Options for mode, tier, table of contents, links, how much text to keep, and the media switches below. |
| `donsetch_engines` | how each engine has been behaving across the runs recorded so far. |

### Media, when the page is not text

A page is not always prose. A chart, a scanned notice, a screenshot of a dashboard, a video: the
words that matter are in the picture, or there is no text at all. Four switches on `donsetch_fetch`
cover that, and all four are off unless you ask:

| switch | what it adds | what it costs |
| --- | --- | --- |
| `imageText` | the words inside the page's content images, read with OCR | an extra fetch per image, up to 4 per page |
| `transcript` | a video page's captions, with timestamps | the caption track, which can be tens of thousands of characters |
| `shot` | the page captured as a PNG you can open | one browser render per page, so it is the slow one |
| `videos` | the video URLs the pages link to | nothing extra; it reads the markdown already fetched |

They are off by default because each one changes what a run costs, and a fetch that quietly tripled
in price would be a bad default. The panel has the same four as switches in the composer, and a
recorded run can be repeated with them.

The OCR text does not go into the article. It is lifted out of the markdown and kept as its own
block, because a transcription of a chart's axis labels is evidence about the picture, not a
paragraph of the page. The model gets it under a `--- image text (url) ---` heading, with the image's
alt text and address on each line so it knows which picture the words came from; the panel shows it
collapsed, one entry per image.

Captures are written to `<data dir>/shots/` and served to the panel by name from the host, so the
panel never needs the absolute path the ledger stores. The ledger keeps the path, the size and the
pixel dimensions, never the bytes.

Videos are listed, not played. Whether the video tools are installed is a fact the host reports, and
the note under the list says which of the three cases applies: callable here, installed but hidden
from this agent, or not installed at all. The model gets the same sentence, so it is never told to
call a tool that is not there.

## The panel

![a search run in the panel](docs/preview-search.png)

Picker on the left, trace on the right. For searches that means the wall time next to the binary's
own `meta.elapsed_ms`, a bar per engine coloured by status, how many results came back and how many
engines were blocked, the enrichment and top-up stages, and the markdown the tool returned.

The engine roster only lists the engines that were asked. A query that consulted three of nine
engines leaves six rows saying "not asked" — which reads as six failures and pushes the actual
timing down the card. They sit behind a `+N not asked` toggle instead, one click away when the
question is "why didn't brave answer".

![a fetch run in the panel](docs/preview-fetch.png)

For fetches you get one card per page: characters and words, whether the extraction was complete,
language and content kind, the HTTP status, the escalation trail from plain HTTP up to the headless
browser, and the markdown that came out.

You can also start a search or a fetch from the panel. It goes through the same code as the tools.

The run list filters by kind, by text (query, URL, status) and by order, groups by day, and answers
to `↑`/`↓` to move the selection, `r` to refresh, `u` for the runtime panel and `Escape` to drop the
filter. Queries, run ids, page URLs and the extracted markdown each have a copy button, and a
recorded run can be repeated with the same arguments. Clicking an engine in the timing panel filters
the results down to that engine's hits.

Open the panel with nothing selected and it says what the ledger is waiting for and offers three
concrete queries, which fill the composer rather than running blind: the first search is one edit
away, not a blank box. When the slot is narrow (under 760px) the two columns stack into one scroll,
composer, then a bounded run list, then the trace; the panel is a flex column and a grid, so the
stacked case has its own rule that resets the row template, otherwise the list would be handed zero
height and disappear.

The header carries a strip of the engines and their ok/total counts, so a source that has started
refusing requests is visible before you open any single run. The list reads a window of the newest
runs rather than all of them, and says `80 of 200 · show all` when the ledger is longer than the
window; skeleton rows hold the layout while the first read is in flight, and actions report back in
a toast instead of moving the page under the cursor.

Timings are measured around the child process with `process.hrtime.bigint()`, so they include
startup. That's the number a caller actually waits for. The binary's internal number sits next to
it, and the gap between the two is part of the point.

Each trace also records the runtime that produced it, and the footer prints it next to the exit
code. Once a machine can run more than one donsetch, the same query answering with different engines
and different timings is a question the ledger has to be able to answer.

## Staying current

The runtime is a separate download from a GitHub release, so the release this package was built
against is not the newest release upstream has published. The header says which one is in use and
the pill next to it says whether a newer one exists; clicking it opens the runtime panel with the
current version, the newest version, the release notes, the assets, and every runtime already
unpacked on this machine.

Discovery tries the REST API first (it carries the notes and asset sizes), then the
`/releases/latest` redirect (one header, no body — it survives sandboxes that block the API host),
then the releases page itself. Each answer is reused for ten minutes, every failure is recorded with
the host that refused, and a version string is accepted only if it matches a strict release shape:
it is interpolated into a download URL later, so it is never taken from a response unchecked.

Which runtime a host starts is resolved in this order:

1. `runtimeVersion` in the patch row;
2. `DONSETCH_VERSION` in the environment;
3. the install this machine last switched to in the panel (`preferred.json`);
4. the newest install on disk;
5. `4.10.5`, the release this package pins.

Garbage in either override is an error, not a silent fallback: a host that asked for `5.7.3` and got
`4.10.5` is a bug report waiting to happen. Installing a version that is already on disk is a
preference change and costs no download.

Switching happens without a host restart: the next run uses the new binary, and a run already in
flight is never interrupted — the panel disables the buttons while one is running and the host
refuses the switch if a click gets through anyway. Download progress streams to the panel as it
arrives, and a background update check never overwrites an install that is on screen, because a
progress bar that turns into "checking" reads as a failure.

Checksums: a version that is pinned in this repository must match its published digest, and the
install stops if they disagree. An unpinned version (anything other than `4.10.5`, including every
release newer than it) installs from the digest the release publishes next to the asset, and the
marker records `checksumSource: "release"` so the trust model is visible in the panel rather than
assumed. That is a weaker guarantee than a pinned digest — the same release publishes both files —
and it is the honest trade for being able to run a release this package has never seen.

A binary from a newer release is not only newer bytes: its command line is a different contract.
5.7.3 dropped `--mode` — which was never a mode, it was three byte budgets for the returned markdown
(scan 800, read 4000, deep 16000) — and renamed `--tier` to `--tier2`, spelling `1` as `off` and `2`
as `force`. Rather than assume which release it is talking to, the plugin asks the binary for its
`fetch --help` once, caches the flags it advertises, and builds the argv it can actually run: a
budget becomes an explicit `--max-chars`, a tier becomes `--tier2`. Each substitution is written
into the run's notes, so a trace never claims to have asked for something the binary ignored.

## Install

The package is a bundle, so installing it adds the dependency and turns on `donsetch-studio` in the
profile's `cordis.patch.yml`.

```sh
dsh plugin --profile <profile> add github:santera-pixel/donsetch-studio
```

In the app, open Settings → Plugins and paste `github:santera-pixel/donsetch-studio`. Running the
same command with `update` picks up new commits.

There's nothing to build. The checkout is plain ESM, so pnpm cloning it is the whole install.

### The binary arrives on first use

No binary is committed here. On first use the plugin downloads the pinned upstream release for your
platform, checks it against a SHA-256 that is written into this repository, and unpacks it into
`~/.dsh/.donsetch-studio/runtime/4.10.5/bin/`. That's about 17 MB, once per machine. The first run
that pays for it carries a `setup` note in the panel, so the cost isn't a mystery.

The release also publishes a `.sha256` next to each asset, and the installer reads it as a second
opinion. It isn't trusted on its own: that file lives in the same release as the archive, so whoever
could replace one could replace both. If the published digest ever disagrees with the pinned one, the
install stops and says so rather than quietly accepting whichever version answered. Targets without a
pinned digest (Linux, macOS) still install, and the marker records them as `checksumSource:
"release"` so it's clear which trust model applied.

Windows on ARM is covered by emulation rather than a native build, because upstream doesn't publish
one. A native ARM64 Node gets the x64 archive, which Windows 11 runs transparently; everything else
about that target, including the pinned digest, is the x64 target. Set `DONSETCH_BIN` instead if you
keep a native donsetch around.

If you'd rather not have that happen in the middle of a search:

```sh
node node_modules/donsetch-studio/scripts/setup.mjs
```

Or point `DONSETCH_BIN` at a donsetch you already have.

### Certificates

donsetch brings its own TLS stack, and when it can't find an OS certificate store it stops with
`tls: no root certs loaded`. That turns up in sandboxes and containers more often than you'd expect.
The plugin writes Node's own roots to `node-roots.pem` in the runtime cache and passes it to the
child through `SSL_CERT_FILE`, so it works without changing anything on the host.

## Where the runs go

Runs are saved to `runs.json`, capped at the 200 most recent, in `<DSH_PROFILE_DIR>/.donsetch-studio/`
when the host sets that, otherwise `<DSH_HOME>/.donsetch-studio/`, otherwise
`~/.dsh/.donsetch-studio/`. The desktop shell exports those variables empty, so on a normal install
it lands in `~/.dsh/.donsetch-studio/runs.json`. `GET /api/donsetch-studio/state` reports the
resolved path as `ledgerPath`, the size on disk, and the two retention settings below. A run that was
still in flight when the harness stopped comes back as interrupted instead of pretending it finished.

Each run stores its query, per-engine status and latency, the results with their scores, the
extraction stats of every page, and up to `contentCap` characters of the extracted markdown. The
panel's header says which of those apply, because a trace you can't audit the size of is a trace you
can't trust with a long crawl.

Two optional settings go in the patch row, next to the module name:

```yaml
donsetch-studio:
  maxRuns: 200      # runs kept on disk, 20–1000
  contentCap: 20000 # characters of page text per run, 1000–200000
  # contentCap: 0   # keep every timing and count, store no page text at all
  # runtimeVersion: 5.7.3  # pin the binary; must be installed or installable
```

`contentCap: 0` is a real setting rather than a floor: the ledger keeps what the engine panel needs
(engines, latencies, result counts, extraction stats) and drops the markdown. Values outside the
ranges are clamped, never trusted, so a hand-edited config can't make the ledger unbounded.

The panel updates over server-sent events, so a run started by the agent shows up without a reload.

Every bridge route, reads included, answers only same-origin callers: a request carrying a foreign
`Origin`, an opaque `null` origin from a sandboxed frame, or `Sec-Fetch-Site: cross-site` gets a 403.
Requests with no `Origin` header (curl, the panel's own fetch) are what a same-origin caller looks
like, so they keep working. The ledger holds your queries, URLs and page text, and `GET` should not
be the word for "public".

## Tests

```
node test/media.mjs        # video URLs, the OCR section, PNG headers
node test/cli.mjs          # the fetch argv against both help shapes the CLI ships
node test/contrast.mjs     # the panel's colour pairs, measured against WCAG, not eyeballed
node test/runtime.mjs      # pinned digests, target lookup, tampered archive rejection
node test/ledger.mjs       # retention knobs, clamping, contentCap 0
node test/update.mjs       # release discovery, version parsing, install refusal
node test/smoke.mjs        # real search, fetch and media, then the host half on a fake ctx
node test/render.mjs       # renders the panel from the live /state bridge
node test/shot.mjs         # writes docs/preview-*.html for the screenshots above
```

`node --test` runs all of them, contrast first, because a palette regression is cheaper to catch
than a rendering one: `test/contrast.mjs` reads the hex fallbacks and chip tints straight out of
`lib/client.js`, composes each over the surface it actually lands on, and fails on anything under
4.5:1 (3:1 for the focus ring). Editing a colour means editing that test's expectation too, which is
the point.

`test/media.mjs` is pure: no process, no network. It pins the two bullet shapes the runtime writes
for OCR (with alt text and without), the video URL canonicalisation, and the PNG header read.
`test/cli.mjs` pins the argv against both `fetch --help` shapes upstream has shipped, including the
runtime that has no media flags at all, so a substitution is a test failure rather than a surprise
in a run note.

`test/update.mjs` runs entirely offline: it stubs `fetch` and a scratch `DONSETCH_STUDIO_HOME`, so it
proves the three discovery paths, the cache, the refusals and the preference order without touching
the network. `smoke.mjs --offline` skips the real search and fetch and checks the wiring, the routes
and the ledger. `smoke.mjs` needs a donsetch binary, from `DONSETCH_BIN` or the cache, same as the
plugin. The render and shot tests run on their own but are more useful once there are some runs to
look at; both read the live bridge, or a saved `/state` payload as an argument.

## Credits

The search and fetch engine is [donsetch](https://github.com/dondai44423/donsetch) by
[@dondai44423](https://github.com/dondai44423). The retrieval, extraction and ranking are all
theirs. This plugin adds the harness integration, the ledger, the panel, the pinned runtime download
and the certificate workaround. The panel uses the binary's own vocabulary for engines, stages,
escalation tiers and `content.extract`, so a run reads the same here as it does in donsetch's JSON.

## Licence

The plugin code is AGPL-3.0-only. donsetch itself is downloaded at first use from the upstream
releases and stays under its own AGPL-3.0 licence. Nothing of it is redistributed in this
repository.
