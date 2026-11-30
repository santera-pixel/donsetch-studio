/**
 * donsetch-studio — browser panel.
 *
 * Renders the run ledger the host half records: for every search, each engine
 * with its latency and hit count; every result with the engines that returned
 * it; for every fetch, what was extracted and how much of it. Values come from
 * `/api/donsetch-studio/state` and are refreshed whenever the host bumps the
 * ledger revision over SSE.
 *
 * Layout and colour live in inline styles, so the panel is correct even in a
 * host that refuses injected CSS (and the static previews in docs/ stay honest).
 * `PANEL_CSS` only layers motion, hover and focus affordances on top of that;
 * every rule is scoped to `[data-ds]` and disabled under reduced-motion.
 *
 * Hand-written module (no build step): the shell supplies React.
 */
window.__ModuleLoader__.load({
  id: 'donsetch-studio',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const API = '/api/donsetch-studio'
    const PANEL_ID = 'donsetch-studio'
    const RUN_LIMIT = 80
    const CONTENT_PREVIEW = 1400
    const STYLE_ID = `${PANEL_ID}:styles`
    const EASE = 'cubic-bezier(.22,.61,.36,1)'

    /** Theme tokens with dark fallbacks (no literal colours in the markup). */
    const C = {
      base: 'var(--dsw-alias-bg-base, #14151a)',
      layer1: 'var(--dsw-alias-bg-layer-1, #1a1c22)',
      layer2: 'var(--dsw-alias-bg-layer-2, #21242c)',
      elevated: 'var(--dsw-alias-bg-elevated, #1e2027)',
      overlay: 'var(--dsw-alias-bg-overlay, #24272f)',
      border: 'var(--dsw-alias-border-l2, #2c2f38)',
      borderSoft: 'var(--dsw-alias-border-secondary, #262932)',
      text: 'var(--dsw-alias-label-primary, #e8e9ed)',
      text2: 'var(--dsw-alias-label-secondary, #a9adb9)',
      text3: 'var(--dsw-alias-label-tertiary, #7b8090)',
      accent: 'var(--dsw-alias-brand-primary, #6aa6ff)',
      fill: 'var(--dsw-alias-button-primary-fill, #3b6fd4)',
      hover: 'var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06))',
      ok: 'var(--dsw-alias-state-success-primary, #46c98b)',
      warn: 'var(--dsw-alias-state-warning-primary, #e0a83c)',
      err: 'var(--dsw-alias-state-error-primary, #f2655f)',
      mono: 'var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
    }

    // ------------------------------------------------------------------- css

    /**
     * Motion and pointer affordances. Deliberately additive: nothing here is
     * load-bearing for layout, so a host that drops the stylesheet still shows
     * the same panel, and `prefers-reduced-motion` turns all of it off.
     */
    const PANEL_CSS = `
[data-ds] .ds-card { transition: border-color .18s ${EASE}, background-color .18s ${EASE} }
[data-ds] .ds-card:hover { border-color: var(--dsw-alias-border-l2-hover, #343945) }
[data-ds] .ds-row { transition: background-color .14s ease, border-color .14s ease }
[data-ds] .ds-row:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06)) }
[data-ds] .ds-btn { transition: background-color .14s ease, border-color .14s ease, color .14s ease, transform .14s ease }
[data-ds] .ds-btn:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.08)) }
[data-ds] .ds-btn:active:not(:disabled) { transform: translateY(1px) }
[data-ds] .ds-btn-primary:hover:not(:disabled) { filter: brightness(1.1) }
[data-ds] .ds-link:hover { text-decoration: underline }
[data-ds] .ds-chip { transition: background-color .14s ease, border-color .14s ease }
[data-ds] .ds-tab { transition: background-color .14s ease, color .14s ease }
[data-ds] .ds-tab:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(255,255,255,0.06)) }
[data-ds] .ds-bar { transition: width .5s ${EASE} }
/* The engine roster mounts with its bars already at full width; scaling them in
   from the left makes a finished trace read as measured, not just listed. */
[data-ds] .ds-bar-grow { transform-origin: left center; animation: ds-grow .6s ${EASE} both }
[data-ds] .ds-chev { transition: transform .18s ease }
[data-ds] .ds-header {
  position: sticky;
  top: 0;
  z-index: 20;
  background: var(--dsw-alias-bg-base, #16181d);
}
@supports (backdrop-filter: blur(6px)) {
  [data-ds] .ds-header {
    background: color-mix(in srgb, var(--dsw-alias-bg-base, #16181d) 84%, transparent);
    backdrop-filter: blur(10px) saturate(1.25);
  }
}
[data-ds] .ds-skel {
  position: relative;
  overflow: hidden;
  border-radius: 4px;
  background: var(--dsw-alias-border-secondary, #262932);
}
[data-ds] .ds-skel::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent, rgba(255,255,255,0.085), transparent);
  animation: ds-shimmer 1.2s linear infinite;
}
[data-ds] .ds-toast-host {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 60;
  display: flex;
  flex-direction: column;
  gap: 6px;
  pointer-events: none;
}
[data-ds] .ds-toast { animation: ds-pop .22s ${EASE} both }
[data-ds] .ds-enter { animation: ds-fade-up .24s ${EASE} both }
[data-ds] .ds-fade { animation: ds-fade-in .2s ease both }
[data-ds] .ds-pop { animation: ds-pop .22s ${EASE} both }
[data-ds] .ds-pulse { animation: ds-pulse 1.9s ease-in-out infinite }
[data-ds] .ds-spin { animation: ds-spin .9s linear infinite }
[data-ds] .ds-shimmer { animation: ds-shimmer 1.15s linear infinite }
[data-ds] .ds-scroll { scrollbar-width: thin; scrollbar-color: var(--dsw-alias-border-l2, #343945) transparent }
[data-ds] .ds-scroll::-webkit-scrollbar { width: 9px; height: 9px }
[data-ds] .ds-scroll::-webkit-scrollbar-thumb {
  background: var(--dsw-alias-border-l2, #343945);
  border: 2px solid transparent;
  background-clip: content-box;
  border-radius: 999px;
}
[data-ds] .ds-scroll::-webkit-scrollbar-track { background: transparent }
[data-ds] .ds-input:focus {
  border-color: var(--dsw-alias-brand-primary, #6aa6ff) !important;
  box-shadow: 0 0 0 3px rgba(106,166,255,0.16);
}
[data-ds] .ds-btn:focus-visible,
[data-ds] .ds-input:focus-visible,
[data-ds] .ds-tab:focus-visible,
[data-ds] a:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary, #6aa6ff); outline-offset: 1px }
@keyframes ds-fade-up { from { opacity: 0; transform: translateY(7px) } to { opacity: 1; transform: none } }
@keyframes ds-fade-in { from { opacity: 0 } to { opacity: 1 } }
@keyframes ds-pop { from { opacity: 0; transform: translateY(2px) scale(.94) } to { opacity: 1; transform: none } }
@keyframes ds-pulse { 0%, 100% { opacity: .5; transform: scale(.82) } 50% { opacity: 1; transform: scale(1) } }
@keyframes ds-spin { to { transform: rotate(360deg) } }
@keyframes ds-shimmer { from { transform: translateX(-120%) } to { transform: translateX(420%) } }
@keyframes ds-grow { from { transform: scaleX(0) } to { transform: scaleX(1) } }
@media (prefers-reduced-motion: reduce) {
  [data-ds] .ds-enter,
  [data-ds] .ds-fade,
  [data-ds] .ds-pop,
  [data-ds] .ds-pulse,
  [data-ds] .ds-spin,
  [data-ds] .ds-shimmer,
  [data-ds] .ds-skel::after,
  [data-ds] .ds-bar-grow,
  [data-ds] .ds-toast { animation: none !important }
  [data-ds] .ds-card,
  [data-ds] .ds-row,
  [data-ds] .ds-btn,
  [data-ds] .ds-chip,
  [data-ds] .ds-tab,
  [data-ds] .ds-bar,
  [data-ds] .ds-chev { transition: none !important }
}
`

    /** Mount the stylesheet once; a host without a DOM just skips it. */
    function installStyles() {
      try {
        if (typeof document === 'undefined' || document === null) return
        if (typeof document.createElement !== 'function') return
        if (typeof document.getElementById === 'function' && document.getElementById(STYLE_ID) !== null) return
        const style = document.createElement('style')
        style.id = STYLE_ID
        style.textContent = PANEL_CSS
        const parent = document.head ?? document.documentElement
        if (parent !== null && parent !== undefined && typeof parent.appendChild === 'function') {
          parent.appendChild(style)
        }
      } catch {
        // Inline styles carry the layout; the extra affordances are optional.
      }
    }

    // ---------------------------------------------------------------- format

    /** 840 → "840 ms"; 8064 → "8.06 s"; 92000 → "1 m 32 s". */
    function fmtMs(ms) {
      const value = Number(ms)
      if (!Number.isFinite(value) || value <= 0) return '0 ms'
      if (value < 1000) return `${Math.round(value)} ms`
      if (value < 10_000) return `${(value / 1000).toFixed(2)} s`
      if (value < 60_000) return `${(value / 1000).toFixed(1)} s`
      const minutes = Math.floor(value / 60_000)
      const seconds = Math.round((value % 60_000) / 1000)
      return `${minutes} m ${String(seconds).padStart(2, '0')} s`
    }

    /** 1234 → "1,234". */
    function fmtInt(value) {
      const number = Number(value)
      if (!Number.isFinite(number)) return '0'
      return number.toLocaleString('en-US')
    }

    /** 17_400_000 → "16.6 MB". */
    function fmtBytes(bytes) {
      const value = Number(bytes)
      if (!Number.isFinite(value) || value <= 0) return '—'
      if (value < 1024) return `${value} B`
      if (value < 1_048_576) return `${(value / 1024).toFixed(1)} KB`
      return `${(value / 1_048_576).toFixed(1)} MB`
    }

    /** ISO stamp → local clock time. */
    function fmtClock(iso) {
      const date = iso === undefined || iso === null ? null : new Date(iso)
      if (date === null || Number.isNaN(date.getTime())) return '—'
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    }

    /** Wall-clock age, coarse. */
    function fmtAge(iso, now) {
      const date = iso === undefined || iso === null ? null : new Date(iso)
      if (date === null || Number.isNaN(date.getTime())) return ''
      const seconds = Math.max(0, Math.round((now - date.getTime()) / 1000))
      if (seconds < 60) return `${seconds}s ago`
      if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
      if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h ago`
      return date.toLocaleDateString()
    }

    /** Bucket label for the run list: Today / Yesterday / Mar 4. */
    function dayLabel(iso, now) {
      const date = iso === undefined || iso === null ? null : new Date(iso)
      if (date === null || Number.isNaN(date.getTime())) return 'Earlier'
      const today = now === undefined ? new Date() : new Date(now)
      const midnight = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
      const days = Math.round((midnight(today) - midnight(date)) / 86_400_000)
      if (days <= 0) return 'Today'
      if (days === 1) return 'Yesterday'
      return date.toLocaleDateString([], { month: 'short', day: 'numeric' })
    }

    /** What the ledger keeps, in the words the header shows. */
    function fmtStorage(storage) {
      if (storage === null || storage === undefined) return null
      const kept = `keeps the last ${fmtInt(storage.maxRuns)} run${storage.maxRuns === 1 ? '' : 's'}`
      const text = storage.contentCap === 0 ? 'no page text' : `page text up to ${fmtInt(storage.contentCap)} chars`
      return `${kept} · ${text}`
    }

    /** 4 → "4 runs", 1 → "1 run", 9 → "9 searches". */
    const IRREGULAR = { search: 'searches', fetch: 'fetches' }

    function plural(count, noun) {
      const value = Number(count) || 0
      if (value === 1) return `1 ${noun}`
      return `${fmtInt(value)} ${IRREGULAR[noun] ?? `${noun}s`}`
    }

    /** Percent as an integer, clamped. */
    function pct(part, whole) {
      const value = ratio(part, whole)
      return `${Math.round(value * 100)}%`
    }

    /** Cut a string to a budget, on a word boundary when that reads better. */
    function clip(text, limit) {
      const value = String(text ?? '')
      if (value.length <= limit) return value
      return `${value.slice(0, limit).trimEnd()}…`
    }

    /** One tone per engine/run status. */
    function toneOf(status) {
      const value = String(status ?? '')
      if (value === 'ok') return 'ok'
      if (value === 'running') return 'accent'
      if (value === 'no-results' || value === 'empty') return 'muted'
      if (value.startsWith('blocked')) return 'warn'
      return 'err'
    }

    /** Tone → colour. */
    function toneColor(tone) {
      if (tone === 'ok') return C.ok
      if (tone === 'warn') return C.warn
      if (tone === 'err') return C.err
      if (tone === 'accent') return C.accent
      return C.text3
    }

    const TONE_FILL = {
      ok: 'rgba(70,201,139,0.13)',
      warn: 'rgba(224,168,60,0.14)',
      err: 'rgba(242,101,95,0.14)',
      accent: 'rgba(106,166,255,0.14)',
      muted: 'rgba(255,255,255,0.05)',
    }

    const TONE_EDGE = {
      ok: 'rgba(70,201,139,0.3)',
      warn: 'rgba(224,168,60,0.32)',
      err: 'rgba(242,101,95,0.32)',
      accent: 'rgba(106,166,255,0.32)',
      muted: 'rgba(255,255,255,0.09)',
    }

    /** Fraction of a whole, safe for 0. */
    function ratio(part, whole) {
      const top = Number(part) || 0
      const bottom = Number(whole) || 0
      if (bottom <= 0) return 0
      return Math.max(0, Math.min(1, top / bottom))
    }

    // ----------------------------------------------------------------- style

    const S = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
        height: '100%',
        minHeight: 0,
        // Without it the padding joins the 100% height and the panel overflows
        // its slot by the padding, which hides the last row of whatever is at
        // the bottom of each column.
        boxSizing: 'border-box',
        padding: '16px 20px 18px',
        background: C.base,
        color: C.text,
        fontSize: 13,
        lineHeight: 1.45,
        WebkitFontSmoothing: 'antialiased',
      },
      header: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        paddingBottom: 11,
        borderBottom: `1px solid ${C.borderSoft}`,
      },
      titleRow: { display: 'flex', alignItems: 'center', gap: 9, flexWrap: 'wrap' },
      brand: {
        width: 23,
        height: 23,
        borderRadius: 7,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        flex: 'none',
        color: C.accent,
        background: 'linear-gradient(135deg, rgba(106,166,255,0.22), rgba(106,166,255,0.05))',
        border: `1px solid rgba(106,166,255,0.28)`,
      },
      title: { fontSize: 15, fontWeight: 650, letterSpacing: -0.15, margin: 0, color: C.text },
      subtitle: { fontSize: 11.5, color: C.text3, margin: 0 },
      headerMeta: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', rowGap: 5 },
      headerActions: { display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto' },
      // The row must be `minmax(0, 1fr)`: an auto row sizes itself to the tallest
      // column, and the detail column is arbitrarily tall, so the panel would
      // grow past its container and scroll the whole page instead of the trace.
      grid: { display: 'grid', gridTemplateColumns: '324px minmax(0,1fr)', gridTemplateRows: 'minmax(0,1fr)', gap: 12, flex: 1, minHeight: 0 },
      left: { display: 'flex', flexDirection: 'column', gap: 9, minHeight: 0 },
      right: { display: 'flex', flexDirection: 'column', gap: 10, minHeight: 0, overflowY: 'auto', paddingRight: 2 },
      card: {
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
        padding: '12px 14px',
        background: C.layer1,
        border: `1px solid ${C.borderSoft}`,
        borderRadius: 12,
      },
      cardTight: { padding: '10px 12px', gap: 8, borderRadius: 10 },
      sectionTitle: {
        fontSize: 10.5,
        fontWeight: 650,
        letterSpacing: 0.9,
        textTransform: 'uppercase',
        color: C.text3,
        margin: 0,
      },
      muted: { color: C.text3 },
      second: { color: C.text2 },
      mono: { fontFamily: C.mono, fontSize: 11.5 },
      row: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
      spread: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 },
      col: { display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 },
      list: { display: 'flex', flexDirection: 'column', gap: 6, minHeight: 0 },
      link: { color: C.accent, textDecoration: 'none', wordBreak: 'break-word' },
      pre: {
        margin: 0,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontFamily: C.mono,
        fontSize: 11.5,
        lineHeight: 1.55,
        color: C.text2,
        background: C.base,
        border: `1px solid ${C.borderSoft}`,
        borderRadius: 9,
        padding: '9px 10px',
        overflowX: 'auto',
      },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        background: C.base,
        color: C.text,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        padding: '6px 9px',
        fontSize: 12.5,
        fontFamily: 'inherit',
        outline: 'none',
      },
      select: {
        width: '100%',
        boxSizing: 'border-box',
        background: C.base,
        color: C.text,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        padding: '5px 7px',
        fontSize: 12,
        fontFamily: 'inherit',
        outline: 'none',
      },
      button: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '5px 9px',
        fontSize: 11.5,
        fontWeight: 550,
        fontFamily: 'inherit',
        color: C.text2,
        background: 'transparent',
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        lineHeight: 1.35,
      },
      primary: { color: '#fff', background: C.fill, borderColor: 'transparent' },
      danger: { color: C.err, borderColor: 'rgba(242,101,95,0.4)' },
      ghost: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        padding: 0,
        font: 'inherit',
        color: C.text3,
        background: 'transparent',
        border: 'none',
        cursor: 'pointer',
      },
      disabled: { opacity: 0.45, cursor: 'not-allowed' },
      toast: {
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        maxWidth: 340,
        padding: '7px 11px',
        fontSize: 11.5,
        color: C.text,
        background: C.elevated,
        border: `1px solid ${C.border}`,
        borderRadius: 8,
        boxShadow: '0 8px 22px rgba(0,0,0,0.38)',
      },
      barTrack: {
        position: 'relative',
        height: 5,
        borderRadius: 999,
        background: C.layer2,
        overflow: 'hidden',
        minWidth: 0,
      },
      barFill: { height: '100%', borderRadius: 999 },
      tab: {
        padding: '3px 8px',
        fontSize: 11,
        fontWeight: 550,
        fontFamily: 'inherit',
        color: C.text3,
        background: 'transparent',
        border: '1px solid transparent',
        borderRadius: 7,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      tabOn: { color: C.text, background: C.layer2, borderColor: C.border },
      seg: {
        display: 'inline-flex',
        alignItems: 'center',
        gap: 2,
        padding: 2,
        background: C.base,
        border: `1px solid ${C.borderSoft}`,
        borderRadius: 9,
      },
    }

    // ------------------------------------------------------------ primitives

    function Chip({ tone = 'muted', title, children }) {
      return h(
        'span',
        {
          className: 'ds-chip',
          title,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '1px 7px',
            borderRadius: 999,
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: 0.15,
            lineHeight: 1.65,
            whiteSpace: 'nowrap',
            color: toneColor(tone),
            background: TONE_FILL[tone] ?? TONE_FILL.muted,
            border: `1px solid ${TONE_EDGE[tone] ?? TONE_EDGE.muted}`,
          },
        },
        children,
      )
    }

    function Dot({ tone = 'muted', pulse }) {
      return h('span', {
        className: pulse ? 'ds-pulse' : undefined,
        style: {
          display: 'inline-block',
          width: 6,
          height: 6,
          borderRadius: 999,
          flex: 'none',
          background: toneColor(tone),
        },
      })
    }

    function Spinner({ size = 10 }) {
      return h('span', {
        className: 'ds-spin',
        style: {
          display: 'inline-block',
          width: size,
          height: size,
          borderRadius: 999,
          border: `1.5px solid ${C.border}`,
          borderTopColor: C.accent,
          flex: 'none',
        },
      })
    }

    function Stat({ label, value, title, tone }) {
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }, title },
        h(
          'span',
          {
            style: {
              fontSize: 15,
              fontWeight: 650,
              lineHeight: 1.25,
              fontVariantNumeric: 'tabular-nums',
              color: tone === undefined ? C.text : toneColor(tone),
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            },
          },
          value,
        ),
        h('span', { style: { fontSize: 10, letterSpacing: 0.5, textTransform: 'uppercase', color: C.text3, whiteSpace: 'nowrap' } }, label),
      )
    }

    function Section({ title, aside, children, gap = 8 }) {
      return h(
        'section',
        { style: { display: 'flex', flexDirection: 'column', gap, minWidth: 0 } },
        h(
          'div',
          { style: S.spread },
          h('h3', { style: S.sectionTitle }, title),
          aside === undefined || aside === null
            ? null
            : h('span', { style: { fontSize: 11, color: C.text3, whiteSpace: 'nowrap' } }, aside),
        ),
        children,
      )
    }

    function Button({ onClick, children, primary, danger, disabled, title, type = 'button', style }) {
      const base = { ...S.button, ...(primary ? S.primary : null), ...(danger ? S.danger : null), ...(disabled ? S.disabled : null), ...style }
      return h(
        'button',
        {
          type,
          onClick: disabled ? undefined : onClick,
          disabled: disabled === true,
          title,
          className: primary ? 'ds-btn ds-btn-primary' : 'ds-btn',
          style: base,
        },
        children,
      )
    }

    /** Copy-to-clipboard affordance; the clipboard API is optional. */
    function CopyButton({ text, label = 'Copy', title, tone = 'muted' }) {
      const [state, setState] = useState('idle')

      useEffect(() => {
        if (state === 'idle') return undefined
        const timer = setTimeout(() => setState('idle'), 1400)
        return () => clearTimeout(timer)
      }, [state])

      const onClick = useCallback(async () => {
        try {
          if (typeof navigator === 'undefined' || navigator === null) throw new Error('no clipboard')
          if (navigator.clipboard === undefined || navigator.clipboard === null) throw new Error('no clipboard')
          if (typeof navigator.clipboard.writeText !== 'function') throw new Error('no clipboard')
          await navigator.clipboard.writeText(String(text ?? ''))
          setState('copied')
        } catch {
          setState('failed')
        }
      }, [text])

      const current = state === 'copied' ? 'ok' : state === 'failed' ? 'err' : tone
      const text2 = state === 'copied' ? 'Copied' : state === 'failed' ? 'No clipboard' : label
      return h(
        'button',
        {
          type: 'button',
          onClick,
          className: state === 'idle' ? 'ds-btn' : 'ds-btn ds-pop',
          title: title ?? `Copy ${label.toLowerCase()}`,
          style: S.ghost,
          'aria-label': title ?? `Copy ${label.toLowerCase()}`,
        },
        h(Chip, { tone: current }, text2),
      )
    }

    /** A progress bar with an optional indeterminate shimmer. */
    function Bar({ value, tone = 'accent', indeterminate, title }) {
      const width = Math.max(0, Math.min(1, Number(value) || 0)) * 100
      return h(
        'div',
        { style: S.barTrack, title },
        indeterminate
          ? h('div', {
            className: 'ds-shimmer',
            style: {
              position: 'absolute',
              inset: 0,
              background: `linear-gradient(90deg, transparent, ${toneColor(tone)}, transparent)`,
              opacity: 0.5,
            },
          })
          : h('div', { className: 'ds-bar', style: { ...S.barFill, width: `${width < 1.5 && width > 0 ? 1.5 : width}%`, background: toneColor(tone) } }),
      )
    }

    // ----------------------------------------------------------------- hooks

    /**
     * Transient messages, bottom right. Kept as one module-level slot instead of
     * a context so any component can announce without threading a callback
     * through sixteen props; a host without a panel simply drops them.
     */
    let pushToast = null

    function notify(text) {
      if (typeof pushToast === 'function') pushToast(text)
    }

    function ToastHost() {
      const [items, setItems] = useState([])

      useEffect(() => {
        const timers = []
        pushToast = (text) => {
          const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
          setItems((list) => [...list.slice(-2), { id, text }])
          timers.push(setTimeout(() => setItems((list) => list.filter((item) => item.id !== id)), 2600))
        }
        return () => {
          pushToast = null
          for (const timer of timers) clearTimeout(timer)
        }
      }, [])

      if (items.length === 0) return null
      return h(
        'div',
        { className: 'ds-toast-host', role: 'status', 'aria-live': 'polite' },
        items.map((item) => h('div', { key: item.id, className: 'ds-toast', style: S.toast }, item.text)),
      )
    }

    /** Placeholder rows for the first paint, shaped like what they replace. */
    function SkeletonRows({ count = 6 }) {
      const rows = []
      for (let index = 0; index < count; index += 1) {
        rows.push(
          h(
            'div',
            {
              key: index,
              style: { display: 'flex', flexDirection: 'column', gap: 5, padding: '7px 4px', opacity: 1 - index * 0.13 },
            },
            h('div', { className: 'ds-skel', style: { height: 9, width: `${74 - index * 8}%` } }),
            h('div', { className: 'ds-skel', style: { height: 7, width: `${48 - index * 5}%` } }),
          ),
        )
      }
      return h('div', { className: 'ds-fade', style: { display: 'flex', flexDirection: 'column' }, 'aria-hidden': 'true' }, rows)
    }

    function useStudio() {
      const [state, setState] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(true)
      // The host keeps up to `storage.maxRuns` runs; the panel reads a window of
      // them and can widen it on request, so a ledger of 200 never looks like a
      // ledger of 80.
      const [limit, setLimit] = useState(RUN_LIMIT)

      const load = useCallback(async () => {
        try {
          const response = await fetch(`${API}/state?limit=${limit}`)
          const body = await response.json()
          if (body !== null && body !== undefined && body.ok === true) {
            setState(body.value)
            setError(null)
          } else {
            setError((body !== null && body !== undefined && body.error) || 'the ledger did not answer')
          }
        } catch (failure) {
          setError(failure instanceof Error ? failure.message : String(failure))
        }
        setLoading(false)
      }, [limit])

      useEffect(() => {
        void load()
      }, [load])

      useEffect(() => {
        try {
          if (typeof EventSource !== 'function') return undefined
          const stream = new EventSource(`${API}/events`)
          // A long run emits a revision per stage and an install emits one per
          // 400 ms of download, so a reload per event would be a request storm.
          // Coalesce to at most one reload per quarter second.
          let timer = null
          let last = 0
          const onRevision = () => {
            const wait = 250 - (Date.now() - last)
            if (wait <= 0) {
              last = Date.now()
              void load()
              return
            }
            if (timer !== null) return
            timer = setTimeout(() => {
              timer = null
              last = Date.now()
              void load()
            }, wait)
          }
          stream.addEventListener('revision', onRevision)
          return () => {
            if (timer !== null) clearTimeout(timer)
            stream.removeEventListener('revision', onRevision)
            stream.close()
          }
        } catch {
          return undefined
        }
      }, [load])

      return { state, error, loading, refresh: load, limit, setLimit }
    }

    /** A 1 s clock, only while something is running. */
    function useTicker(active) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [active])
      return now
    }

    /** localStorage that never throws (the harness has no storage at all). */
    function readStored(key, fallback) {
      try {
        if (typeof localStorage === 'undefined' || localStorage === null) return fallback
        const raw = localStorage.getItem(key)
        return raw === null ? fallback : JSON.parse(raw)
      } catch {
        return fallback
      }
    }

    function writeStored(key, value) {
      try {
        if (typeof localStorage === 'undefined' || localStorage === null) return
        localStorage.setItem(key, JSON.stringify(value))
      } catch {
        // Storage denied: the panel simply forgets between sessions.
      }
    }

    /** POST a JSON body and unwrap `{ok, value}`. */
    async function postJson(path, payload) {
      const response = await fetch(`${API}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload ?? {}),
      })
      let body = null
      try {
        body = await response.json()
      } catch {
        body = null
      }
      if (body === null || body === undefined) throw new Error(`the host answered ${response.status}`)
      if (body.ok !== true) throw new Error(body.error ?? `the host refused the request (${response.status})`)
      return body.value
    }

    // -------------------------------------------------------------- composer

    const INTENTS = ['auto', 'web', 'code', 'paper', 'news', 'entity']
    const FETCH_MODES = ['read', 'scan', 'deep']

    function Composer({ preset, onSubmitted }) {
      const [mode, setMode] = useState('search')
      const [text, setText] = useState('')
      const [maxResults, setMaxResults] = useState('8')
      const [intent, setIntent] = useState('auto')
      const [fetchMode, setFetchMode] = useState('read')
      const [maxChars, setMaxChars] = useState('')
      const [busy, setBusy] = useState(false)
      const [failure, setFailure] = useState(null)

      const presetTick = preset === undefined || preset === null ? 0 : preset.tick
      useEffect(() => {
        if (preset === undefined || preset === null) return
        setMode(preset.mode === 'fetch' ? 'fetch' : 'search')
        setText(preset.text)
      }, [presetTick])

      const submit = useCallback(async () => {
        const value = text.trim()
        if (value.length === 0 || busy) return
        setBusy(true)
        setFailure(null)
        try {
          if (mode === 'search') {
            await postJson('/run', {
              mode: 'search',
              query: value,
              maxResults: Number(maxResults) || 8,
              intent: intent === 'auto' ? undefined : intent,
            })
          } else {
            await postJson('/run', {
              mode: 'fetch',
              urls: value.split(/\s+/).filter((entry) => entry.length > 0),
              fetchMode,
              maxChars: maxChars === '' ? undefined : Number(maxChars),
            })
          }
          setText('')
          if (onSubmitted) onSubmitted()
        } catch (error) {
          setFailure(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }, [text, mode, maxResults, intent, fetchMode, maxChars, busy, onSubmitted])

      const onKeyDown = (event) => {
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          void submit()
        }
      }

      return h(
        'div',
        { style: S.card, className: 'ds-card' },
        h(
          'div',
          { style: S.spread },
          h(
            'div',
            { style: S.seg },
            h(
              'button',
              {
                type: 'button',
                onClick: () => setMode('search'),
                className: 'ds-tab',
                style: { ...S.tab, ...(mode === 'search' ? S.tabOn : null) },
              },
              'search',
            ),
            h(
              'button',
              {
                type: 'button',
                onClick: () => setMode('fetch'),
                className: 'ds-tab',
                style: { ...S.tab, ...(mode === 'fetch' ? S.tabOn : null) },
              },
              'fetch',
            ),
          ),
          h('span', { style: { fontSize: 10.5, color: C.text3 } }, mode === 'search' ? 'Enter runs' : 'Enter runs · space separated'),
        ),
        h('textarea', {
          value: text,
          onChange: (event) => setText(event.target.value),
          onKeyDown,
          rows: mode === 'search' ? 2 : 3,
          placeholder: mode === 'search' ? 'what you are looking for — Enter searches' : 'paste urls, space separated — Enter fetches',
          className: 'ds-input',
          style: { ...S.input, resize: 'vertical', minHeight: mode === 'search' ? 44 : 56, lowerCase: undefined },
        }),
        mode === 'search'
          ? h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 } },
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: C.text3 } },
              'results',
              h(
                'select',
                { value: maxResults, onChange: (event) => setMaxResults(event.target.value), className: 'ds-input', style: S.select },
                ['4', '6', '8', '10', '12'].map((entry) => h('option', { key: entry, value: entry }, entry)),
              ),
            ),
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: C.text3 } },
              'intent',
              h(
                'select',
                { value: intent, onChange: (event) => setIntent(event.target.value), className: 'ds-input', style: S.select },
                INTENTS.map((entry) => h('option', { key: entry, value: entry }, entry)),
              ),
            ),
          )
          : h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 7 } },
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: C.text3 } },
              'mode',
              h(
                'select',
                { value: fetchMode, onChange: (event) => setFetchMode(event.target.value), className: 'ds-input', style: S.select },
                FETCH_MODES.map((entry) => h('option', { key: entry, value: entry }, entry)),
              ),
            ),
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: 3, fontSize: 10.5, color: C.text3 } },
              'max chars',
              h('input', {
                value: maxChars,
                onChange: (event) => setMaxChars(event.target.value.replace(/[^0-9]/g, '')),
                placeholder: 'default',
                inputMode: 'numeric',
                className: 'ds-input',
                style: S.input,
              }),
            ),
          ),
        h(
          'button',
          {
            type: 'button',
            onClick: () => void submit(),
            disabled: busy || text.trim().length === 0,
            className: 'ds-btn ds-btn-primary',
            style: { ...S.button, ...S.primary, ...(busy || text.trim().length === 0 ? S.disabled : null), justifyContent: 'center', padding: '6px 9px' },
          },
          busy ? h(Spinner, { size: 9 }) : null,
          busy ? (mode === 'search' ? 'searching…' : 'fetching…') : mode === 'search' ? 'Run search' : 'Fetch pages',
        ),
        failure === null
          ? null
          : h('div', { className: 'ds-pop', style: { fontSize: 11, color: C.err, wordBreak: 'break-word' } }, failure),
      )
    }

    // ------------------------------------------------------------- run list

    const KIND_FILTERS = [
      { id: 'all', label: 'All' },
      { id: 'search', label: 'Search' },
      { id: 'fetch', label: 'Fetch' },
    ]

    const SORTS = [
      { id: 'newest', label: 'Newest first' },
      { id: 'oldest', label: 'Oldest first' },
      { id: 'slowest', label: 'Slowest first' },
    ]

    function runDetail(run) {
      if (run.kind === 'search') {
        const answered = (run.engines || []).filter((engine) => engine.status === 'ok').length
        return `${run.requested > 0 ? `${run.returned}/${run.requested} results` : `${(run.results || []).length} results`} · ${answered}/${(run.engines || []).length} engines`
      }
      const pages = run.pages || []
      const ok = pages.filter((page) => page.ok).length
      return `${ok}/${pages.length} pages`
    }

    function RunRow({ run, selected, now, onSelect }) {
      const tone = toneOf(run.status)
      const running = run.status === 'running'
      const elapsed = running ? fmtMs(now - (run.startedMs ?? now)) : fmtMs(run.durationMs)
      return h(
        'button',
        {
          type: 'button',
          onClick: () => onSelect(run.id),
          className: 'ds-row',
          title: `${run.id} · ${run.label}`,
          'aria-current': selected ? 'true' : undefined,
          'aria-label': `${run.kind} ${run.label}, ${run.status}, ${elapsed}`,
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: 3,
            width: '100%',
            textAlign: 'left',
            padding: '6px 8px 6px 7px',
            font: 'inherit',
            color: 'inherit',
            cursor: 'pointer',
            borderRadius: 8,
            border: 'none',
            borderLeft: `2px solid ${selected ? C.accent : 'transparent'}`,
            background: selected ? C.layer2 : 'transparent',
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
          h(Dot, { tone, pulse: running }),
          h(
            'span',
            {
              style: {
                flex: 1,
                minWidth: 0,
                fontSize: 12,
                fontWeight: selected ? 600 : 500,
                color: selected ? C.text : C.text2,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              },
            },
            run.label,
          ),
          h('span', { style: { fontSize: 10.5, color: C.text3, fontVariantNumeric: 'tabular-nums', flex: 'none' } }, elapsed),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 5, paddingLeft: 12, minWidth: 0 } },
          h('span', { style: { fontSize: 10, letterSpacing: 0.5, textTransform: 'uppercase', color: C.text3, flex: 'none' } }, run.kind),
          h('span', { style: { fontSize: 10.5, color: C.text3, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, runDetail(run)),
          h(
            'span',
            { style: { marginLeft: 'auto', fontSize: 10.5, color: C.text3, flex: 'none' } },
            running ? fmtClock(run.startedAt) : fmtAge(run.endedAt ?? run.startedAt, now),
          ),
        ),
      )
    }

    function RunList({ runs, total, windowed, onLoadAll, selectedId, now, onSelect, kindFilter, onKind, textFilter, onText, sort, onSort, focusTick, onFocusRequest, loading }) {
      const shown = runs.length
      const groups = []
      for (const run of runs) {
        const label = dayLabel(run.endedAt ?? run.startedAt, now)
        const last = groups[groups.length - 1]
        if (last !== undefined && last.label === label) last.runs.push(run)
        else groups.push({ label, runs: [run] })
      }

      // `80 of 200` says the ledger is longer than the list. Hiding older runs
      // behind a viewport that only holds twenty of them is how a weekly trace
      // reads as "the panel forgot last month".
      const count = windowed > 0 && onLoadAll !== undefined
        ? h(
          'button',
          {
            type: 'button',
            onClick: onLoadAll,
            className: 'ds-btn',
            title: `The ledger keeps ${plural(total, 'run')}; the list reads the newest ${shown}`,
            style: { ...S.ghost, padding: '1px 5px', fontSize: 10.5, color: C.text3, whiteSpace: 'nowrap' },
          },
          `${shown} of ${total} · show all`,
        )
        : h('span', { style: { fontSize: 10.5, color: C.text3, whiteSpace: 'nowrap' } }, shown === total ? plural(total, 'run') : `${shown} of ${total}`)

      return h(
        'div',
        { style: { ...S.card, ...S.cardTight, flex: 1, minHeight: 0 } },
        h(
          'div',
          { style: S.spread },
          h('h3', { style: S.sectionTitle }, 'Runs'),
          count,
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 5 } },
          h(
            'div',
            { style: { ...S.seg, padding: 1 } },
            KIND_FILTERS.map((entry) =>
              h(
                'button',
                {
                  key: entry.id,
                  type: 'button',
                  onClick: () => onKind(entry.id),
                  className: 'ds-tab',
                  style: { ...S.tab, padding: '2px 6px', ...(kindFilter === entry.id ? S.tabOn : null) },
                },
                entry.label,
              ),
            ),
          ),
          h(
            'button',
            {
              type: 'button',
              onClick: () => onSort(),
              className: 'ds-btn',
              title: 'Change the order of this list',
              style: { ...S.button, marginLeft: 'auto', padding: '3px 7px', fontSize: 10.5 },
            },
            SORTS.find((entry) => entry.id === sort)?.label ?? sort,
          ),
        ),
        h('input', {
          key: `filter-${focusTick}`,
          value: textFilter,
          onChange: (event) => onText(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Escape') onText('')
          },
          placeholder: 'Filter runs — press / to focus',
          autoFocus: focusTick > 0,
          className: 'ds-input',
          style: { ...S.input, padding: '4px 8px', fontSize: 11.5 },
        }),
        h(
          'div',
          { className: 'ds-scroll', role: 'group', 'aria-label': 'Recorded runs', style: { display: 'flex', flexDirection: 'column', gap: 2, overflowY: 'auto', minHeight: 0, flex: 1, marginRight: -3, paddingRight: 3 } },
          runs.length === 0
            ? loading
              ? h(SkeletonRows, { count: 6 })
              : h('div', { style: { fontSize: 11.5, color: C.text3, padding: '6px 2px' } }, total === 0 ? 'Nothing recorded yet.' : 'No run matches this filter.')
            : groups.map((group) =>
              h(
                'div',
                { key: group.label, style: { display: 'flex', flexDirection: 'column', gap: 1 } },
                h(
                  'div',
                  {
                    style: {
                      fontSize: 9.5,
                      fontWeight: 650,
                      letterSpacing: 0.8,
                      textTransform: 'uppercase',
                      color: C.text3,
                      padding: '7px 4px 2px',
                    },
                  },
                  group.label,
                ),
                group.runs.map((run) => h(RunRow, { key: run.id, run, selected: run.id === selectedId, now, onSelect })),
              ),
            ),
        ),
        loading && total === 0 ? h('div', { style: { fontSize: 11, color: C.text3 } }, 'reading the ledger…') : null,
        onFocusRequest === undefined
          ? null
          : h(
            'div',
            { style: { fontSize: 10, color: C.text3, display: 'flex', gap: 8, flexWrap: 'wrap' } },
            h('span', null, h('kbd', { style: { fontFamily: C.mono } }, '/'), ' filter'),
            h('span', null, h('kbd', { style: { fontFamily: C.mono } }, '↑↓'), ' select'),
            h('span', null, h('kbd', { style: { fontFamily: C.mono } }, 'r'), ' refresh'),
            h('span', null, h('kbd', { style: { fontFamily: C.mono } }, 'u'), ' runtime'),
          ),
      )
    }

    // ------------------------------------------------------------- search view

    function TimingPanel({ run, engineFilter, onEngine }) {
      const [showIdle, setShowIdle] = useState(false)
      const engines = run.engines || []
      const asked = engines.filter((engine) => engine.status !== 'not-asked')
      const idle = engines.filter((engine) => engine.status === 'not-asked')
      // An engine nobody consulted did not fail: it was not needed. Drawing it
      // with a red chip and an empty bar reads as a batch of failures, so the
      // roster hides it until asked for.
      const rows = showIdle ? engines : asked
      const maxMs = engines.reduce((top, engine) => Math.max(top, Number(engine.ms) || 0), 0)
      const serial = engines.reduce((sum, engine) => sum + (Number(engine.ms) || 0), 0)
      const overhead = Number(run.overheadMs) || 0
      const internal = Number(run.internalMs) || 0
      const stages = run.stages || []

      return h(
        'div',
        { style: S.card },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' } },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
            h('span', { style: { fontSize: 22, fontWeight: 650, fontVariantNumeric: 'tabular-nums', lineHeight: 1.15 } }, fmtMs(run.durationMs)),
            h('span', { style: { fontSize: 10, letterSpacing: 0.5, textTransform: 'uppercase', color: C.text3 } }, 'wall clock'),
          ),
          h(Chip, { tone: 'muted', title: 'milliseconds donsetch spent inside its own pipeline (meta.elapsed_ms)' }, `internal ${fmtMs(internal)}`),
          h(Chip, { tone: 'muted', title: 'process start, JSON shaping and host overhead' }, `overhead ${fmtMs(overhead)}`),
          run.setup === undefined ? null : h(Chip, { tone: 'muted', title: `runtime ${run.setup.version} · ${run.setup.source}` }, `setup ${fmtMs(run.setup.ms)}`),
          h(Chip, { tone: 'muted', title: 'sum of every engine latency — they run in parallel, so this is not the wall clock' }, `serial ${fmtMs(serial)}`),
        ),
        engines.length === 0
          ? h('div', { style: { fontSize: 11.5, color: C.text3 } }, 'No engine trace was recorded for this run.')
          : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 1 } },
            rows.map((engine) => {
              const idleRow = engine.status === 'not-asked'
              const tone = toneOf(engine.status)
              return h(
                'button',
                {
                  key: engine.engine,
                  type: 'button',
                  onClick: onEngine === undefined || idleRow ? undefined : () => onEngine(engine.engine),
                  title: idleRow
                    ? `${engine.engine} was not consulted for this query`
                    : onEngine === undefined
                      ? `${engine.engine} · ${engine.status}`
                      : `Show only the results ${engine.engine} returned`,
                  className: onEngine === undefined || idleRow ? undefined : 'ds-row',
                  style: {
                    display: 'grid',
                    gridTemplateColumns: '88px 96px 1fr 84px',
                    alignItems: 'center',
                    gap: 8,
                    minWidth: 0,
                    padding: '2px 4px',
                    margin: '0 -4px',
                    font: 'inherit',
                    textAlign: 'left',
                    color: 'inherit',
                    background: engineFilter === engine.engine ? C.layer2 : 'transparent',
                    border: 'none',
                    borderRadius: 7,
                    cursor: onEngine === undefined || idleRow ? 'default' : 'pointer',
                    opacity: idleRow ? 0.62 : 1,
                  },
                },
                h(
                  'span',
                  {
                    style: {
                      fontSize: 11.5,
                      fontWeight: engineFilter === engine.engine ? 650 : 500,
                      color: engineFilter === engine.engine ? C.text : C.text2,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    },
                  },
                  engine.engine,
                ),
                h('span', null, h(Chip, { tone: idleRow ? 'muted' : tone }, engine.status)),
                idleRow
                  ? h('div')
                  : h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                    h(
                      'div',
                      { style: { ...S.barTrack, flex: 1 } },
                      h('div', {
                        className: 'ds-bar ds-bar-grow',
                        style: {
                          ...S.barFill,
                          width: `${Math.max(1.5, ratio(engine.ms, maxMs) * 100)}%`,
                          background: toneColor(tone),
                          opacity: tone === 'ok' && engine.hits === 0 ? 0.4 : 1,
                        },
                      }),
                    ),
                  ),
                h(
                  'span',
                  { style: { fontSize: 10.5, color: C.text3, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
                  idleRow ? 'not asked' : `${fmtMs(engine.ms)} · ${plural(engine.hits, 'hit')}`,
                ),
              )
            }),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8, paddingTop: 2, flexWrap: 'wrap' } },
              h(
                'span',
                { style: { fontSize: 10, color: C.text3 } },
                `bar scale 0 – ${fmtMs(maxMs)} · engines run in parallel${onEngine === undefined ? '' : ' · click one to filter the results'}`,
              ),
              idle.length === 0
                ? null
                : h(
                  'button',
                  {
                    type: 'button',
                    className: 'ds-btn',
                    onClick: () => setShowIdle((value) => !value),
                    'aria-expanded': showIdle ? 'true' : 'false',
                    title: showIdle ? 'Hide the engines this query did not consult' : 'Show the engines this query did not consult',
                    style: { ...S.ghost, padding: '1px 7px', fontSize: 10, marginLeft: 'auto' },
                  },
                  showIdle ? `hide ${idle.length} not asked` : `+${idle.length} not asked`,
                ),
            ),
          ),
        stages.length === 0
          ? null
          : h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap', paddingTop: 2 } },
            h('span', { style: { fontSize: 10, letterSpacing: 0.5, textTransform: 'uppercase', color: C.text3 } }, 'after the engines'),
            stages.map((stage) => h(Chip, { key: stage.name, tone: 'muted' }, `${stage.name} ${fmtMs(stage.ms)}`)),
          ),
      )
    }

    function ResultCard({ result, index, highlight }) {
      const engines = result.engines || []
      return h(
        'div',
        {
          className: 'ds-card ds-enter',
          style: {
            ...S.card,
            ...S.cardTight,
            gap: 6,
            position: 'relative',
            animationDelay: `${Math.min(index, 8) * 22}ms`,
            borderColor: highlight === true ? 'rgba(106,166,255,0.34)' : C.borderSoft,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 } },
          h('span', { style: { fontSize: 10.5, color: C.text3, fontVariantNumeric: 'tabular-nums', flex: 'none' } }, String(result.rank).padStart(2, '0')),
          h(
            'a',
            {
              href: result.url,
              target: '_blank',
              rel: 'noreferrer noopener',
              className: 'ds-link',
              style: { ...S.link, fontSize: 12.5, fontWeight: 600, flex: 1, minWidth: 0 },
            },
            result.title.length > 0 ? result.title : result.url,
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', paddingLeft: 22 } },
          h('span', { style: { fontFamily: C.mono, fontSize: 10.5, color: C.text3 } }, result.domain),
          h('span', { style: { marginLeft: 'auto', display: 'inline-flex', gap: 4, flexWrap: 'wrap' } },
            h(Chip, { tone: 'muted', title: 'donsetch relevance score' }, `score ${Number(result.score).toFixed(2)}`),
            result.consensus > 1
              ? h(Chip, { tone: 'ok', title: 'how many engines returned this url' }, `corroborated ×${result.consensus}`)
              : h(Chip, { tone: 'warn', title: 'only one engine returned this url' }, 'single source'),
            engines.map((engine) => h(Chip, { key: engine, tone: 'accent' }, engine)),
          ),
        ),
        result.snippet.length === 0
          ? null
          : h(
            'div',
            {
              style: {
                fontSize: 11.5,
                color: C.text2,
                paddingLeft: 22,
                display: '-webkit-box',
                WebkitLineClamp: 3,
                WebkitBoxOrient: 'vertical',
                overflow: 'hidden',
              },
            },
            result.snippet,
          ),
      )
    }

    function SearchDetail({ run, onReRun }) {
      const [engineFilter, setEngineFilter] = useState(null)
      const [corroboratedOnly, setCorroboratedOnly] = useState(false)
      const [showMarkdown, setShowMarkdown] = useState(false)
      const results = run.results || []
      const engines = run.engines || []
      const okEngines = engines.filter((engine) => engine.status === 'ok').length
      const blocked = engines.filter((engine) => String(engine.status).startsWith('blocked')).length
      const corroborated = results.filter((result) => result.consensus > 1).length
      let visible = results
      if (engineFilter !== null) visible = visible.filter((result) => (result.engines || []).includes(engineFilter))
      if (corroboratedOnly) visible = visible.filter((result) => result.consensus > 1)
      const running = run.status === 'running'

      const toggleEngine = (name) => {
        setEngineFilter((current) => (current === name ? null : name))
      }

      return h(
        'div',
        { className: 'ds-enter', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h(
          'div',
          { style: S.card },
          h(
            'div',
            { style: S.spread },
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
              h('h2', { style: { ...S.title, fontSize: 14, wordBreak: 'break-word' } }, run.label),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
                h(Chip, { tone: toneOf(run.status) }, run.status),
                run.intent === undefined ? null : h(Chip, { tone: 'muted' }, run.intent),
                run.cached === true ? h(Chip, { tone: 'accent', title: 'served from the donsetch result cache' }, 'cached') : null,
                run.degraded === true
                  ? h(Chip, { tone: 'warn', title: 'fewer results than requested, or an engine failed' }, `degraded · ${run.returned}/${run.requested}`)
                  : null,
                run.weak === true ? h(Chip, { tone: 'warn', title: 'donsetch flagged the result set as weak' }, 'weak') : null,
                run.instant === true ? h(Chip, { tone: 'muted' }, 'instant') : null,
                // "ui" is every run the panel started, which is most of them; the
                // chip only earns its space when something else started the run.
                run.source === undefined || run.source === null || run.source === 'ui'
                  ? null
                  : h(Chip, { tone: 'muted', title: 'who started this run' }, run.source),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' } },
              h(CopyButton, { text: run.input?.query ?? run.label, label: 'Query' }),
              onReRun === undefined ? null : h(Button, { onClick: () => onReRun(run), title: 'Run this query again' }, h(Icon, { name: 'refresh' }), 'Re-run'),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', rowGap: 8 } },
            h(Stat, { label: 'results', value: fmtInt(results.length) }),
            h(Stat, { label: 'engines ok', value: `${okEngines}/${engines.length}` }),
            h(Stat, { label: 'corroborated', value: fmtInt(corroborated), tone: corroborated > 0 ? 'ok' : undefined }),
            h(Stat, { label: 'blocked', value: fmtInt(blocked), tone: blocked > 0 ? 'warn' : undefined }),
            h(Stat, { label: 'run time', value: fmtMs(run.durationMs) }),
            h('span', { style: { marginLeft: 'auto', fontSize: 10.5, color: C.text3, textAlign: 'right' } }, `${fmtClock(run.startedAt)} · ${run.id}`),
          ),
        ),
        running
          ? h(
            'div',
            { style: { ...S.card, ...S.cardTight, flexDirection: 'row', alignItems: 'center', gap: 8, borderColor: 'rgba(106,166,255,0.3)' } },
            h(Spinner),
            h('span', { style: { fontSize: 11.5, color: C.text2 } }, 'searching — the ledger updates when the process exits'),
          )
          : null,
        run.error === undefined || run.error === null || run.error === ''
          ? null
          : h(
            'div',
            { style: { ...S.card, ...S.cardTight, borderColor: 'rgba(242,101,95,0.34)', gap: 4 } },
            h('span', { style: { fontSize: 10.5, letterSpacing: 0.6, textTransform: 'uppercase', color: C.err, fontWeight: 650 } }, 'error'),
            h('div', { style: { fontSize: 11.5, color: C.text2, wordBreak: 'break-word' } }, run.error),
          ),
        h(TimingPanel, { run, engineFilter, onEngine: toggleEngine }),
        h(
          Section,
          {
            title: `Results — ${visible.length}${visible.length === results.length ? '' : ` of ${results.length}`}`,
            aside: results.length === 0 ? null : `${fmtInt(run.requested || results.length)} requested`,
          },
          visible.length === results.length && corroborated === 0
            ? null
            : h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
              engineFilter === null
                ? null
                : h(
                  'button',
                  { type: 'button', onClick: () => setEngineFilter(null), className: 'ds-btn', style: S.ghost, title: 'Clear the engine filter' },
                  h(Chip, { tone: 'accent' }, `${engineFilter} ×`),
                ),
              h(
                'button',
                { type: 'button', onClick: () => setCorroboratedOnly((value) => !value), className: 'ds-btn', style: S.ghost },
                h(Chip, { tone: corroboratedOnly ? 'ok' : 'muted' }, `corroborated only${corroboratedOnly ? ' ✓' : ''}`),
              ),
            ),
          results.length === 0
            ? h('div', { style: { fontSize: 11.5, color: C.text3 } }, run.status === 'running' ? 'Waiting for the first results…' : 'This search returned no results.')
            : visible.length === 0
              ? h('div', { style: { fontSize: 11.5, color: C.text3 } }, 'No result matches the current filter.')
              : visible.map((result, index) =>
                h(ResultCard, { key: `${result.rank}-${result.url}`, result, index, highlight: (result.engines || []).length > 1 }),
              ),
        ),
        (run.notes || []).length === 0
          ? null
          : h(
            'div',
            { style: { ...S.card, ...S.cardTight, gap: 3 } },
            h('h3', { style: S.sectionTitle }, 'Notes'),
            (run.notes || []).map((note, index) =>
              h(
                'div',
                { key: `${index}-${note}`, style: { fontSize: 11.5, color: C.text2, display: 'flex', gap: 6 } },
                h('span', { style: { color: C.text3 } }, '—'),
                h('span', { style: { minWidth: 0, wordBreak: 'break-word' } }, note),
              ),
            ),
          ),
        h(
          Section,
          {
            title: 'What the search returned',
            aside: h(CopyButton, { text: run.content ?? '', label: 'Markdown' }),
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h(Button, { onClick: () => setShowMarkdown((value) => !value), style: { padding: '3px 8px', fontSize: 11 } }, showMarkdown ? 'Hide markdown' : 'Show markdown'),
            h(
              'span',
              { style: { fontSize: 11, color: C.text3 } },
              `donsetch returned ${fmtInt(run.contentChars ?? 0)} characters of markdown${run.contentClipped === true ? ' (clipped for the ledger)' : ''}, delivered to the agent as structured results.`,
            ),
          ),
          showMarkdown
            ? h('pre', { className: 'ds-fade', style: { ...S.pre, maxHeight: 420, overflowY: 'auto' } }, clip(run.content ?? '', CONTENT_PREVIEW))
            : null,
          run.contentClipped === true && showMarkdown
            ? h('span', { style: { fontSize: 10.5, color: C.text3 } }, `previewing ${fmtInt(Math.min(CONTENT_PREVIEW, (run.content ?? '').length))} of ${fmtInt(run.contentChars ?? 0)} characters`)
            : null,
        ),
        h(RunFooter, { run }),
      )
    }

    // -------------------------------------------------------------- fetch view

    function PageCard({ page, index }) {
      const [expanded, setExpanded] = useState(false)
      const text = page.content ?? ''
      const visible = expanded ? text : clip(text, CONTENT_PREVIEW)
      const steps = page.escalation || []
      const problem = [page.code, page.errorKind, page.fetchError, page.nextAction].filter((entry) => entry !== undefined && entry !== null && entry !== '').join(' · ')

      return h(
        'div',
        {
          className: 'ds-card ds-enter',
          style: {
            ...S.card,
            ...S.cardTight,
            gap: 8,
            borderColor: page.ok ? C.borderSoft : 'rgba(242,101,95,0.34)',
            animationDelay: `${Math.min(index, 8) * 22}ms`,
          },
        },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', gap: 8, minWidth: 0 } },
          h('span', { style: { fontSize: 10.5, color: C.text3, fontVariantNumeric: 'tabular-nums', flex: 'none' } }, String(index + 1).padStart(2, '0')),
          h(
            'a',
            { href: page.url, target: '_blank', rel: 'noreferrer noopener', className: 'ds-link', style: { ...S.link, fontSize: 12, fontWeight: 600, flex: 1, minWidth: 0 } },
            page.url,
          ),
          h('span', { style: { marginLeft: 'auto', display: 'inline-flex', gap: 4, flex: 'none' } },
            h(Chip, { tone: page.ok ? 'ok' : 'err' }, page.ok ? 'extracted' : 'failed'),
            page.contentKind === undefined ? null : h(Chip, { tone: 'muted' }, page.contentKind),
            h(CopyButton, { text: page.url, label: 'URL' }),
          ),
        ),
        // A failed page has no chars, words, language or completeness to report:
        // printing `0 chars`, `partial` and `—` beside a 404 dresses a miss as a
        // half-success and buries the one line that says what actually happened.
        page.ok !== true
          ? null
          : h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap', rowGap: 6 } },
            h(Stat, { label: 'chars', value: fmtInt(page.chars) }),
            h(Stat, { label: 'words', value: fmtInt(page.words) }),
            h(Stat, { label: 'complete', value: page.complete ? 'yes' : 'partial', tone: page.complete ? 'ok' : 'warn' }),
            h(Stat, { label: 'lang', value: page.lang ?? '—' }),
            // An em dash in a stat slot reads as a value that failed to load; when
            // no HTTP code was recorded the row simply has one fewer stat.
            page.status === undefined || page.status === null ? null : h(Stat, { label: 'http', value: String(page.status) }),
            page.readStatus === undefined ? null : h(Stat, { label: 'read', value: page.readStatus }),
          ),
        steps.length === 0
          ? null
          : h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 10, letterSpacing: 0.5, textTransform: 'uppercase', color: C.text3 } }, 'route'),
            steps.map((step, stepIndex) =>
              h(Chip, { key: `${stepIndex}-${step.tier}`, tone: step.outcome === 'ok' ? 'ok' : 'muted', title: `${fmtMs(step.ms)}` },
                `${step.action || step.tier}${step.outcome === '' ? '' : ` ${step.outcome}`}`),
            ),
          ),
        problem === '' ? null : h('div', { style: { fontSize: 11, color: page.ok ? C.text3 : C.err, wordBreak: 'break-word' } }, problem),
        text.length === 0
          ? null
          : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 8 } },
              h(Button, { onClick: () => setExpanded((value) => !value), style: { padding: '2px 7px', fontSize: 10.5 } }, expanded ? 'Collapse' : 'Expand'),
              h(
                'span',
                { style: { fontSize: 10.5, color: C.text3, fontVariantNumeric: 'tabular-nums' } },
                expanded ? `all ${fmtInt(text.length)} chars` : `${fmtInt(visible.length)} of ${fmtInt(text.length)} chars`,
              ),
              h('span', { style: { marginLeft: 'auto' } }, h(CopyButton, { text, label: 'Markdown' })),
            ),
            h('pre', { style: { ...S.pre, maxHeight: expanded ? 420 : 190, overflowY: 'auto' } }, visible),
          ),
      )
    }

    function FetchDetail({ run, onReRun }) {
      const pages = run.pages || []
      const okPages = pages.filter((page) => page.ok)
      const chars = okPages.reduce((sum, page) => sum + (page.chars || 0), 0)
      const words = okPages.reduce((sum, page) => sum + (page.words || 0), 0)
      const running = run.status === 'running'
      const allText = pages.map((page) => page.content).filter(Boolean).join('\n\n---\n\n')
      const urls = run.input?.urls ?? pages.map((page) => page.url)

      return h(
        'div',
        { className: 'ds-enter', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
        h(
          'div',
          { style: S.card },
          h(
            'div',
            { style: S.spread },
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 } },
              h('h2', { style: { ...S.title, fontSize: 14, wordBreak: 'break-word' } }, run.label),
              h(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' } },
                h(Chip, { tone: toneOf(run.status) }, run.status),
                run.input?.mode === undefined ? null : h(Chip, { tone: 'muted' }, `mode ${run.input.mode}`),
                run.input?.maxChars === undefined || run.input?.maxChars === null ? null : h(Chip, { tone: 'muted' }, `max ${fmtInt(run.input.maxChars)} chars`),
                run.input?.toc === true ? h(Chip, { tone: 'muted' }, 'toc') : null,
                run.input?.links === true ? h(Chip, { tone: 'muted' }, 'links') : null,
                h(Chip, { tone: 'muted', title: 'who started this run' }, run.source ?? 'ui'),
              ),
            ),
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' } },
              h(CopyButton, { text: urls.join('\n'), label: 'URLs' }),
              h(CopyButton, { text: allText, label: 'All text' }),
              onReRun === undefined ? null : h(Button, { onClick: () => onReRun(run), title: 'Fetch these urls again' }, h(Icon, { name: 'refresh' }), 'Re-run'),
            ),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', rowGap: 8 } },
            h(Stat, { label: 'pages ok', value: `${okPages.length}/${pages.length}`, tone: pages.length > 0 && okPages.length === pages.length ? 'ok' : undefined }),
            h(Stat, { label: 'chars', value: fmtInt(chars) }),
            h(Stat, { label: 'words', value: fmtInt(words) }),
            h(Stat, { label: 'run time', value: fmtMs(run.durationMs) }),
            h('span', { style: { marginLeft: 'auto', fontSize: 10.5, color: C.text3, textAlign: 'right' } }, `${fmtClock(run.startedAt)} · ${run.id}`),
          ),
        ),
        running
          ? h(
            'div',
            { style: { ...S.card, ...S.cardTight, flexDirection: 'row', alignItems: 'center', gap: 8, borderColor: 'rgba(106,166,255,0.3)' } },
            h(Spinner),
            h('span', { style: { fontSize: 11.5, color: C.text2 } }, 'fetching — the ledger updates when the process exits'),
          )
          : null,
        run.error === undefined || run.error === null || run.error === ''
          ? null
          : h(
            'div',
            { style: { ...S.card, ...S.cardTight, borderColor: 'rgba(242,101,95,0.34)', gap: 4 } },
            h('span', { style: { fontSize: 10.5, letterSpacing: 0.6, textTransform: 'uppercase', color: C.err, fontWeight: 650 } }, 'error'),
            h('div', { style: { fontSize: 11.5, color: C.text2, wordBreak: 'break-word' } }, run.error),
          ),
        h(
          Section,
          {
            title: 'Timing',
            aside: `${plural(pages.length, 'url')} in one process`,
          },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h(Chip, { tone: 'muted', title: 'process start, JSON shaping and host overhead' }, `overhead ${fmtMs(run.overheadMs ?? 0)}`),
            run.exitCode === null || run.exitCode === undefined ? null : h(Chip, { tone: 'muted' }, `exit ${run.exitCode}`),
            run.setup === undefined ? null : h(Chip, { tone: 'muted' }, `setup ${fmtMs(run.setup.ms)}`),
            run.timedOut === true ? h(Chip, { tone: 'err' }, 'timed out') : null,
            h(Stat, { label: 'wall clock', value: fmtMs(run.durationMs) }),
          ),
        ),
        h(
          Section,
          { title: `Pages — ${pages.length}`, aside: fmtInt(chars) === '0' ? undefined : `${fmtInt(chars)} chars` },
          pages.length === 0
            ? h('div', { style: { fontSize: 11.5, color: C.text3 } }, running ? 'Waiting for the first page…' : 'No page was extracted.')
            : pages.map((page, index) => h(PageCard, { key: `${index}-${page.url}`, page, index })),
        ),
        (run.notes || []).length === 0
          ? null
          : h(
            'div',
            { style: { ...S.card, ...S.cardTight, gap: 3 } },
            h('h3', { style: S.sectionTitle }, 'Notes'),
            (run.notes || []).map((note, index) =>
              h(
                'div',
                { key: `${index}-${note}`, style: { fontSize: 11.5, color: C.text2, display: 'flex', gap: 6 } },
                h('span', { style: { color: C.text3 } }, '—'),
                h('span', { style: { minWidth: 0, wordBreak: 'break-word' } }, note),
              ),
            ),
          ),
        h(RunFooter, { run }),
      )
    }

    function RunFooter({ run }) {
      const [showStderr, setShowStderr] = useState(false)
      const stderr = run.stderr || []
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 2 } },
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', fontSize: 10.5, color: C.text3, fontFamily: C.mono } },
          h('span', null, run.id),
          h('span', null, `exit ${run.exitCode === null || run.exitCode === undefined ? '—' : run.exitCode}`),
          run.runtimeVersion === undefined || run.runtimeVersion === null
            ? null
            : h('span', { title: 'the donsetch binary that produced this trace' }, `runtime ${run.runtimeVersion}`),
          h('span', null, `started ${fmtClock(run.startedAt)}`),
          h('span', null, `ended ${run.endedAt === null || run.endedAt === undefined ? '—' : fmtClock(run.endedAt)}`),
          run.timedOut === true ? h('span', { style: { color: C.err } }, 'timed out') : null,
          stderr.length === 0
            ? null
            : h(
              'button',
              {
                type: 'button',
                onClick: () => setShowStderr((value) => !value),
                className: 'ds-btn',
                style: { ...S.ghost, marginLeft: 'auto', fontFamily: 'inherit', fontSize: 10.5 },
              },
              showStderr ? 'Hide stderr' : `Show stderr (${stderr.length})`,
            ),
        ),
        showStderr && stderr.length > 0 ? h('pre', { className: 'ds-fade', style: { ...S.pre, maxHeight: 220, overflowY: 'auto' } }, stderr.join('\n')) : null,
      )
    }

    // ---------------------------------------------------------------- update

    /** Everything that answers "is my donsetch current?", collapsed to one pill. */
    /**
     * One pill for "which donsetch is running". It used to be two chips — the
     * raw `--version` banner and "runtime <v> · <source>" — which said the same
     * version twice in different words and printed the binary's banner casing
     * ("DonSeTch") at the reader. The banner stays in the tooltip, where a
     * machine string belongs; the pill shows the version, where it came from,
     * and turns into a warning when the binary on PATH disagrees with the
     * runtime in use, because then the trace's version is ambiguous.
     */
    function RuntimePill({ probe, runtime, setup, probeTone, onOpen }) {
      const banner = probe !== undefined && probe !== null && probe.ok ? String(probe.version ?? '') : ''
      const match = banner === '' ? null : /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(banner)
      const binaryVersion = match === null ? null : match[1]
      const live = runtime?.version ?? binaryVersion
      const source = runtime?.source
      const disagree = binaryVersion !== null && live !== null && binaryVersion !== live
      const path = probe?.path ?? runtime?.binary ?? 'donsetch'

      let tone = probeTone
      let body = null
      let title = [banner === '' ? 'donsetch --version' : banner, path].filter(Boolean).join('\n')

      if (setup !== undefined && setup !== null && setup.phase === 'download') {
        body = h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, h(Spinner, { size: 8 }), 'downloading runtime')
        title = 'the first run downloads the runtime archive'
      } else if (setup !== undefined && setup !== null && setup.phase === 'extract') {
        body = h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, h(Spinner, { size: 8 }), 'extracting runtime')
      } else if (probe !== undefined && probe !== null && !probe.ok) {
        tone = 'err'
        body = 'binary failed'
        title = probe.error ?? 'donsetch --version did not answer'
      } else if (live === null || live === undefined) {
        tone = source === 'download-needed' ? 'muted' : tone
        body = source === 'download-needed' ? 'downloads on first use' : 'channel unknown'
      } else if (disagree) {
        tone = 'warn'
        body = `donsetch ${live} · binary ${binaryVersion}`
        title = `${title}\nthe donsetch on PATH reports ${binaryVersion} while this session runs ${live}`
      } else {
        body = `donsetch ${live}${source === undefined ? '' : ` · ${source}`}`
      }

      return h(
        'button',
        { type: 'button', onClick: onOpen, title, className: 'ds-btn', style: S.ghost, 'aria-label': `runtime ${live ?? 'unknown'} — show the runtime and updater` },
        h(Chip, { tone }, body),
      )
    }

    function UpdatePill({ update, onOpen }) {
      if (update === undefined || update === null) return null
      const state = update.state ?? {}
      const installed = update.current
      let tone = 'muted'
      let label = 'check for updates'
      let body = h('span', null, label)
      let title = 'donsetch runtime and upstream releases'

      if (update.versionError !== undefined && update.versionError !== null) {
        tone = 'warn'
        label = 'version error'
        body = h('span', null, label)
        title = String(update.versionError)
      } else if (state.phase === 'checking') {
        tone = 'accent'
        label = 'checking for updates'
        body = h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, h(Spinner, { size: 8 }), label)
        title = 'asking github for the newest donsetch release'
      } else if (state.phase === 'installing') {
        const progress = state.progress ?? {}
        const received = Number(progress.received) || 0
        const total = Number(progress.total) || 0
        tone = 'accent'
        label = `installing ${state.version}`
        body = h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } }, h(Spinner, { size: 8 }), total > 0 ? `${label} · ${pct(received, total)}` : label)
        title = total > 0 ? `${fmtBytes(received)} of ${fmtBytes(total)}` : 'downloading the runtime'
      } else if (state.phase === 'failed') {
        tone = 'err'
        label = `install failed`
        body = h('span', null, label)
        title = state.error ?? 'the install failed'
      } else if (update.upToDate === false) {
        tone = 'accent'
        label = `v${update.latest} available`
        body = h(
          'span',
          { style: { display: 'inline-flex', alignItems: 'center', gap: 5 } },
          h(Dot, { tone: 'accent', pulse: true }),
          label,
        )
        title = `installed v${installed} · newest upstream v${update.latest} — click to install`
      } else if (update.upToDate === true) {
        tone = 'muted'
        label = `v${installed} up to date`
        body = h('span', null, label)
        title = `installed v${installed} is the newest release${update.checkedAt === undefined ? '' : ` (checked ${fmtAge(update.checkedAt, Date.now())})`}`
      } else if (state.error !== undefined && state.error !== null) {
        tone = 'warn'
        label = 'update check failed'
        body = h('span', null, label)
        title = state.error
      }

      return h(
        'button',
        {
          type: 'button',
          onClick: onOpen,
          title,
          className: 'ds-btn',
          style: S.ghost,
          'aria-label': title,
        },
        h(Chip, { tone }, body),
      )
    }

    const PHASE_LABEL = {
      download: 'downloading the archive',
      verify: 'verifying the digest',
      extract: 'extracting the runtime',
      ready: 'ready',
      cached: 'already on disk',
      failed: 'failed',
    }

    function RuntimePanel({ update, onCheck, onInstall, onClose, busy, running }) {
      const [showNotes, setShowNotes] = useState(false)
      const state = update.state ?? {}
      const release = update.release
      const installed = update.installed ?? []
      const installing = state.phase === 'installing'
      const checking = state.phase === 'checking'
      const progress = state.progress ?? {}
      const received = Number(progress.received) || 0
      const total = Number(progress.total) || 0
      const notes = typeof release?.notes === 'string' ? release.notes : ''

      return h(
        'div',
        { className: 'ds-card ds-enter', style: { ...S.card, gap: 10 } },
        h(
          'div',
          { style: S.spread },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
            h('h3', { style: S.sectionTitle }, 'Runtime & updates'),
            update.upToDate === false ? h(Chip, { tone: 'accent' }, `v${update.latest} available`) : null,
            update.upToDate === true ? h(Chip, { tone: 'ok' }, 'up to date') : null,
            update.versionError ? h(Chip, { tone: 'warn' }, 'version error') : null,
          ),
          h('button', { type: 'button', onClick: onClose, className: 'ds-btn', style: { ...S.ghost, fontSize: 14, lineHeight: 1 }, title: 'Close' }, '×'),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 18, flexWrap: 'wrap', rowGap: 8 } },
          h(Stat, { label: 'in use', value: `v${update.current}` }),
          h(Stat, { label: 'newest', value: update.latest === undefined ? '—' : `v${update.latest}` }),
          h(Stat, { label: 'installed', value: fmtInt(installed.length) }),
          h(Stat, { label: 'platform', value: update.platform?.target ?? '—' }),
          h(Stat,
            {
              label: 'last check',
              value: update.checkedAt === undefined ? 'never' : fmtAge(update.checkedAt, Date.now()),
            }),
        ),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
          h(Button, { onClick: onCheck, disabled: busy || installing || checking, title: 'Ask GitHub for the newest release' }, checking ? h(Spinner, { size: 9 }) : null, checking ? 'Checking…' : 'Check now'),
          release === undefined || update.upToDate === true
            ? null
            : h(
              Button,
              {
                primary: true,
                onClick: () => onInstall(release.version),
                disabled: busy || installing || checking || running === true,
                title: running === true
                  ? 'a run is in flight — switching the runtime waits for it'
                  : `Download and install donsetch ${release.version}`,
              },
              installing ? h(Spinner, { size: 9 }) : null,
              installing ? `Installing v${state.version}…` : `Install v${release.version}`,
            ),
          release !== undefined && update.platform?.supported === false
            ? h(Chip, { tone: 'warn' }, 'no asset for this platform')
            : null,
          release !== undefined && release.asset !== undefined && release.asset.published === false
            ? h(Chip, { tone: 'warn' }, 'release has no asset for this target')
            : null,
          release !== undefined && release.asset !== undefined && release.asset.size !== undefined
            ? h(Chip, { tone: 'muted' }, fmtBytes(release.asset.size))
            : null,
          release !== undefined && release.prerelease === true ? h(Chip, { tone: 'warn' }, 'prerelease') : null,
          update.source === undefined ? null : h(Chip, { tone: 'muted', title: 'which upstream source answered' }, update.source),
          update.cached === true ? h(Chip, { tone: 'muted', title: 'the release check came from the host cache' }, 'cached') : null,
        ),
        installing || state.phase === 'verify' || state.phase === 'extract'
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h(Bar, { value: ratio(received, total), indeterminate: total === 0 }),
            h(
              'span',
              { style: { fontSize: 10.5, color: C.text3 } },
              `${PHASE_LABEL[state.phase] ?? state.phase}${total > 0 ? ` · ${fmtBytes(received)} of ${fmtBytes(total)} · ${pct(received, total)}` : ''}`,
            ),
          )
          : null,
        state.phase === 'ready'
          ? h(
            'div',
            { className: 'ds-pop', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } },
            h(Chip, { tone: 'ok' }, `v${state.version} installed`),
            h('span', { style: { fontSize: 11, color: C.text3 } }, `runs now use v${state.version}${state.launched === undefined ? '' : ` · next to v${state.previous}`}`),
          )
          : null,
        state.phase === 'failed'
          ? h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 3 } },
            h('div', { style: { fontSize: 11.5, color: C.err, wordBreak: 'break-word' } }, `v${state.version} did not install: ${state.error ?? 'unknown error'}`),
            h('div', { style: { fontSize: 10.5, color: C.text3 } }, `v${state.previous ?? update.current} is still installed and still in use.`),
          )
          : null,
        state.error !== undefined && state.error !== null && state.phase !== 'failed'
          ? h('div', { style: { fontSize: 11, color: C.warn, wordBreak: 'break-word' } }, String(state.error))
          : null,
        release === undefined
          ? h('div', { style: { fontSize: 11.5, color: C.text3 } }, 'No release has been checked yet — “Check now” asks GitHub for the newest published donsetch tag.')
          : h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 4 } },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { fontSize: 12, fontWeight: 600, color: C.text } }, release.name || `donsetch ${release.version}`),
              h('span', { style: { fontSize: 10.5, color: C.text3 } }, release.publishedAt === undefined ? '' : new Date(release.publishedAt).toLocaleString()),
            ),
            notes === ''
              ? null
              : h(
                'div',
                { style: { fontSize: 11.5, color: C.text2, ...(showNotes ? null : { display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }) } },
                notes,
              ),
            notes.length > 200
              ? h('button', { type: 'button', onClick: () => setShowNotes((value) => !value), className: 'ds-btn', style: { ...S.ghost, fontSize: 10.5, alignSelf: 'flex-start' } }, showNotes ? 'Show less' : 'Show all notes')
              : null,
            release.url === undefined
              ? null
              : h('a', { href: release.url, target: '_blank', rel: 'noreferrer noopener', className: 'ds-link', style: { ...S.link, fontSize: 11 } }, 'release notes on GitHub'),
          ),
        installed.length === 0
          ? h('div', { style: { fontSize: 11.5, color: C.text3 } }, `No cached runtime yet — ${update.current === update.defaultVersion ? 'the bundled build' : 'none'} is serving runs; the first search downloads the pinned archive.`)
          : h(
            Section,
            { title: 'Installed runtimes', gap: 5 },
            installed.map((entry) =>
              h(
                'div',
                { key: entry.version, style: { ...S.spread, padding: '3px 0' } },
                h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } },
                  h(Dot, { tone: entry.version === update.current ? 'ok' : 'muted' }),
                  h('span', { style: { fontFamily: C.mono, fontSize: 11.5, color: entry.version === update.current ? C.text : C.text2 } }, `v${entry.version}`),
                  entry.version === update.current ? h(Chip, { tone: 'ok' }, 'in use') : null,
                  entry.pinned === true ? h(Chip, { tone: 'muted', title: 'installed from the digest pinned in this plugin version' }, 'pinned') : h(Chip, { tone: 'muted' }, 'verified'),
                  h('span', { style: { fontSize: 10.5, color: C.text3 } }, fmtBytes(entry.bytes)),
                  entry.installedAt === undefined ? null : h('span', { style: { fontSize: 10.5, color: C.text3 } }, fmtAge(entry.installedAt, Date.now())),
                ),
                entry.version === update.current
                  ? null
                  : h(
                    Button,
                    { onClick: () => onInstall(entry.version), disabled: busy || installing || running === true, title: running === true ? 'a run is in flight' : `Run v${entry.version} from now on`, style: { padding: '2px 8px', fontSize: 10.5 } },
                    'Use',
                  ),
              ),
            ),
          ),
        update.preferred !== null && update.preferred !== undefined && update.preferred !== update.defaultVersion
          ? h('div', { style: { fontSize: 10.5, color: C.text3 } }, `this install prefers v${update.preferred} over the pinned default v${update.defaultVersion}`)
          : null,
      )
    }

    // ------------------------------------------------------------- shell bits

    function EmptyState({ error, onExample }) {
      return h(
        'div',
        { className: 'ds-enter', style: { ...S.card, gap: 10, padding: '18px 18px' } },
        h('h2', { style: { ...S.title, fontSize: 14 } }, 'No donsetch runs yet'),
        h(
          'div',
          { style: { fontSize: 12, color: C.text2, display: 'flex', flexDirection: 'column', gap: 6 } },
          h('div', null, 'Every search and fetch this plugin performs — from the panel or from the agent tools — lands here with its per-engine trace.'),
          h('div', null, 'Run one from the composer, or ask the agent to search the web: it calls donsetch, and the trace shows up in this list.'),
          h('div', { style: { color: C.text3 } }, 'Nothing here is uploaded; the ledger lives in this DSH profile.'),
        ),
        error === undefined || error === null
          ? null
          : h('div', { style: { fontSize: 11.5, color: C.err, wordBreak: 'break-word' } }, error),
      )
    }

    function Header({ state, error, loading, refresh, update, onUpdate, onClear, onToggleRuntime, showRuntime }) {
      const stats = state?.stats
      const probe = state?.probe
      const runtimeState = state?.runtime
      const setup = state?.setup ?? {}
      const storage = fmtStorage({ maxRuns: state?.storage?.maxRuns, contentCap: state?.storage?.contentCap })
      const ledgerPath = state?.storage?.path
      const ledgerBytes = state?.storage?.bytes
      const running = stats === undefined ? 0 : Math.max(0, (stats.searches ?? 0) - (stats.searchOk ?? 0)) + 0

      const probeTone = probe === undefined || probe === null ? 'muted' : probe.ok ? 'ok' : 'err'

      // The freshest engines first: this is a health strip, not a league table.
      const engines = Array.isArray(stats?.engines) ? stats.engines : []
      const health = engines.slice(0, 5).map((engine) => {
        const runs = Number(engine.runs) || 0
        const ok = Number(engine.ok) || 0
        const blocked = Number(engine.blocked) || 0
        const failed = Number(engine.failed) || 0
        const tone = runs === 0 ? 'muted' : ok === 0 ? (blocked > 0 || failed > 0 ? 'err' : 'warn') : ok / runs >= 0.6 ? 'ok' : 'warn'
        const title = `${engine.engine}: answered ${ok}/${runs}, empty ${Number(engine.empty) || 0}, blocked ${blocked}, failed ${failed}, avg ${fmtMs(engine.avgMs)}`
        return h(
          'span',
          { key: engine.engine, style: { display: 'inline-flex', alignItems: 'center', gap: 3.5 }, title },
          h(Dot, { tone }),
          h('span', null, `${engine.engine} ${ok}/${runs}`),
        )
      })

      return h(
        'div',
        { className: 'ds-header', role: 'banner', style: S.header },
        h(
          'div',
          { style: S.titleRow },
          h('span', { style: S.brand }, h(Icon, { size: 13 })),
          h('div', { style: { display: 'flex', flexDirection: 'column', minWidth: 0 } },
            h('h1', { style: S.title }, 'donsetch studio'),
            h('p', { style: S.subtitle }, 'keyless web search · per-engine traces'),
          ),
          h(
            'div',
            { style: S.headerActions },
            refresh === undefined ? null : h(Button, { onClick: refresh, title: 'Reload the ledger' }, loading ? h(Spinner, { size: 9 }) : h(Icon, { name: 'refresh' }), 'Refresh'),
            onClear === undefined ? null : h(ClearButton, { onClear }),
          ),
        ),
        h(
          'div',
          { style: S.headerMeta },
          h(RuntimePill, { probe, runtime: runtimeState, setup, probeTone, onOpen: onToggleRuntime }),
          h(UpdatePill, { update, onOpen: onToggleRuntime }),
          stats === undefined
            ? null
            : h(Chip, { tone: 'muted' }, `${plural(stats.searches, 'search')} · ${plural(stats.fetches, 'fetch')}${stats.avgSearchMs > 0 ? ` · avg ${fmtMs(stats.avgSearchMs)}` : ''}`),
          storage === null || storage === undefined
            ? null
            : h('span', { style: { fontSize: 10.5, color: C.text3 }, title: ledgerPath === undefined ? undefined : `${ledgerPath} · ${fmtBytes(ledgerBytes)} on disk` }, storage),
          error === undefined || error === null
            ? null
            : h(Chip, { tone: 'err', title: error }, 'ledger unreachable'),
          health.length === 0
            ? null
            : h(
              'span',
              {
                style: { display: 'inline-flex', alignItems: 'center', gap: 9, fontSize: 10.5, color: C.text3, marginLeft: 'auto' },
                'aria-label': 'Engine health across every recorded search',
              },
              health,
            ),
        ),
      )
    }

    /** Two-step clear: the first click arms, the second wipes. */
    function ClearButton({ onClear }) {
      const [armed, setArmed] = useState(false)
      const [busy, setBusy] = useState(false)

      useEffect(() => {
        if (!armed) return undefined
        const timer = setTimeout(() => setArmed(false), 4000)
        return () => clearTimeout(timer)
      }, [armed])

      const onClick = useCallback(async () => {
        if (!armed) {
          setArmed(true)
          return
        }
        setBusy(true)
        try {
          await postJson('/clear', {})
          setArmed(false)
          notify('Ledger cleared')
          if (onClear) onClear()
        } catch {
          setArmed(false)
        } finally {
          setBusy(false)
        }
      }, [armed, onClear])

      return h(
        Button,
        { onClick: () => void onClick(), danger: armed, disabled: busy, title: armed ? 'Click again to delete every recorded run' : 'Clear the run ledger' },
        armed ? 'Confirm clear' : 'Clear',
      )
    }

    // ---------------------------------------------------------------- panel

    function Panel() {
      const { state, error, loading, refresh, limit, setLimit } = useStudio()
      const runs = state?.runs ?? []
      const [selectedId, setSelectedId] = useState(null)
      const [follow, setFollow] = useState(false)
      const [kindFilter, setKindFilter] = useState(() => readStored('donsetch-studio:kind', 'all'))
      const [textFilter, setTextFilter] = useState('')
      const [sort, setSort] = useState(() => readStored('donsetch-studio:sort', 'newest'))
      const [focusTick, setFocusTick] = useState(0)
      const [showRuntime, setShowRuntime] = useState(false)
      const [preset, setPreset] = useState(null)
      const [busy, setBusy] = useState(false)

      const anyRunning = runs.some((run) => run.status === 'running')
      const now = useTicker(anyRunning)

      // Keep a valid selection: the newest run when nothing is chosen yet, and
      // the fresh run right after the composer submitted one.
      useEffect(() => {
        if (runs.length === 0) {
          if (selectedId !== null) setSelectedId(null)
          return
        }
        if (follow) {
          if (runs[0].id !== selectedId) setSelectedId(runs[0].id)
          setFollow(false)
          return
        }
        if (selectedId === null || !runs.some((run) => run.id === selectedId)) {
          setSelectedId(runs[0].id)
        }
      }, [runs, selectedId, follow])

      const filtered = useCallback(() => {
        const needle = textFilter.trim().toLowerCase()
        let list = runs.filter((run) => {
          if (kindFilter !== 'all' && run.kind !== kindFilter) return false
          if (needle.length === 0) return true
          const haystack = `${run.label} ${run.input?.query ?? ''} ${run.kind} ${run.status} ${(run.pages ?? []).map((page) => page.url).join(' ')}`
          return haystack.toLowerCase().includes(needle)
        })
        if (sort === 'oldest') list = [...list].reverse()
        else if (sort === 'slowest') list = [...list].sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0))
        return list
      }, [runs, kindFilter, textFilter, sort])

      const visible = filtered()
      const selected = runs.find((run) => run.id === selectedId) ?? null

      // The host answers with a window of runs and counts every kind in `total`,
      // so the honest header count comes from the per-kind stats and the honest
      // "show all" action widens the window to the whole ledger.
      const stats = state?.stats ?? {}
      const kindTotal = kindFilter === 'search'
        ? Number(stats.searches) || 0
        : kindFilter === 'fetch'
          ? Number(stats.fetches) || 0
          : Number(state?.total) || runs.length
      const loadedOfKind = kindFilter === 'all' ? runs.length : runs.filter((run) => run.kind === kindFilter).length
      const notLoaded = Math.max(0, kindTotal - loadedOfKind)

      const onKind = useCallback((value) => {
        setKindFilter(value)
        writeStored('donsetch-studio:kind', value)
      }, [])

      const onSort = useCallback(() => {
        setSort((current) => {
          const index = SORTS.findIndex((entry) => entry.id === current)
          const next = SORTS[(index + 1) % SORTS.length].id
          writeStored('donsetch-studio:sort', next)
          return next
        })
      }, [])

      const update = state?.update

      const runUpdate = useCallback(async (payload) => {
        setBusy(true)
        notify(payload.action === 'install' ? `Switching to donsetch ${payload.version}` : 'Checking upstream for a newer donsetch')
        try {
          await postJson('/update', payload)
        } catch (failure) {
          // The host records its own failure state; the revision carries it.
          void failure
        } finally {
          setBusy(false)
          void refresh()
        }
      }, [refresh])

      const onReRun = useCallback(async (run) => {
        try {
          if (run.kind === 'search') {
            await postJson('/run', {
              mode: 'search',
              query: run.input?.query ?? run.label,
              maxResults: run.input?.maxResults,
              intent: run.input?.intent,
            })
          } else {
            await postJson('/run', {
              mode: 'fetch',
              urls: run.input?.urls ?? [],
              fetchMode: run.input?.mode,
              maxChars: run.input?.maxChars,
              toc: run.input?.toc,
              links: run.input?.links,
            })
          }
          setFollow(true)
          notify(run.kind === 'search' ? 'Re-running the search' : 'Re-fetching the pages')
        } catch {
          // The composer reports its own failures; a re-run that the host
          // refused simply leaves the ledger unchanged.
        }
      }, [])

      // Keyboard: selection, refresh, runtime, filter focus.
      useEffect(() => {
        if (typeof window === 'undefined' || window === null) return undefined
        if (typeof window.addEventListener !== 'function') return undefined
        const onKeyDown = (event) => {
          if (event === undefined || event === null) return
          const target = event.target
          const tag = target !== null && target !== undefined && typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
          if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable === true) return
          if (event.metaKey === true || event.ctrlKey === true || event.altKey === true) return
          if (event.key === '/') {
            event.preventDefault()
            setFocusTick((value) => value + 1)
            return
          }
          if (event.key === 'u' || event.key === 'U') {
            setShowRuntime((value) => !value)
            return
          }
          if (event.key === 'r' || event.key === 'R') {
            void refresh()
            return
          }
          if (event.key === 'Escape') {
            if (textFilter.length > 0) notify('Filter cleared')
            setTextFilter('')
            return
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            if (visible.length === 0) return
            event.preventDefault()
            const index = visible.findIndex((run) => run.id === selectedId)
            const next = event.key === 'ArrowDown'
              ? Math.min(visible.length - 1, index + 1)
              : Math.max(0, index - 1)
            const target2 = visible[index < 0 ? 0 : next]
            if (target2 !== undefined) setSelectedId(target2.id)
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [visible, selectedId, refresh, textFilter])

      return h(
        'div',
        { 'data-ds': '1', style: S.root },
        h(Header, {
          state,
          error,
          loading,
          refresh,
          update,
          showRuntime,
          onToggleRuntime: () => setShowRuntime((value) => !value),
          onClear: () => void refresh(),
        }),
        showRuntime && update !== undefined && update !== null
          ? h(RuntimePanel, {
            update,
            busy,
            running: anyRunning,
            onClose: () => setShowRuntime(false),
            onCheck: () => void runUpdate({ action: 'check', refresh: true }),
            onInstall: (version) => void runUpdate({ action: 'install', version }),
          })
          : null,
        h(
          'div',
          { style: S.grid },
          h(
            'div',
            { style: S.left },
            h(Composer, { preset, onSubmitted: () => setFollow(true) }),
            h(RunList, {
              runs: visible,
              total: kindTotal,
              windowed: notLoaded,
              onLoadAll: () => setLimit(Math.max(limit, Number(state?.total) || limit)),
              selectedId,
              now,
              onSelect: setSelectedId,
              kindFilter,
              onKind,
              textFilter,
              onText: setTextFilter,
              sort,
              onSort,
              focusTick,
              onFocusRequest: () => setFocusTick((value) => value + 1),
              loading,
            }),
          ),
          h(
            'main',
            { className: 'ds-scroll', style: S.right },
            selected === null
              ? h(EmptyState, { error, onExample: (query) => setPreset({ text: query, tick: Date.now() }) })
              : selected.kind === 'fetch'
                ? h(FetchDetail, { key: selected.id, run: selected, onReRun })
                : h(SearchDetail, { key: selected.id, run: selected, onReRun }),
          ),
        ),
        h(ToastHost),
      )
    }

    // ------------------------------------------------------------------ icon

    const ICON_PATHS = {
      refresh: 'M13.2 8.2 A 5.2 5.2 0 1 1 11.6 4.1 M 11.6 4.1 L 11.9 6.6 M 11.6 4.1 L 9.2 4.6',
    }

    function Icon({ size = 16, name }) {
      if (name === 'refresh') {
        return h(
          'svg',
          { width: size * 0.72, height: size * 0.72, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
          h('path', { d: ICON_PATHS.refresh, stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }),
        )
      }
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('circle', { cx: 6.6, cy: 6.6, r: 4.1, stroke: 'currentColor', strokeWidth: 1.4 }),
        h('path', { d: 'M9.7 9.7 L13.6 13.6', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round' }),
        h('path', { d: 'M4.8 5.4 V7.6', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', opacity: 0.55 }),
        h('path', { d: 'M6.6 4.6 V7.6', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', opacity: 0.8 }),
        h('path', { d: 'M8.4 5.9 V7.6', stroke: 'currentColor', strokeWidth: 1, strokeLinecap: 'round', opacity: 0.55 }),
      )
    }

    // ----------------------------------------------------------------- apply

    function apply(ctx) {
      installStyles()
      ctx.effect(() => {
        const offMain = ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_ID }, Panel),
        )
        const offSidebar = ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            { name: 'sidebar.panellist', id: PANEL_ID, order: 11, label: () => 'donsetch studio' },
            Icon,
          ),
        )
        return () => {
          offMain()
          offSidebar()
        }
      }, 'donsetch-studio: panel')
    }

    exports.apply = apply
    exports.inject = ['slots']
    exports.css = PANEL_CSS

    return module.exports
  },
})
