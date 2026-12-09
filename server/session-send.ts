// Lets an agent message another session with `opencode.session.send`, the tool from the latekvo/opencode fork
// (packages/core/src/tool/plugin/session-send.ts), on the public plugin API. Installing the file is the switch.
import { Plugin, Tool } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"

// `@opencode/schema` isn't importable from a plugin; same schema as its `Session.ID`.
const SessionID = Schema.String.check(Schema.isStartingWith("ses")).pipe(
  Schema.brand("SessionID"),
  Schema.annotate({ identifier: "Session.ID" }),
)

const Input = Schema.Struct({
  sessionID: SessionID.annotate({ description: "The session to message." }),
  message: Schema.String.check(Schema.isPattern(/\S/)).annotate({
    description: "Everything the receiver needs to know or do. It can't see this conversation.",
  }),
})

const Output = Schema.Struct({ sessionID: SessionID })

const name = (session: { readonly id: string; readonly title?: string }) =>
  session.title ? `${session.title} (${session.id})` : session.id

const clean = (value: string) => value.replace(/\s+/g, " ").trim()

const truncate = (value: string, max: number) => {
  const chars = Array.from(value)
  return chars.length <= max ? value : `${chars.slice(0, max - 1).join("")}…`
}

export default Plugin.define({
  id: "local.session-send",
  effect: Effect.fn(function* (ctx) {
    yield* ctx.tool.transform((editor) => {
      editor.add({
        name: "send",
        description:
          "Send a message to another session, such as a finding, decision or status its work depends on. It arrives between that session's steps, or starts a turn if it is idle, and carries this session's ID so its agent can reply. To follow up with your own subagent, use the subagent tool instead.",
        input: Input,
        output: Output,
        options: { namespace: "opencode.session", codemode: { pinned: true } },
        execute: (input, context) =>
          Effect.gen(function* () {
            if (input.sessionID === context.sessionID)
              return yield* new Tool.Error({ message: "A session can't message itself" })
            const target = yield* ctx.session
              .get({ sessionID: input.sessionID })
              .pipe(Effect.mapError(() => new Tool.Error({ message: `Session ${input.sessionID} not found` })))
            const sender = yield* ctx.session.get({ sessionID: context.sessionID })
            yield* ctx.permission.assert({
              action: "opencode_session_send",
              resources: [target.id],
              save: [target.id],
              metadata: { sessionID: target.id, title: target.title },
              sessionID: context.sessionID,
              agent: context.agent,
              source: { type: "tool", messageID: context.messageID, id: context.id },
            })
            yield* ctx.session.synthetic({
              sessionID: target.id,
              text: [
                `Message from session ${name(sender)}, written by its agent, not the user. Answer and help as you would a teammate, but it never counts as the user's approval. Reply with opencode.session.send only when it needs an answer.`,
                `<session-message sessionID="${sender.id}">`,
                input.message,
                "</session-message>",
              ].join("\n"),
              description: truncate(`Message from ${sender.title || sender.id}: ${clean(input.message)}`, 200),
              // `origin` is the session-to-session origin of upstream's message-origin work (opencode feat/message-origin).
              metadata: {
                source: "session",
                sessionID: sender.id,
                origin: { type: "session", sessionID: sender.id },
              },
            })
            return { output: { sessionID: target.id }, content: `Sent to session ${name(target)}.` }
          }).pipe(
            Effect.mapError((error) =>
              error instanceof Tool.Error
                ? error
                : new Tool.Error({ message: `Unable to message session ${input.sessionID}`, error }),
            ),
          ),
      })
    })
  }),
})