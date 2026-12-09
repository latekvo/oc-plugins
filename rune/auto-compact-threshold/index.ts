// Compacts a session once its context passes a set number of tokens, whatever the model's window. The compaction runs
// between steps, where OpenCode's own automatic compaction runs, or right after the turn when that was its last step.
import { Plugin } from "@opencode/plugin/effect"
import { Cause, Effect, Stream } from "effect"

type SessionID = Parameters<Plugin.Context["session"]["get"]>[0]["sessionID"]

// Claude Code compacts models with a 1M window near 400K tokens by default, to keep long sessions cheaper.
const DEFAULT_TOKENS = 400_000

/**
 * A session with no entry is watched. `Requested` waits for the compaction this plugin asked for. `Measuring` waits
 * for the first step after any compaction, whose size is what compacting leaves. `Stuck` holds a session that
 * compacting can't bring under the limit until another compaction ends. `Failed` holds one until its next turn.
 */
type Phase =
  | { readonly _tag: "Requested"; readonly inboxID?: string }
  | { readonly _tag: "Measuring" }
  | { readonly _tag: "Stuck" }
  | { readonly _tag: "Failed" }

type Event =
  | { readonly _tag: "Step"; readonly tokens: number }
  | { readonly _tag: "Requested"; readonly inboxID: string }
  | { readonly _tag: "RequestFailed" }
  | { readonly _tag: "Cancelled"; readonly inboxID: string }
  | { readonly _tag: "CompactionEnded" }
  | { readonly _tag: "CompactionFailed" }
  | { readonly _tag: "TurnStarted" }

type Effects = { readonly compact?: number; readonly warn?: string }

export default Plugin.define({
  id: "oc-plugins.auto-compact-threshold",
  effect: Effect.fn(function* (ctx) {
    const valid = typeof ctx.options.tokens === "number" && ctx.options.tokens > 0
    if (ctx.options.tokens !== undefined && !valid)
      yield* Effect.logWarning("auto-compact-threshold: ignoring an invalid tokens option", {
        tokens: ctx.options.tokens,
      })
    const limit: number = valid ? ctx.options.tokens : DEFAULT_TOKENS
    const phases = new Map<SessionID, Phase>()

    const step = (sessionID: SessionID, event: Event): Effects => {
      const phase = phases.get(sessionID)
      const watch = () => phases.delete(sessionID)
      switch (event._tag) {
        case "Step":
          if (phase && phase._tag !== "Measuring") return {}
          if (event.tokens < limit) {
            watch()
            return {}
          }
          if (phase?._tag === "Measuring") {
            phases.set(sessionID, { _tag: "Stuck" })
            return { warn: `compacting left ${event.tokens} tokens, not below ${limit}` }
          }
          phases.set(sessionID, { _tag: "Requested" })
          return { compact: event.tokens }
        case "Requested":
          if (phase?._tag === "Requested") phases.set(sessionID, { _tag: "Requested", inboxID: event.inboxID })
          return {}
        case "Cancelled":
          if (phase?._tag === "Requested" && phase.inboxID === event.inboxID) watch()
          return {}
        case "RequestFailed":
        case "CompactionFailed":
          if (phase?._tag !== "Requested") return {}
          phases.set(sessionID, { _tag: "Failed" })
          return { warn: "the compaction failed; retrying on the next turn" }
        case "CompactionEnded":
          phases.set(sessionID, { _tag: "Measuring" })
          return {}
        case "TurnStarted":
          if (phase?._tag === "Failed") watch()
          return {}
      }
    }

    const run = (sessionID: SessionID, event: Event): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        const effects = step(sessionID, event)
        if (effects.warn) yield* Effect.logWarning("auto-compact-threshold: " + effects.warn, { sessionID, limit })
        if (effects.compact === undefined) return
        yield* Effect.logInfo("auto-compact-threshold: compacting", { sessionID, tokens: effects.compact, limit })
        // A steered compaction is delivered before the next model call, or starts right away once the turn has ended.
        const item = yield* ctx.session
          .compact({ sessionID, delivery: "steer" })
          .pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning("auto-compact-threshold: failed to request compaction", { sessionID, cause }).pipe(
                    Effect.andThen(run(sessionID, { _tag: "RequestFailed" })),
                    Effect.as(undefined),
                  ),
            ),
          )
        if (item) yield* run(sessionID, { _tag: "Requested", inboxID: item.id })
      })

    yield* ctx.event
      .subscribe({
        types: [
          "session.step.ended",
          "session.inbox.cancelled",
          "session.compaction.ended",
          "session.compaction.failed",
          "session.execution.started",
          "session.deleted",
        ],
      })
      .pipe(
        Stream.runForEach((event) => {
          const sessionID = event.data.sessionID
          switch (event.type) {
            case "session.step.ended": {
              const { tokens } = event.data
              const size = tokens.input + tokens.cache.read + tokens.cache.write + tokens.output
              return run(sessionID, { _tag: "Step", tokens: size })
            }
            case "session.inbox.cancelled":
              return run(sessionID, { _tag: "Cancelled", inboxID: event.data.inboxID })
            case "session.compaction.ended":
              return run(sessionID, { _tag: "CompactionEnded" })
            case "session.compaction.failed":
              return run(sessionID, { _tag: "CompactionFailed" })
            case "session.execution.started":
              return run(sessionID, { _tag: "TurnStarted" })
            case "session.deleted":
              return Effect.sync(() => phases.delete(sessionID))
          }
        }),
        Effect.forkScoped({ startImmediately: true }),
      )
  }),
})
