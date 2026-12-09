// Up and Down in a session's composer recall only the prompts sent in that session, newest first. The new-session
// composer keeps the app's own history, which spans every session.
const plugin = require("@opencode/plugin")

/**
 * @typedef {{ kind: "idle" } | { kind: "recalling", session: string, index: number, shown: string }} State
 * @typedef {{ type: "up" | "down", session: string, text: string, prompts: string[] }
 *   | { type: "edited", text: string }
 *   | { type: "routed" }} Event
 * @typedef {{ handled: boolean, set?: string }} Effects
 */

const PASS = { handled: false }

/**
 * @param {State} state
 * @param {Event} event
 * @returns {{ state: State, effects: Effects }}
 */
function step(state, event) {
  if (event.type === "routed") return { state: { kind: "idle" }, effects: PASS }
  if (event.type === "edited") {
    const kept = state.kind === "idle" || event.text === state.shown
    return { state: kept ? state : { kind: "idle" }, effects: PASS }
  }
  const at = state.kind === "recalling" && state.session === event.session && state.shown === event.text ? state : null
  /** @param {number} index */
  const show = (index) => ({
    state: /** @type {State} */ ({ kind: "recalling", session: event.session, index, shown: event.prompts[index] }),
    effects: { handled: true, set: event.prompts[index] },
  })
  if (event.type === "up") {
    if (at) return at.index + 1 < event.prompts.length ? show(at.index + 1) : { state, effects: PASS }
    // As in the app, recall starts only from an empty composer: elsewhere Up moves the caret.
    if (event.text !== "") return { state: { kind: "idle" }, effects: PASS }
    // Taken even with nothing to recall, so the app's own history doesn't bring in other sessions' prompts.
    return event.prompts.length > 0 ? show(0) : { state, effects: { handled: true } }
  }
  if (!at) return { state: { kind: "idle" }, effects: PASS }
  // Recall started from an empty composer, so that is the draft to go back to.
  return at.index > 0 ? show(at.index - 1) : { state: { kind: "idle" }, effects: { handled: true, set: "" } }
}

module.exports = plugin.defineWindow((ctx) => {
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Timeline = ctx.GetService("Timeline")

  /** @type {State} */
  let state = { kind: "idle" }

  /** @param {Event} event */
  function dispatch(event) {
    const next = step(state, event)
    state = next.state
    if (next.effects.set !== undefined) Composer.SetText(next.effects.set)
    return next.effects.handled
  }

  /** @param {string} sessionId */
  function prompts(sessionId) {
    /** @type {string[]} */
    const sent = []
    for (const turn of Timeline.Turns(sessionId)) {
      // A prompt sent twice in a row is one entry, as the app records it.
      if (turn.role === "user" && turn.text !== "" && sent[sent.length - 1] !== turn.text) sent.push(turn.text)
    }
    return sent.reverse()
  }

  /** @param {"up" | "down"} type */
  function key(type) {
    const session = Sessions.Routed()
    // Returning false hands the key on: to the caret, a picker, or whichever field has the keyboard.
    if (!session || !Composer.Focused() || Composer.Composing() || Composer.Picker()) return false
    return dispatch({ type, session: session.id, text: Composer.Text(), prompts: prompts(session.id) })
  }

  /** @type {[string, string, "up" | "down"][]} */
  const commands = [
    ["previous", "Previous prompt in this session", "up"],
    ["next", "Next prompt in this session", "down"],
  ]
  for (const [id, title, type] of commands) {
    ctx.AddCommand({
      id,
      title,
      section: "prompt",
      bind: type,
      editable: true,
      hidden: true,
      requiresSession: true,
      run: () => key(type),
    })
  }

  Composer.TextChanged.Connect((text) => dispatch({ type: "edited", text }))
  Sessions.RoutedChanged.Connect(() => dispatch({ type: "routed" }))
})