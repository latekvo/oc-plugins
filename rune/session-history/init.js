// Up and Down in a session's composer recall only the prompts sent in that session, newest first. The new-session
// composer keeps the app's own history, which spans every session.
const plugin = require("@opencode/plugin")

const SAVED_PER_SESSION = 50

/**
 * Where recall stands is the composer's text: one of the prompts, or empty. Text just set reaches the composer on the
 * next frame, so until then it stands in for `Composer.Text()`.
 * @typedef {{ kind: "settled" } | { kind: "landing", text: string }} State
 * @typedef {{ type: "up" | "down", text: string, prompts: string[] } | { type: "landed", text: string }} Event
 * @typedef {{ handled: boolean, set?: string }} Effects
 */

const PASS = { handled: false }

/** @param {string} text */
function show(text) {
  // A trailing `@mention` or a lone `/command` would open its suggestions, which then take Up and Down.
  const set = /(^|\s)@\S*$|^\/\S*$/.test(text) ? `${text} ` : text
  return { state: /** @type {State} */ ({ kind: "landing", text: set }), effects: { handled: true, set } }
}

/**
 * @param {State} state
 * @param {Event} event
 * @returns {{ state: State, effects: Effects }}
 */
function step(state, event) {
  if (event.type === "landed") {
    const landed = state.kind === "landing" && state.text === event.text
    return { state: landed ? { kind: "settled" } : state, effects: PASS }
  }
  const text = (state.kind === "landing" ? state.text : event.text).trim()
  const at = text === "" ? -1 : event.prompts.findIndex((prompt) => prompt.trim() === text)
  if (event.type === "up") {
    // Taken even with nothing to recall, so the app's own history doesn't bring in other sessions' prompts.
    if (text === "") return event.prompts.length > 0 ? show(event.prompts[0]) : { state, effects: { handled: true } }
    // As in the app, typed text keeps Up for the caret.
    return at >= 0 && at + 1 < event.prompts.length ? show(event.prompts[at + 1]) : { state, effects: PASS }
  }
  if (at > 0) return show(event.prompts[at - 1])
  // Recall starts from an empty composer, so that is the draft to go back to.
  return at === 0 ? show("") : { state, effects: PASS }
}

module.exports = plugin.defineWindow((ctx) => {
  const Composer = ctx.GetService("Composer")
  const Sessions = ctx.GetService("Sessions")
  const Timeline = ctx.GetService("Timeline")
  const Saved = ctx.GetService("Store").SessionValue("prompts", /** @type {[string, string][]} */ ([]))

  /** @type {State} */
  let state = { kind: "settled" }

  /** @param {Event} event */
  function dispatch(event) {
    const next = step(state, event)
    state = next.state
    const set = next.effects.set
    if (set !== undefined) {
      Composer.SetText(set)
      task.spawn(async () => {
        await task.wait()
        dispatch({ type: "landed", text: set })
      })
    }
    return next.effects.handled
  }

  /**
   * The session's prompts, newest first, each once. They are saved as well: the app later unloads a session's older
   * messages (a tab left in the background, a restart), and those prompts are then missing from its turns.
   * @param {string} sessionId
   */
  function prompts(sessionId) {
    const byId = new Map(Saved.Get(sessionId))
    for (const turn of Timeline.Turns(sessionId)) {
      if (turn.role === "user" && turn.text.trim() !== "") byId.set(turn.messageId, turn.text)
    }
    const seen = new Set()
    const sent = [...byId]
      .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
      .filter(([, text]) => !seen.has(text.trim()) && seen.add(text.trim()))
    Saved.Set(sessionId, sent.slice(0, SAVED_PER_SESSION))
    return sent.map(([, text]) => text)
  }

  /** @param {"up" | "down"} type */
  function key(type) {
    const session = Sessions.Routed()
    // Returning false hands the key on: to the caret, a picker, or whichever field has the keyboard.
    if (!session || !Composer.Focused() || Composer.Composing() || Composer.Picker()) return false
    return dispatch({ type, text: Composer.Text(), prompts: prompts(session.id) })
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

  let routed = Sessions.Routed()?.id
  // Saves the prompts of the session being left while its messages are all still loaded.
  Sessions.RoutedChanged.Connect((session) => {
    if (routed) prompts(routed)
    routed = session?.id
  })
})