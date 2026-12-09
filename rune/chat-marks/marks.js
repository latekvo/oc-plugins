// The marks on chats (pinned, important) and the tab order pins ask for. Drawing them is init.js's job.

/**
 * A marked chat: a root session on a server. The title is kept for chats the app hasn't loaded.
 * @typedef {{ server: string, id: string, title: string }} Mark
 * @typedef {{ pinned: Mark[], important: Mark[] }} Marks
 * @typedef {keyof Marks} Kind
 */

/** @type {Marks} */
const NONE = { pinned: [], important: [] }

/**
 * @param {string} server
 * @param {string} id
 */
function key(server, id) {
  return `${server}\n${id}`
}

/**
 * Every window and both halves share the one stored value, so a mark made in one window shows in all of them.
 * @param {StoreService} Store
 */
function open(Store) {
  const value = Store.Value("marks", NONE)

  /** @param {(marks: Marks) => Marks} change */
  function update(change) {
    value.Set(change(value.Get()))
  }

  return {
    Changed: value.Changed,

    /**
     * @param {Kind} kind
     * @param {string} server
     * @param {string} id
     */
    has(kind, server, id) {
      return value.Get()[kind].some((m) => m.server === server && m.id === id)
    },

    /** @param {Kind} kind */
    list(kind) {
      return value.Get()[kind]
    },

    /** The pinned chats' keys, in pin order. */
    pins() {
      return value.Get().pinned.map((m) => key(m.server, m.id))
    },

    /**
     * Marks the chat, or clears its mark. A new pin goes last.
     * @param {Kind} kind
     * @param {Mark} chat
     */
    toggle(kind, chat) {
      update((marks) => {
        const rest = marks[kind].filter((m) => m.server !== chat.server || m.id !== chat.id)
        return { ...marks, [kind]: rest.length < marks[kind].length ? rest : [...rest, chat] }
      })
    },

    /** @param {string[]} keys the pinned chats' keys in their new order */
    reorderPins(keys) {
      update((marks) => {
        const byKey = new Map(marks.pinned.map((m) => [key(m.server, m.id), m]))
        return { ...marks, pinned: keys.flatMap((k) => byKey.get(k) ?? []) }
      })
    },

    /**
     * @param {string} server
     * @param {string} id
     * @param {string} title
     */
    retitle(server, id, title) {
      const stale = (/** @type {Mark} */ m) => m.server === server && m.id === id && m.title !== title
      const marks = value.Get()
      if (!marks.pinned.some(stale) && !marks.important.some(stale)) return
      const fix = (/** @type {Mark[]} */ list) => list.map((m) => (stale(m) ? { ...m, title } : m))
      value.Set({ pinned: fix(marks.pinned), important: fix(marks.important) })
    },
  }
}

/**
 * Pinned tabs lead the strip in pin order; the rest keep the order they have. A pinned tab dragged among the pinned
 * ones reorders the pins, and one dragged out of them goes back.
 *
 * `settled` holds the strip's tab ids as last seen, so the next change can tell a drag (the same tabs, reordered)
 * from tabs opening or closing. `moving` waits for moves this asked for to land.
 * @typedef {{ id: string, mark: string | null }} StripTab a tab, with its chat's key (`null` for a draft)
 * @typedef {{ kind: "settled", seen: string[] | null } | { kind: "moving", from: string[], expect: string[], tries: number }} Order
 * @typedef {{ type: "tabs" | "pins", tabs: StripTab[], pins: string[] }} OrderEvent
 * @typedef {{ id: string, index: number }} Move a `Tabs.Move`: the index counts from 1
 * @typedef {{ moves: Move[], pins?: string[] }} OrderEffects
 */

/** @type {Order} */
const START = { kind: "settled", seen: null }

/** Tries in a row whose moves don't land as asked before leaving the strip as the app keeps it. */
const TRIES = 2

/**
 * @param {string[]} a
 * @param {string[]} b
 */
function same(a, b) {
  return a.length === b.length && a.every((x, i) => x === b[i])
}

/**
 * @param {string[]} a
 * @param {string[]} b
 */
function sameTabs(a, b) {
  const set = new Set(a)
  return a.length === b.length && b.every((x) => set.has(x))
}

/**
 * The pin order the pinned tabs leading the strip show, when a drag changed it.
 * @param {StripTab[]} tabs
 * @param {string[]} pins
 */
function dragged(tabs, pins) {
  const rank = new Map(pins.map((k, i) => [k, i]))
  /** @type {string[]} */
  const lead = []
  for (const t of tabs) {
    if (t.mark === null || !rank.has(t.mark)) break
    lead.push(t.mark)
  }
  const slots = lead.map((k) => /** @type {number} */ (rank.get(k))).sort((a, b) => a - b)
  if (lead.every((k, i) => rank.get(k) === slots[i])) return null
  const next = pins.slice()
  slots.forEach((slot, i) => (next[slot] = lead[i]))
  return next
}

/**
 * The moves that bring the pinned tabs to the front in pin order, and the strip they leave.
 * @param {StripTab[]} tabs
 * @param {string[]} pins
 */
function plan(tabs, pins) {
  const rank = new Map(pins.map((k, i) => [k, i]))
  const pinned = tabs
    .filter((t) => t.mark !== null && rank.has(t.mark))
    .sort((a, b) => /** @type {number} */ (rank.get(/** @type {string} */ (a.mark))) - /** @type {number} */ (rank.get(/** @type {string} */ (b.mark))))
  const order = tabs.map((t) => t.id)
  /** @type {Move[]} */
  const moves = []
  pinned.forEach((t, i) => {
    if (order[i] === t.id) return
    order.splice(order.indexOf(t.id), 1)
    order.splice(i, 0, t.id)
    moves.push({ id: t.id, index: i + 1 })
  })
  return { moves, order }
}

/**
 * @param {Order} state
 * @param {OrderEvent} event
 * @returns {{ state: Order, effects: OrderEffects }}
 */
function step(state, event) {
  const ids = event.tabs.map((t) => t.id)
  let tries = 0
  if (state.kind === "moving") {
    if (same(ids, state.expect)) return { state: { kind: "settled", seen: ids }, effects: { moves: [] } }
    // Not landed yet, or the app put the tabs back: ask again only a couple of times, never in a loop.
    if (same(ids, state.from) || state.tries >= TRIES) return { state: START, effects: { moves: [] } }
    tries = state.tries + 1
  }
  let pins = event.pins
  /** @type {string[] | undefined} */
  let reordered
  if (event.type === "tabs" && state.kind === "settled" && state.seen && sameTabs(state.seen, ids)) {
    reordered = dragged(event.tabs, pins) ?? undefined
    if (reordered) pins = reordered
  }
  const { moves, order } = plan(event.tabs, pins)
  const next = moves.length > 0 ? { kind: /** @type {const} */ ("moving"), from: ids, expect: order, tries } : { kind: /** @type {const} */ ("settled"), seen: ids }
  return { state: next, effects: { moves, pins: reordered } }
}

module.exports = { START, key, open, step }