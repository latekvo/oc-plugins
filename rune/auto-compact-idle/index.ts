// Compacts a session left idle until just before its prompt cache expires, as Claude Code's idle compaction does, so the
// next prompt sends a summary instead of re-reading the whole conversation. Options are in the README.
import { Plugin } from "@opencode/plugin/effect"
import { Cause, Clock, DateTime, Duration, Effect, FiberMap, Stream } from "effect"

type Context = Plugin.Context
type SessionID = Parameters<Context["session"]["get"]>[0]["sessionID"]
type Message = Effect.Success<ReturnType<Context["session"]["context"]>>[number]
type Assistant = Extract<Message, { readonly type: "assistant" }>
type ModelRef = Assistant["model"]

// Claude Code 2.1.326 (`idleCompaction`) fires at 90% of the cache's lifetime and gives up on a timer that fired over a
// minute late, as after the machine slept, since the cache may be gone by then.
const SHARE = 0.9
const LATE = 60_000
// What OpenCode assumes for a model without `cache.ttl` (packages/core/src/session/compaction.ts).
const FALLBACK_TTL = 5 * 60_000
// Claude Code asks for the one-hour cache on Agent SDK turns within a subscription's plan usage.
const DEFAULT_TTL: Readonly<Record<string, string>> = { "claude-agent": "1h" }
// How far back a restart looks for sessions that may still be waiting.
const SCAN_WINDOW = 25 * 3_600_000

const UNITS = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 }

const duration = (value: unknown) => {
  const match = typeof value === "string" ? value.match(/^(\d+(?:\.\d+)?)(ms|s|m|h|d)$/) : null
  return match ? Number(match[1]) * UNITS[match[2] as keyof typeof UNITS] : undefined
}

const millis = (value: DateTime.DateTime) => DateTime.toEpochMillis(value)

const size = (tokens: NonNullable<Assistant["tokens"]>) =>
  tokens.input + tokens.cache.read + tokens.cache.write + tokens.output

type Plan =
  | { readonly _tag: "Armed"; readonly anchor: string; readonly at: number; readonly tokens: number }
  | { readonly _tag: "Skipped"; readonly reason: string }

const skipped = (reason: string): Plan => ({ _tag: "Skipped", reason })

export default Plugin.define({
  id: "oc-plugins.auto-compact-idle",
  effect: Effect.fn(function* (ctx) {
    const options = ctx.options
    const validTokens = typeof options.minTokens === "number" && options.minTokens >= 0
    const minTokens = validTokens ? options.minTokens : 200_000
    const minTtl = duration(options.minTtl) ?? 3_600_000
    const custom: Record<string, unknown> = typeof options.ttl === "object" && options.ttl !== null ? options.ttl : {}
    const ttls: Record<string, unknown> = { ...DEFAULT_TTL, ...custom }
    const invalid = [
      ...(options.minTokens !== undefined && !validTokens ? ["minTokens"] : []),
      ...(options.minTtl !== undefined && duration(options.minTtl) === undefined ? ["minTtl"] : []),
      ...Object.keys(custom)
        .filter((key) => duration(custom[key]) === undefined)
        .map((key) => `ttl.${key}`),
    ]
    if (invalid.length) yield* Effect.logWarning("auto-compact-idle: ignoring invalid options", { invalid })

    const lifetime = Effect.fn("AutoCompactIdle.lifetime")(function* (model: ModelRef) {
      const configured = duration(ttls[`${model.providerID}/${model.id}`] ?? ttls[model.providerID])
      if (configured !== undefined) return configured
      const info = (yield* ctx.model.list()).data.find(
        (item) => item.providerID === model.providerID && item.id === model.id,
      )
      return duration(info?.settings?.cache?.ttl) ?? FALLBACK_TTL
    })

    // The latest response anchors the timer: its request is when the cache was last read or written.
    const plan = Effect.fn("AutoCompactIdle.plan")(function* (sessionID: SessionID) {
      const session = yield* ctx.session.get({ sessionID })
      // A subagent reports back to its parent and is rarely resumed.
      if (session.parentID) return skipped("subagent session")
      if (session.time.archived) return skipped("archived")
      const messages = yield* ctx.session.context({ sessionID })
      const anchor = messages.findLast(
        (message): message is Assistant => message.type === "assistant" && message.tokens !== undefined,
      )
      if (!anchor?.tokens) return skipped("no response since the last compaction")
      const sent = millis(anchor.time.created)
      // Messages kept verbatim beside a summary are older than the compaction.
      if (messages.some((message) => message.type === "compaction" && millis(message.time.created) >= sent))
        return skipped("already compacted")
      const tokens = size(anchor.tokens)
      if (tokens < minTokens) return skipped(`${tokens} tokens, below ${minTokens}`)
      const ttl = yield* lifetime(anchor.model)
      if (ttl < minTtl) return skipped(`cache lasts ${ttl / 1000}s, less than ${minTtl / 1000}s`)
      return { _tag: "Armed", anchor: anchor.id, at: sent + ttl * SHARE, tokens } satisfies Plan
    })

    const timers = yield* FiberMap.make<SessionID>()
    // The response each session was last compacted after, so one response never compacts twice.
    const compacted = new Map<SessionID, string>()

    const fire = Effect.fn("AutoCompactIdle.fire")(function* (sessionID: SessionID, anchor: string) {
      const current = yield* plan(sessionID)
      if (current._tag === "Skipped" || current.anchor !== anchor || compacted.get(sessionID) === anchor)
        return yield* Effect.logDebug("auto-compact-idle: not compacting", { sessionID, plan: current })
      const now = yield* Clock.currentTimeMillis
      if (now - current.at > LATE)
        return yield* Effect.logInfo("auto-compact-idle: timer fired too late; the cache may be gone", { sessionID })
      const session = yield* ctx.session.get({ sessionID })
      const { busy, idle } = session.time
      if (busy && (!idle || millis(busy) > millis(idle)))
        return yield* Effect.logDebug("auto-compact-idle: session is running", { sessionID })
      compacted.set(sessionID, anchor)
      // A steered compaction goes before a prompt sent while it is admitted, so that prompt runs on the summary.
      yield* ctx.session.compact({ sessionID, delivery: "steer" })
      yield* Effect.logInfo("auto-compact-idle: compacting before the prompt cache expires", {
        sessionID,
        tokens: current.tokens,
      })
    })

    const arm = (sessionID: SessionID) =>
      Effect.gen(function* () {
        const next = yield* plan(sessionID)
        if (next._tag === "Skipped") {
          yield* FiberMap.remove(timers, sessionID)
          return yield* Effect.logDebug("auto-compact-idle: not scheduled", { sessionID, reason: next.reason })
        }
        if (compacted.get(sessionID) === next.anchor) return
        const now = yield* Clock.currentTimeMillis
        if (now - next.at > LATE)
          return yield* Effect.logDebug("auto-compact-idle: cache already expired", { sessionID })
        // Uninterruptible, so a step starting just as it compacts doesn't cut it off between admitting and logging.
        yield* FiberMap.run(
          timers,
          sessionID,
          Effect.sleep(Duration.millis(Math.max(0, next.at - now))).pipe(
            Effect.andThen(Effect.uninterruptible(fire(sessionID, next.anchor))),
          ),
        )
        yield* Effect.logInfo("auto-compact-idle: scheduled", {
          sessionID,
          at: new Date(next.at).toISOString(),
          tokens: next.tokens,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning("auto-compact-idle: failed to schedule", { sessionID, cause }),
        ),
      )

    yield* ctx.event
      .subscribe({
        types: [
          "session.execution.succeeded",
          "session.execution.failed",
          "session.execution.interrupted",
          "session.step.started",
          "session.archived",
          "session.deleted",
        ],
      })
      .pipe(
        Stream.runForEach((event) => {
          const sessionID = event.data.sessionID
          switch (event.type) {
            case "session.execution.succeeded":
            case "session.execution.failed":
            case "session.execution.interrupted":
              return arm(sessionID)
            case "session.step.started":
              return FiberMap.remove(timers, sessionID)
            default:
              compacted.delete(sessionID)
              return FiberMap.remove(timers, sessionID)
          }
        }),
        Effect.forkScoped({ startImmediately: true }),
      )

    // Timers don't survive a restart or a plugin reload, so pick up sessions that are still waiting.
    yield* Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const { data } = yield* ctx.session.list({ parentID: null, archived: false, limit: 100 })
      for (const session of data) {
        if (now - millis(session.time.updated) > SCAN_WINDOW) break
        if (
          session.location.directory !== ctx.location.directory ||
          session.location.workspaceID !== ctx.location.workspaceID
        )
          continue
        const ttl = session.model ? yield* lifetime(session.model) : Number.POSITIVE_INFINITY
        const ended = millis(session.time.idle ?? session.time.updated)
        if (ttl >= minTtl && ended + ttl * SHARE + LATE >= now) yield* arm(session.id)
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("auto-compact-idle: failed to resume timers", { cause }),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})
