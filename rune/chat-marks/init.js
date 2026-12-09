// Pin chats and mark them important: pinned chats lead the tab strip, and the session header shows and toggles both
// marks. The marks and the order they ask for live in marks.js.
const plugin = require("@opencode/plugin")
const ui = require("@opencode/ui")
const marks = require("./marks.js")

/** @typedef {import("./marks.js").Mark} Mark */

const YELLOW = "status-warning"

module.exports = plugin.defineWindow((ctx) => {
  const Dialog = ctx.GetService("Dialog")
  const Sessions = ctx.GetService("Sessions")
  const Tabs = ctx.GetService("Tabs")
  const Marks = marks.open(ctx.GetService("Store"))

  /**
   * The chat a session belongs to: its root, as its tab holds it.
   * @param {Session | null} session
   * @returns {Mark | null}
   */
  function chatOf(session) {
    let s = session
    while (s?.parentId) s = Sessions.Get(s.parentId, s.serverId) ?? null
    return s ? { server: s.serverId, id: s.id, title: s.title } : null
  }

  const routed = () => chatOf(Sessions.Routed())

  /** @param {import("./marks.js").Kind} kind */
  function marked(kind) {
    const chat = routed()
    return chat !== null && Marks.has(kind, chat.server, chat.id)
  }

  /** @param {import("./marks.js").Kind} kind */
  function toggle(kind, chat = routed()) {
    if (chat) Marks.toggle(kind, chat)
  }

  let order = marks.START

  /** @param {"tabs" | "pins"} type */
  function arrange(type) {
    const tabs = Tabs.List().map((t) => ({ id: t.id, mark: t.kind === "session" && t.sessionId ? marks.key(t.server, t.sessionId) : null }))
    const next = marks.step(order, { type, tabs, pins: Marks.pins() })
    order = next.state
    for (const move of next.effects.moves) Tabs.Move(move.id, move.index)
    if (next.effects.pins) Marks.reorderPins(next.effects.pins)
  }

  Tabs.Changed.Connect(() => arrange("tabs"))
  Marks.Changed.Connect(() => arrange("pins"))
  arrange("pins")

  Sessions.Changed.Connect((s) => {
    if (!s.parentId) Marks.retitle(s.serverId, s.id, s.title)
  })

  // One bound toggle per mark, so a rebinding covers both ways. The palette lists whichever entry applies; a hidden
  // command's keybind still works.
  /** @type {[import("./marks.js").Kind, string, string, string, string, string][]} */
  const commands = [
    ["pinned", "pin", "Pin chat", "unpin", "Unpin chat", "mod+alt+shift+p"],
    ["important", "important", "Mark chat important", "unimportant", "Unmark chat important", "mod+shift+i"],
  ]
  for (const [kind, on, onTitle, off, offTitle, bind] of commands) {
    ctx.AddCommand({ id: on, title: onTitle, section: "session", bind, requiresSession: true, hidden: () => marked(kind), run: () => toggle(kind) })
    ctx.AddCommand({ id: off, title: offTitle, section: "session", follows: `chat-marks.${on}`, requiresSession: true, hidden: () => !marked(kind), run: () => toggle(kind) })
  }

  ctx.AddCommand({
    id: "open",
    title: "Open a pinned or important chat",
    section: "navigation",
    keywords: "pinned important starred marked",
    enabled: () => Marks.list("pinned").length + Marks.list("important").length > 0,
    run: async () => {
      const pinned = Marks.list("pinned")
      const important = Marks.list("important").filter((m) => !Marks.has("pinned", m.server, m.id))
      /** @param {Mark} m @param {string} group */
      const option = (m, group) => ({
        value: marks.key(m.server, m.id),
        label: Sessions.Get(m.id, m.server)?.title || m.title || m.id,
        description: group === "Pinned" && Marks.has("important", m.server, m.id) ? "Important" : undefined,
        group,
      })
      const options = [...pinned.map((m) => option(m, "Pinned")), ...important.map((m) => option(m, "Important"))]
      const picked = await Dialog.SelectAsync({ title: "Pinned and important chats", options, placeholder: "Search" })
      const chat = [...pinned, ...important].find((m) => marks.key(m.server, m.id) === picked)
      if (chat) Tabs.Open({ server: chat.server, sessionId: chat.id })
    },
  })

  const header = ctx.AddSlot({
    id: "toggles",
    at: "session.header",
    render: (view, props) => {
      const chat = props.sessionId ? chatOf(Sessions.Get(props.sessionId)) : null
      if (!chat) return null
      const pinned = Marks.has("pinned", chat.server, chat.id)
      const important = Marks.has("important", chat.server, chat.id)
      const compact = props.compact === true
      return view.Memo("toggles", [chat.server, chat.id, pinned, important, compact].join("\n"), () =>
        ui.row({ key: "chat-marks", gap: 2, align: "center" }, [
          (!compact || pinned) &&
            ui.iconButton({
              key: "chat-marks-pin",
              icon: pinned ? "pin-filled" : "pin",
              label: pinned ? "Unpin chat" : "Pin chat",
              help: pinned ? "Unpin chat" : "Pin chat",
              keybind: "chat-marks.pin",
              color: pinned ? "icon-base" : "icon-weaker",
              onPress: () => toggle("pinned", chat),
            }),
          (!compact || important) &&
            ui.iconButton({
              key: "chat-marks-important",
              icon: important ? "star-filled" : "star",
              label: important ? "Unmark chat important" : "Mark chat important",
              help: important ? "Unmark important" : "Mark important",
              keybind: "chat-marks.important",
              color: important ? YELLOW : "icon-weaker",
              onPress: () => toggle("important", chat),
            }),
        ]),
      )
    },
  })
  Marks.Changed.Connect(() => header.Refresh())
})