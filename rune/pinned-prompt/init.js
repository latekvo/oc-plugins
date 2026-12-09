// Pins the session's latest prompt under the session header once it scrolls above the view; pressing it scrolls the
// timeline back to it.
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
 * `t` is how far the band's enter (`shown`, `returning`) or exit (`leaving`) has run, in seconds.
 * @typedef {{ session: string, id: string, text: string }} Prompt
 * @typedef {{ kind: "hidden" }
 *   | { kind: "shown", prompt: Prompt, t: number }
 *   | { kind: "returning", prompt: Prompt, t: number, press: number }
 *   | { kind: "leaving", prompt: Prompt, t: number }} Phase
 * @typedef {{ type: "anchor", prompt: Prompt | null } // the latest prompt while it is above the view
 *   | { type: "press", press: number }
 *   | { type: "landing-timeout", press: number, prompt: Prompt | null }
 *   | { type: "frame", dt: number }} PhaseEvent
 * @typedef {{ type: "redraw" } | { type: "animate" } | { type: "scroll", prompt: Prompt, press: number } | { type: "await-landing", press: number }} Effect
 */

/**
 * @param {Phase} phase
 * @param {PhaseEvent} event
 * @returns {[Phase, Effect[]]}
 */
function step(phase, event) {
  /** @param {Prompt} prompt @param {number} t @returns {[Phase, Effect[]]} */
  const show = (prompt, t) => [{ kind: "shown", prompt, t }, [{ type: "redraw" }, { type: "animate" }]]
  /** @param {Prompt} prompt @param {number} t @returns {[Phase, Effect[]]} */
  const leave = (prompt, t) => [{ kind: "leaving", prompt, t: EXIT_S * (1 - Math.min(1, t / ENTER_S)) }, [{ type: "redraw" }, { type: "animate" }]]
  switch (phase.kind) {
    case "hidden":
      if (event.type === "anchor" && event.prompt) return show(event.prompt, 0)
      return [phase, []]
    case "shown":
      if (event.type === "anchor") {
        if (!event.prompt) return leave(phase.prompt, phase.t)
        if (same(event.prompt, phase.prompt)) return [phase, []]
        return show(event.prompt, event.prompt.session === phase.prompt.session ? phase.t : 0)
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
      // The rows a scroll passes keep the prompt above the view; only reaching it, or another session's prompt,
      // ends the return.
      if (event.type === "anchor") {
        if (!event.prompt) return leave(phase.prompt, phase.t)
        if (event.prompt.session !== phase.prompt.session) return show(event.prompt, 0)
        return [phase, []]
      }
      if (event.type === "landing-timeout" && event.press === phase.press) {
        return event.prompt ? show(event.prompt, phase.t) : leave(phase.prompt, phase.t)
      }
      if (event.type === "frame" && phase.t < ENTER_S) return [{ ...phase, t: phase.t + event.dt }, [{ type: "redraw" }]]
      return [phase, []]
    case "leaving":
      if (event.type === "anchor" && event.prompt) return show(event.prompt, ENTER_S * (1 - Math.min(1, phase.t / EXIT_S)))
      if (event.type === "frame") {
        const t = phase.t + event.dt
        return [t < EXIT_S ? { ...phase, t } : { kind: "hidden" }, [{ type: "redraw" }]]
      }
      return [phase, []]
  }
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
  const Sessions = ctx.GetService("Sessions")
  const Theme = ctx.GetService("Theme")
  const Timeline = ctx.GetService("Timeline")
  const App = ctx.GetService("App")

  /** @type {Phase} */
  let phase = { kind: "hidden" }
  // The window's and the sidebar's widths, which place the bubble over the timeline's column. The window's is unknown
  // until `window.bottom` renders; the sidebar's is 0 until a sidebar section measures it.
  let windowWidth = 0
  let sidebarWidth = 0
  let presses = 0
  let ticking = false

  /**
   * The latest prompt once the timeline's anchor, the first row reaching below the viewport's top, is past it; null
   * before that; undefined while the anchor is no turn. The anchor is the prompt itself both while it is under the
   * header and once a scroll to it lands, so only a later anchor pins it.
   * @returns {Prompt | null | undefined}
   */
  function abovePrompt() {
    const session = Sessions.Routed()
    const active = Timeline.ActiveMessage()
    if (!session || !active) return null
    const turns = Timeline.Turns(session.id)
    let latest = -1
    let at = -1
    for (let i = 0; i < turns.length; i++) {
      if (turns[i].role === "user") latest = i
      if (turns[i].messageId === active) at = i
    }
    if (at < 0) return undefined
    if (latest < 0 || at <= latest) return null
    return { session: session.id, id: turns[latest].messageId, text: turns[latest].text }
  }

  /** @param {PhaseEvent} event */
  function dispatch(event) {
    const [next, effects] = step(phase, event)
    phase = next
    for (const effect of effects) {
      if (effect.type === "redraw") header.Refresh()
      if (effect.type === "animate") tick()
      if (effect.type === "scroll" && !Timeline.ScrollToMessage(effect.prompt.session, effect.prompt.id)) {
        dispatch({ type: "landing-timeout", press: effect.press, prompt: abovePrompt() ?? null })
      }
      if (effect.type === "await-landing") {
        const press = effect.press
        task.delay(LANDING_S, () => dispatch({ type: "landing-timeout", press, prompt: abovePrompt() ?? null }))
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

  function anchor() {
    const prompt = abovePrompt()
    if (prompt !== undefined) dispatch({ type: "anchor", prompt })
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

  // Draws nothing: it only reports the window's width.
  ctx.AddSlot({
    id: "width",
    at: "window.bottom",
    render: (_view, props) => {
      const width = props.width ?? 0
      if (width !== windowWidth) {
        windowWidth = width
        task.defer(() => header.Refresh())
      }
      return null
    },
  })

  // No API reports the sidebar's width, so an empty section measures it.
  ctx.AddSlot({
    id: "sidebar-width",
    at: "sidebar.section",
    render: () =>
      ui.box(
        {
          key: "pinned-prompt-sidebar-width",
          role: "none",
          w: "full",
          h: 0,
          scrollX: true,
          onScroll: (event) => {
            if (event.maxX === undefined) return
            const width = PROBE_W - event.maxX + SIDEBAR_INSETS
            if (width !== sidebarWidth) {
              sidebarWidth = width
              header.Refresh()
            }
          },
        },
        [ui.box({ w: PROBE_W, h: 0 })],
      ),
  })

  Timeline.ActiveMessageChanged.Connect(anchor)
  Timeline.Changed.Connect(anchor)
  Sessions.RoutedChanged.Connect(anchor)
  Theme.Changed.Connect(() => header.Refresh())
  anchor()
})
