// Pins the prompt of the turn being read under the session header while that prompt is above the view, as a sticky
// section header; pressing it scrolls the timeline back to it.
const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")

// The slot sits in the header's actions row, 28 tall and centred in the 48 tall header, which ends 10 from the
// timeline's right edge beside a sidebar and 12 without one (`shell/view/header.rs` `inset_end`).
const BELOW_HEADER = 38
const ACTIONS_INSET_SIDEBAR = 10
const ACTIONS_INSET = 12
// The timeline's column at the default Timeline width, Comfortable (`opencode-ui` `style::Width::content`), and its
// side padding.
const COLUMN = 696
const SIDE = 24
// The session card sits 8 in from the window's edges, or from a docked sidebar's (`shell/view/sidebar.rs` `GAP_ROOM`).
const CARD_MARGINS = 16
// A sidebar section is the sidebar less its insets (`shell/view/sidebar.rs` `INSET_START` + `INSET_END`).
const SIDEBAR_INSETS = 14
// Wider than any sidebar: a section measures its width as the part of this it can't show.
const PROBE_W = 8000
// A prompt bubble's widest: `min(82%, 64ch)`.
const BUBBLE_MAX = 570.5
const BUBBLE_SHARE = 0.82
// Wider than any window, so the band spans the timeline, which clips it at its edges.
const BAND_W = 8000
// The band slides out from under the header and back.
const SLIDE = 8
const ENTER_S = 0.2
const EXIT_S = 0.15
const enterCurve = bezier(0.2, 0.8, 0.2, 1)
const exitCurve = bezier(0.4, 0, 1, 1)
// How long a press waits for the timeline to land on the prompt before it reads the anchor again.
const LANDING_S = 1.5
// Prompts the server lists per page, and how long a failed read waits before the next try.
const PROMPTS_PAGE = 50
const RETRY_S = 5
/** @type {Anchor} */
const NO_ANCHOR = Object.freeze({ prompt: null, active: null, next: null })
// Asks the server for media refs rather than the bytes of a prompt's images.
const MEDIA_REFS = Object.freeze({ "x-opencode-capabilities": "experimental-media-uri" })
// Frames a probed sidebar section gets to draw before the sidebar counts as gone.
const PROBE_FRAMES = 3
// A streaming reply changes the turns with every word, and each read of them rebuilds every turn's text.
const TURNS_SETTLE_S = 0.25

const BAND = Object.freeze({ fill: "bg-base", pt: 16, pb: 8, justify: "end" })
const BUBBLE = Object.freeze({
  role: "button",
  fill: "surface-2",
  hover: "surface-3",
  press: "surface-4",
  radius: 10,
  px: 12,
  py: 8,
  gap: 6,
  align: "start",
  cursor: "pointer",
  shrink: true,
})
const ARROW = Object.freeze({ size: 16, color: "icon-weak", mt: 2.5 })
const WORDS = Object.freeze({ size: 14, weight: 440, lineHeight: 21, color: "text-strong", maxLines: 2, dir: "auto", shrink: true })

/**
 * `t` is how far the band's enter (`shown`, `returning`) or exit (`leaving`) has run, in seconds. `landed` is the prompt a
 * press brought to the top, while the reader hasn't moved off it.
 * @typedef {{ session: string, id: string, text: string }} Prompt
 * @typedef {{ on: string, off: string | null }} Landed
 * @typedef {{ kind: "hidden", landed: Landed | null }
 *   | { kind: "shown", prompt: Prompt, t: number }
 *   | { kind: "returning", prompt: Prompt, t: number, press: number }
 *   | { kind: "leaving", prompt: Prompt, t: number, landed: Landed | null }} Phase
 * @typedef {{ prompt: Prompt | null, active: string | null, next: string | null }} Anchor
 * @typedef {({ type: "anchor" } & Anchor)
 *   | { type: "press", press: number }
 *   | ({ type: "landing-timeout", press: number } & Anchor)
 *   | { type: "frame", dt: number }} PhaseEvent
 * @typedef {{ type: "redraw" } | { type: "animate" } | { type: "probe-sidebar" } | { type: "scroll", prompt: Prompt, press: number }
 *   | { type: "await-landing", press: number }} Effect
 */

/**
 * An anchor is the timeline's first row reaching below the viewport's top, which the header covers. `prompt` is the
 * prompt of the anchor's turn while the anchor is past it, `active` the anchor's message and `next` the prompt after
 * its turn.
 * @param {Phase} phase
 * @param {PhaseEvent} event
 * @returns {[Phase, Effect[]]}
 */
function step(phase, event) {
  /** @param {Prompt} prompt @param {number} t @returns {[Phase, Effect[]]} */
  const show = (prompt, t) => [{ kind: "shown", prompt, t }, [{ type: "redraw" }, { type: "animate" }]]
  /** @param {Prompt} prompt @param {number} t @param {Landed | null} landed @returns {[Phase, Effect[]]} */
  const leave = (prompt, t, landed) => [
    { kind: "leaving", prompt, t: EXIT_S * (1 - Math.min(1, t / ENTER_S)), landed },
    [{ type: "redraw" }, { type: "animate" }],
  ]
  switch (phase.kind) {
    case "hidden":
      if (event.type !== "anchor") return [phase, []]
      if (phase.landed) {
        const landed = stillLanded(phase.landed, event)
        if (landed) return [{ kind: "hidden", landed }, []]
      }
      if (event.prompt) {
        const [next, effects] = show(event.prompt, 0)
        return [next, [...effects, { type: "probe-sidebar" }]]
      }
      return [{ kind: "hidden", landed: null }, []]
    case "shown":
      if (event.type === "anchor") {
        if (!event.prompt) return leave(phase.prompt, phase.t, null)
        if (same(event.prompt, phase.prompt)) return [phase, []]
        return show(event.prompt, event.prompt.id === phase.prompt.id ? phase.t : 0)
      }
      if (event.type === "press") {
        return [
          { kind: "returning", prompt: phase.prompt, t: phase.t, press: event.press },
          [{ type: "scroll", prompt: phase.prompt, press: event.press }, { type: "await-landing", press: event.press }],
        ]
      }
      if (event.type === "frame" && phase.t < ENTER_S) return [{ ...phase, t: phase.t + event.dt }, [{ type: "redraw" }]]
      return [phase, []]
    case "returning":
      // The rows of its turn a scroll passes keep the prompt above the view; reaching it, or another turn, ends the
      // return.
      if (event.type === "anchor" || (event.type === "landing-timeout" && event.press === phase.press)) {
        if (!event.prompt) return leave(phase.prompt, phase.t, event.active === phase.prompt.id ? { on: phase.prompt.id, off: null } : null)
        if (event.type === "landing-timeout" || event.prompt.session !== phase.prompt.session || event.prompt.id !== phase.prompt.id) {
          return show(event.prompt, event.prompt.id === phase.prompt.id ? phase.t : 0)
        }
        return [phase, []]
      }
      if (event.type === "frame" && phase.t < ENTER_S) return [{ ...phase, t: phase.t + event.dt }, [{ type: "redraw" }]]
      return [phase, []]
    case "leaving":
      if (event.type === "anchor") {
        const landed = phase.landed && stillLanded(phase.landed, event)
        if (landed) return [{ ...phase, landed }, []]
        if (event.prompt) return show(event.prompt, ENTER_S * (1 - Math.min(1, phase.t / EXIT_S)))
        return [{ ...phase, landed: null }, []]
      }
      if (event.type === "frame") {
        const t = phase.t + event.dt
        return [t < EXIT_S ? { ...phase, t } : { kind: "hidden", landed: phase.landed }, [{ type: "redraw" }]]
      }
      return [phase, []]
  }
}

/**
 * Whether the reader is still at the prompt a press landed on. It lands below the header, which then covers the end of
 * the turn above it: that turn's rows become the anchor as soon as the timeline moves, though the reader is still at
 * the landed prompt. Only another anchor in that turn, or one outside it, moves them off.
 * @param {Landed} landed
 * @param {Anchor} anchor
 * @returns {Landed | null}
 */
function stillLanded(landed, anchor) {
  if (!anchor.prompt) return anchor.active === landed.on ? landed : null
  if (anchor.next !== landed.on) return null
  if (landed.off === null) return { on: landed.on, off: anchor.active }
  return anchor.active === landed.off ? landed : null
}

/** Whether the phase's band is still moving. @param {Phase} phase */
function animating(phase) {
  if (phase.kind === "leaving") return true
  return phase.kind !== "hidden" && phase.t < ENTER_S
}

/** @param {Prompt} a @param {Prompt} b */
function same(a, b) {
  return a.session === b.session && a.id === b.id && a.text === b.text
}

/** CSS `cubic-bezier(x1, y1, x2, y2)`. @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2 */
function bezier(x1, y1, x2, y2) {
  /** @param {number} a @param {number} b @param {number} s */
  const at = (a, b, s) => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3
  /** @param {number} x */
  return (x) => {
    let lo = 0
    let hi = 1
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2
      if (at(x1, x2, mid) < x) lo = mid
      else hi = mid
    }
    return at(y1, y2, (lo + hi) / 2)
  }
}

module.exports = plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Theme = ctx.GetService("Theme")
  const Timeline = ctx.GetService("Timeline")
  const App = ctx.GetService("App")

  /** @type {Phase} */
  let phase = { kind: "hidden", landed: null }
  // The window's and the sidebar's widths, which place the bubble over the timeline's column. The window's is unknown
  // until `window.bottom` renders; the sidebar's is 0 until a sidebar section measures it.
  let windowWidth = 0
  let windowHeight = 0
  let sidebarWidth = 0
  let presses = 0
  let ticking = false
  // How many times the sidebar section drew, so a probe can tell a sidebar that went away.
  let sectionDraws = 0
  /** @type {TaskHandle | null} */
  let turnsChanged = null
  /**
   * Per session, the prompts the server listed, newest first, for turns whose prompt is older than the messages the app
   * read: `next` continues the list, `retryAt` holds off a read after a failed one.
   * @type {Map<string, { prompts: Prompt[], next: string | null, more: boolean, reading: boolean, retryAt: number }>}
   */
  const listed = new Map()

  /**
   * The timeline's anchor (see `step`), or undefined until its prompt is known. Message ids ascend with time, which
   * places any row's message, such as a later step of a long reply, a compaction or a notice, in its turn.
   * @returns {Anchor | undefined}
   */
  function readAnchor() {
    const session = Sessions.Routed()
    const active = Timeline.ActiveMessage()
    if (!session || !active) return NO_ANCHOR
    const turns = Timeline.Turns(session.id)
    if (turns.length === 0) return undefined
    /** @type {TurnSummary | null} */
    let prompt = null
    let next = null
    for (const turn of turns) {
      if (turn.role !== "user") continue
      if (turn.messageId > active) {
        next = turn.messageId
        break
      }
      prompt = turn
    }
    const found = prompt ? { session: session.id, id: prompt.messageId, text: prompt.text } : olderPrompt(session, turns[0].messageId)
    if (found === undefined) return undefined
    // As the official app, a prompt with no words doesn't pin (`message-timeline.tsx` `stickyPrompt`).
    const pinned = found && found.id !== active && found.text.trim() ? found : null
    return { prompt: pinned, active, next }
  }

  /**
   * The newest prompt older than message `before`, the oldest the app read: a long reply's first page holds no prompt.
   * @param {Session} session @param {string} before
   * @returns {Prompt | null | undefined}
   */
  function olderPrompt(session, before) {
    if (!Server.IsLive()) return null
    let list = listed.get(session.id)
    if (!list) {
      list = { prompts: [], next: null, more: true, reading: false, retryAt: 0 }
      listed.set(session.id, list)
    }
    const prompt = list.prompts.find((p) => p.id < before)
    if (prompt || !list.more) return prompt ?? null
    if (!list.reading && Date.now() >= list.retryAt) readPrompts(session, list)
    return undefined
  }

  /** @param {Session} session @param {{ prompts: Prompt[], next: string | null, more: boolean, reading: boolean, retryAt: number }} list */
  async function readPrompts(session, list) {
    list.reading = true
    const page = list.next ? `cursor=${Server.EncodeUri(list.next)}` : "order=desc"
    const path = `/api/session/${Server.EncodeUri(session.id)}/message?type=user&limit=${PROMPTS_PAGE}&${page}`
    const res = await Server.RequestAsync("GET", path, undefined, { server: session.serverId, headers: MEDIA_REFS })
    list.reading = false
    if (!res.ok || !Array.isArray(res.json?.data)) {
      list.retryAt = Date.now() + RETRY_S * 1000
      return
    }
    for (const m of res.json.data) list.prompts.push({ session: session.id, id: String(m.id), text: String(m.text ?? "") })
    list.next = res.json.cursor?.next ?? null
    list.more = list.next !== null && res.json.data.length > 0
    anchor()
  }

  /** @param {PhaseEvent} event */
  function dispatch(event) {
    const [next, effects] = step(phase, event)
    phase = next
    for (const effect of effects) {
      if (effect.type === "redraw") header.Refresh()
      if (effect.type === "animate") tick()
      if (effect.type === "probe-sidebar") probeSidebar()
      if (effect.type === "scroll" && !Timeline.ScrollToMessage(effect.prompt.session, effect.prompt.id)) {
        dispatch({ type: "landing-timeout", press: effect.press, ...(readAnchor() ?? NO_ANCHOR) })
      }
      if (effect.type === "await-landing") {
        const press = effect.press
        task.delay(LANDING_S, () => dispatch({ type: "landing-timeout", press, ...(readAnchor() ?? NO_ANCHOR) }))
      }
    }
  }

  async function tick() {
    if (ticking) return
    ticking = true
    while (animating(phase)) {
      const dt = App.ReducedMotion() ? Infinity : await task.wait()
      dispatch({ type: "frame", dt })
    }
    ticking = false
  }

  // A sidebar that goes away (another tab layout) draws its section no more, which no event reports: one that doesn't
  // draw again when asked is gone.
  async function probeSidebar() {
    if (sidebarWidth === 0) return
    const draws = sectionDraws
    section.Refresh()
    for (let i = 0; i < PROBE_FRAMES; i++) await task.wait()
    if (sectionDraws === draws && sidebarWidth !== 0) {
      sidebarWidth = 0
      header.Refresh()
    }
  }

  function anchor() {
    const read = readAnchor()
    if (read) dispatch({ type: "anchor", ...read })
  }

  /** @param {Prompt} prompt @param {number} shown */
  function band(prompt, shown) {
    const timeline = windowWidth - sidebarWidth - CARD_MARGINS - (Layout.RegionOpen() ? Layout.SideWidth() : 0)
    const column = Math.min(COLUMN, timeline - 2 * SIDE)
    const base = Theme.Resolve("bg-base")
    /** @type {HexColor[]} */
    const fade = [/** @type {HexColor} */ (base), `#${base.slice(1, 7)}00`]
    return ui.col({ key: `pinned-prompt-${prompt.id}`, w: "full", opacity: shown, offset: { x: 0, y: -SLIDE * (1 - shown) } }, [
      ui.row(BAND, { w: "full", pr: Math.max(SIDE, (timeline - COLUMN) / 2) }, [
        ui.row(BUBBLE, {
          maxW: Math.min(BUBBLE_MAX, column * BUBBLE_SHARE),
          label: `Scroll to prompt: ${prompt.text}`,
          onPress: () => dispatch({ type: "press", press: ++presses }),
        }, [ui.icon("arrow-up", ARROW), ui.text(prompt.text, WORDS)]),
      ]),
      // Rows fade out under it, as under the header.
      ui.box({ w: "full", h: 16, angle: 180, gradient: fade }),
    ])
  }

  const header = ctx.AddSlot({
    id: "pin",
    at: "session.header",
    render: (_view, props) => {
      if (!props.active || windowWidth <= 0) return null
      if (phase.kind === "hidden" || props.sessionId !== phase.prompt.session) return null
      const shown = phase.kind === "leaving" ? 1 - exitCurve(Math.min(1, phase.t / EXIT_S)) : enterCurve(Math.min(1, phase.t / ENTER_S))
      const inset = sidebarWidth > 0 ? ACTIONS_INSET_SIDEBAR : ACTIONS_INSET
      return ui.box({ key: "pinned-prompt", pin: { top: BELOW_HEADER, right: -inset }, w: BAND_W }, [band(phase.prompt, shown)])
    },
  })

  // Draws nothing: it only reports the window's size. Its height drops by the title bar's as the tab layout changes,
  // which may take the sidebar away.
  ctx.AddSlot({
    id: "width",
    at: "window.bottom",
    render: (_view, props) => {
      const width = props.width ?? 0
      const height = props.height ?? 0
      if (width !== windowWidth || height !== windowHeight) {
        windowWidth = width
        windowHeight = height
        task.defer(() => {
          header.Refresh()
          probeSidebar()
        })
      }
      return null
    },
  })

  // No API reports the sidebar's width, so an empty section measures it. Its content's width alternates between draws
  // so each draw reports again, as `onScroll` skips a repeat.
  const section = ctx.AddSlot({
    id: "sidebar-width",
    at: "sidebar.section",
    render: () => {
      const content = PROBE_W + (++sectionDraws % 2)
      return ui.box(
        {
          key: "pinned-prompt-sidebar-width",
          role: "none",
          w: "full",
          h: 0,
          scrollX: true,
          onScroll: (event) => {
            if (event.maxX === undefined) return
            const width = content - event.maxX + SIDEBAR_INSETS
            if (width !== sidebarWidth) {
              sidebarWidth = width
              header.Refresh()
            }
          },
        },
        [ui.box({ w: content, h: 0 })],
      )
    },
  })

  Timeline.ActiveMessageChanged.Connect(anchor)
  Timeline.Changed.Connect(() => {
    turnsChanged ??= task.delay(TURNS_SETTLE_S, () => {
      turnsChanged = null
      anchor()
    })
  })
  Sessions.RoutedChanged.Connect(anchor)
  Theme.Changed.Connect(() => header.Refresh())
  anchor()
})
