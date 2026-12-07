import { ComposerPill, Plugin, type MountedSession } from "@opencode/plugin/gui"
import { createSignal } from "solid-js"
import { derive, view, type Entry, type Pill, type ToolCall } from "./progress.ts"
import { StatusHost, StatusSection, type StatusView } from "./status-contract.ts"

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
const number = (value: unknown) => (typeof value === "number" ? value : undefined)
const STATUSES = new Set(["streaming", "running", "completed", "error"])

// The session's messages as the entries the pill is derived from. Read by shape, not by type, so a message
// kind this plugin does not know is skipped instead of breaking the pill.
const timeOf = (entry: Entry) => (entry.kind === "user" ? entry.at : entry.call.created)

const entriesOf = (messages: readonly unknown[]): Entry[] =>
  messagesToEntries(messages).sort((a, b) => timeOf(a) - timeOf(b))

const messagesToEntries = (messages: readonly unknown[]): Entry[] =>
  messages.flatMap((item): Entry[] => {
    const message = record(item)
    if (!message) return []
    if (message.type === "user") {
      const at = number(record(message.time)?.created)
      return at === undefined ? [] : [{ kind: "user", at }]
    }
    if (message.type !== "assistant" || !Array.isArray(message.content)) return []
    return message.content.flatMap((content): Entry[] => {
      const part = record(content)
      const state = record(part?.state)
      const time = record(part?.time)
      const created = number(time?.created)
      if (!part || part.type !== "tool" || typeof part.name !== "string" || typeof part.id !== "string") return []
      if (!state || typeof state.status !== "string" || !STATUSES.has(state.status) || created === undefined) return []
      const call: ToolCall = {
        id: part.id,
        name: part.name,
        status: state.status as ToolCall["status"],
        input: state.input,
        created,
        ran: number(time?.ran),
        completed: number(time?.completed),
      }
      return [{ kind: "tool", call }]
    })
  })

export default Plugin.define({
  setup(ctx) {
    // The clock the pill draws with: moved once a second, and only while some session has a job to follow.
    const [now, setNow] = createSignal(Date.now())
    const ticking = new Map<string, boolean>()
    const timer = setInterval(() => {
      for (const wanted of ticking.values()) if (wanted) return void setNow(Date.now())
    }, 1000)

    const pillOf = (session: MountedSession): Pill | undefined => {
      const data = session.server.data
      const state = derive(entriesOf(data.session.message.list(session.id)), data.session.status(session.id) === "running")
      // now() is what redraws the pill each second; the wall clock keeps a first draw after a quiet spell honest.
      const result = view(state, Math.max(now(), Date.now()))
      ticking.set(session.key, result.ticking)
      return result.pill
    }

    // With the Status plugin running, progress shows in its bar and panel (drawn as real LEDs) instead of a pill.
    const host = ctx.use(StatusHost)
    const hosted = () => host().status === "active"

    ctx.add(ComposerPill, {
      id: "progress",
      show: (input) => (hosted() ? undefined : pillOf(input.session)),
    })

    ctx.add(StatusSection, {
      id: "progress",
      order: 50,
      show: (input): StatusView | undefined => {
        const pill = input.session && pillOf(input.session)
        if (!pill) return undefined
        return {
          label: pill.text,
          short: pill.text,
          icon: pill.icon,
          tone: pill.tone,
          title: pill.title,
          bar: pill.share,
          rows: pill.rows.map((row) => ({
            id: row.id,
            label: row.text ?? row.label,
            detail: row.detail,
            icon: row.icon,
            tone: row.tone,
            bar: row.share,
          })),
        }
      },
    })

    return () => clearInterval(timer)
  },
})
