// The logic of the progress pill, kept free of OpenCode and Solid so it can be tested with plain node.
// Everything is derived from a session's own tool calls: nothing is stored.

export type Task = {
  content: string
  status: "pending" | "in_progress" | "completed" | "cancelled"
  /** Milliseconds since the epoch when it was first seen completed; null until then. */
  completedAt: number | null
}

/** A timed or counted job: a test run, a soak, a long command. */
export type Job = {
  id: string
  label: string
  startedAt: number
  /** Expected length; null when only the elapsed time is known. */
  seconds: number | null
  /** Counted progress, when the job reports steps rather than time. */
  done: number | null
  total: number | null
  /** When it ended; null while it runs. */
  finishedAt: number | null
  source: "tool" | "shell"
}

/** One tool call of the session, as the timeline holds it. */
export type ToolCall = {
  id: string
  name: string
  status: "streaming" | "running" | "completed" | "error"
  input: unknown
  created: number
  ran?: number
  completed?: number
}

/** What the session did, oldest first: its tool calls and the moments the user spoke. */
export type Entry = { kind: "tool"; call: ToolCall } | { kind: "user"; at: number }

export type State = { tasks: Task[]; jobs: Job[] }

export type Tone = "success" | "warning" | "danger"
/** `text` is the label without its LED text, and `share` the bar it stands for (null: running, length unknown), for hosts that draw the bar themselves. */
export type Row = { id: string; label: string; text?: string; share?: number | null; detail?: string; icon?: RowIcon; tone?: Tone }
export type RowIcon = "circle-check" | "arrow-right" | "dash" | "circle-ban-sign" | "terminal" | "clock"
export type Pill = { label: string; text: string; share: number | null; icon: "checklist" | "clock"; tone?: Tone; title: string; rows: Row[] }

export const PROGRESS_TOOL = "progress"
const TODO_TOOLS = new Set(["todowrite"])
const SHELL_TOOLS = new Set(["shell", "bash"])

const PILL_CELLS = 12
const ROW_CELLS = 10
const SHOWN_JOBS = 3
const SHOWN_TASKS = 30
const LABEL_CHARS = 56
const PILL_LABEL_CHARS = 28
// A finished job stays on the pill this long.
const KEEP_FINISHED_MS = 20_000
// A shell command gets a row only once it has run this long, and leaves no trace if it ended sooner
// than QUICK_MS: quick commands are the work, not the news.
const SHOW_AFTER_MS = 3_000
const QUICK_MS = 5_000
/** The share of one task a timed job can fill: the task is done when the list says so, not when the clock runs out. */
const TASK_SHARE_CAP = 0.9
/** A reported job this far past its length (or this long without a length) was forgotten, and leaves. */
const OVERRUN_GRACE_MS = 30 * 60_000
const UNTIMED_STALE_MS = 6 * 60 * 60_000

const STATUSES = ["pending", "in_progress", "completed", "cancelled"] as const

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

/** A tool's name without the prefix another harness may put before it. */
export const toolName = (name: string) => name.replace(/^mcp__[A-Za-z0-9-]+__/, "")

/** The task list after one todowrite call: a task already completed under the same words keeps its time. */
export function applyTodos(list: Task[], todos: unknown, at: number): Task[] {
  if (!Array.isArray(todos)) return list
  return todos.flatMap((item) => {
    const todo = record(item)
    if (!todo || typeof todo.content !== "string" || todo.content === "") return []
    const content = todo.content
    const status = STATUSES.find((s) => s === todo.status) ?? "pending"
    const before = list.find((t) => t.content === content && t.completedAt !== null)
    return [{ content, status, completedAt: status === "completed" ? (before?.completedAt ?? at) : null }]
  })
}

/** The unit of a duration: `s` is seconds, `m` minutes, `h` hours, `d` days; no unit is seconds. */
const UNIT_SECONDS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }

/** How long one duration token runs, in seconds: `30`, `1.5m`, `2h`. Null when it is not a duration. */
const durationSeconds = (token: string): number | null => {
  const match = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(token)
  if (!match) return null
  return Number(match[1]) * (UNIT_SECONDS[match[2]] ?? 1)
}

/** A single duration form's value: null unless the token is a duration longer than zero. */
const singleDuration = (match: RegExpExecArray): number | null => {
  const seconds = durationSeconds(match[1])
  return seconds !== null && seconds > 0 ? seconds : null
}

/**
 * How long a shell command says it runs, in seconds: `--seconds N`, `--duration N`,
 * `soak N`, `sleep N`, `timeout N`. Durations may carry a unit (s, m, h, d) and may be
 * decimals; `sleep` adds up its durations, as the real command does. `--seconds` is
 * seconds only. Null when it does not say.
 */
export function commandSeconds(command: string): number | null {
  // A duration number, and the same with its optional unit captured apart. The unit must end the
  // token, so `sleep 5min` and `timeout 10x` are not durations.
  const number = String.raw`\d+(?:\.\d+)?`
  const duration = String.raw`${number}[smhd]?(?![\w.])`
  // `--seconds` stays seconds only: a whole or decimal number, no unit suffix.
  const secondsOnly = new RegExp(String.raw`--seconds[ =](${number})(?![\w.])`)
  // `sleep` accepts several durations and adds them up. Every argument up to the end of the command
  // (a separator, a redirection, a comment) must be a duration: the real command refuses the rest.
  const sleeps = /\bsleep((?:[ \t]+[^\s;&|()<>#]+)*)/
  const patterns: [RegExp, (match: RegExpExecArray) => number | null][] = [
    [secondsOnly, (match) => { const value = Number(match[1]); return value > 0 ? value : null }],
    [new RegExp(String.raw`--duration[ =](${duration})`), singleDuration],
    [new RegExp(String.raw`\bsoak (${duration})`), singleDuration],
    [
      sleeps,
      (match) => {
        const tokens = match[1].trim().split(/\s+/).filter((token) => token !== "")
        const values = tokens.map(durationSeconds)
        if (tokens.length === 0 || values.some((value) => value === null)) return null
        const total = values.reduce<number>((sum, value) => sum + (value ?? 0), 0)
        return total > 0 ? total : null
      },
    ],
    [new RegExp(String.raw`\btimeout (${duration})`), singleDuration],
  ]
  for (const [pattern, value] of patterns) {
    const match = pattern.exec(command)
    if (match) {
      const seconds = value(match)
      if (seconds !== null) return seconds
    }
  }
  return null
}

/** A job's progress from 0 to 1, or null when only its elapsed time is known. */
export function fraction(job: Job, at: number): number | null {
  if (job.finishedAt !== null) return 1
  if (job.total !== null && job.total > 0 && job.done !== null) return Math.min(1, Math.max(0, job.done / job.total))
  if (job.seconds !== null && job.seconds > 0) return Math.min(1, Math.max(0, (at - job.startedAt) / (job.seconds * 1000)))
  return null
}

/** A job the tool reported, merged into the list (a new one, or an update of its id). */
export function applyProgress(list: Job[], input: unknown, at: number, fallbackId: string): Job[] {
  const args = record(input) ?? {}
  const id = typeof args.id === "string" && args.id !== "" ? args.id : typeof args.label === "string" ? args.label : fallbackId
  const number = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null)
  const before = list.find((j) => j.id === id && j.finishedAt === null)
  const job: Job = {
    id,
    label: typeof args.label === "string" ? args.label : (before?.label ?? id),
    startedAt: before?.startedAt ?? at,
    seconds: number(args.seconds) ?? before?.seconds ?? null,
    done: number(args.done) ?? before?.done ?? null,
    total: number(args.total) ?? before?.total ?? null,
    finishedAt: args.finished === true ? at : null,
    source: "tool",
  }
  return [...list.filter((j) => j !== before), job]
}

/** The job a shell call stands for, or undefined when it is not worth following. */
export function shellJob(call: ToolCall, sessionRunning: boolean): Job | undefined {
  const args = record(call.input)
  if (!args || typeof args.command !== "string") return undefined
  const seconds = commandSeconds(args.command)
  const background = args.background === true
  // A background command is followed only when it says how long it runs: its call returns at once.
  if (background && seconds === null) return undefined
  const startedAt = call.ran ?? call.created
  const ended = call.status === "completed" || call.status === "error"
  // A foreground call still marked running in a session that has stopped was interrupted.
  if (!background && !ended && !sessionRunning) return undefined
  return {
    id: `shell-${call.id}`,
    label: (typeof args.description === "string" && args.description !== "" ? args.description : args.command).slice(0, 60),
    startedAt,
    seconds,
    done: null,
    total: null,
    finishedAt: !background && ended ? (call.completed ?? startedAt) : null,
    source: "shell",
  }
}

/** The task list and the jobs a session's history adds up to. */
export function derive(entries: readonly Entry[], sessionRunning: boolean): State {
  let tasks: Task[] = []
  let jobs: Job[] = []
  let listedAt = 0
  let spokeAt = 0
  let counter = 0
  for (const entry of entries) {
    if (entry.kind === "user") {
      spokeAt = Math.max(spokeAt, entry.at)
      continue
    }
    const call = entry.call
    if (call.status === "streaming") continue
    const name = toolName(call.name)
    const at = call.completed ?? call.ran ?? call.created
    if (TODO_TOOLS.has(name)) {
      if (call.status !== "completed") continue
      tasks = applyTodos(tasks, record(call.input)?.todos, at)
      listedAt = at
    } else if (name === PROGRESS_TOOL) {
      if (call.status === "error") continue
      counter += 1
      jobs = applyProgress(jobs, call.input, call.ran ?? call.created, `job-${counter}`)
    } else if (SHELL_TOOLS.has(name)) {
      const job = shellJob(call, sessionRunning)
      if (job) jobs.push(job)
    }
  }
  // A list with nothing left to do belongs to the request it was made for: it leaves when the user speaks again.
  const open = tasks.some((t) => t.status === "pending" || t.status === "in_progress")
  if (!open && spokeAt > listedAt) tasks = []
  return { tasks, jobs }
}

/** A reported job nobody marked finished: well past its length, or untimed and silent for hours. */
export function forgotten(job: Job, at: number): boolean {
  if (job.source !== "tool") return false
  if (job.seconds !== null && job.seconds > 0) return at > job.startedAt + job.seconds * 1000 + Math.max(OVERRUN_GRACE_MS, job.seconds * 1000)
  return at - job.startedAt > UNTIMED_STALE_MS
}

/** Timed shell jobs past their length are finished; finished jobs leave after a while. */
export function settle(list: Job[], at: number): Job[] {
  return list
    .map((j) =>
      j.finishedAt === null && j.source === "shell" && j.seconds !== null && at >= j.startedAt + j.seconds * 1000
        ? { ...j, finishedAt: j.startedAt + j.seconds * 1000 }
        : j,
    )
    .filter((j) => j.finishedAt === null || at - j.finishedAt < KEEP_FINISHED_MS)
    .filter((j) => j.finishedAt !== null || !forgotten(j, at))
    .filter((j) => !(j.source === "shell" && j.finishedAt !== null && j.finishedAt - j.startedAt < QUICK_MS))
    .slice(-20)
}

/**
 * The job rows worth a line: running ones first (oldest first), then finished ones (newest first),
 * a shell command only once it has run SHOW_AFTER_MS, at most SHOWN_JOBS; `hidden` counts the rest.
 */
export function visibleJobs(list: Job[], at: number): { shown: Job[]; hidden: number } {
  const worth = settle(list, at).filter((j) => j.source === "tool" || j.finishedAt !== null || at - j.startedAt >= SHOW_AFTER_MS)
  const running = worth.filter((j) => j.finishedAt === null).sort((a, b) => a.startedAt - b.startedAt)
  const finished = worth.filter((j) => j.finishedAt !== null).sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
  const ordered = [...running, ...finished]
  return { shown: ordered.slice(0, SHOWN_JOBS), hidden: Math.max(0, ordered.length - SHOWN_JOBS) }
}

/** A label cut to `chars`, with an ellipsis where it was cut. */
export function clip(text: string, chars = LABEL_CHARS): string {
  return text.length <= chars ? text : `${text.slice(0, chars - 1)}…`
}

/** A time of day in the viewer's own zone, e.g. "2:41 PM". */
export function localTime(ms: number): string {
  return new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
}

export function clockText(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const rest = String(s % 60).padStart(2, "0")
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${rest}` : `${m}:${rest}`
}

/** How brightly each of `cells` segments is lit, 0..1, for a bar at `share`. */
export function segments(share: number, cells: number): number[] {
  const lit = Math.min(1, Math.max(0, share)) * cells
  return Array.from({ length: cells }, (_, i) => Math.min(1, Math.max(0, lit - i)))
}

/** For a job with no known length: one segment lit, moving one step a second. */
export function sweep(at: number, cells: number): number[] {
  const step = Math.floor(at / 1000) % (2 * cells - 2)
  const index = step < cells ? step : 2 * cells - 2 - step
  return Array.from({ length: cells }, (_, i) => (i === index ? 1 : 0))
}

/** The LED bar as text: lit `▮`, unlit `▯`; a segment lit halfway or more counts. */
export function ledText(levels: number[]): string {
  return levels.map((level) => (level >= 0.5 ? "▮" : "▯")).join("")
}

const jobBar = (job: Job, at: number, cells: number) => {
  const share = fraction(job, at)
  return ledText(share === null ? sweep(at, cells) : segments(share, cells))
}

/** How a job stands, in words: its count or clock, and when it ends or ended. */
export function jobTiming(job: Job, at: number): string {
  const elapsed = ((job.finishedAt ?? at) - job.startedAt) / 1000
  if (job.finishedAt !== null) return `done ${localTime(job.finishedAt)} · took ${clockText(elapsed)}`
  if (job.total !== null && job.done !== null) return `${job.done}/${job.total} · ${clockText(elapsed)}`
  if (job.seconds === null) return `${clockText(elapsed)} elapsed`
  return elapsed > job.seconds
    ? `${clockText(elapsed)} / ${clockText(job.seconds)} · over by ${clockText(elapsed - job.seconds)}`
    : `${clockText(elapsed)} / ${clockText(job.seconds)} · ends ${localTime(job.startedAt + job.seconds * 1000)}`
}

const TASK_ICON: Record<Task["status"], RowIcon> = {
  completed: "circle-check",
  in_progress: "arrow-right",
  pending: "dash",
  cancelled: "circle-ban-sign",
}

/**
 * The pill for a state at a moment, or none when there is nothing to show. `ticking` asks for a redraw each
 * second: a job is running, waiting to earn its row, or about to leave.
 */
export function view(state: State, now: number): { pill: Pill | undefined; ticking: boolean } {
  const at = Math.max(now, ...state.jobs.map((j) => j.startedAt))
  const ticking = settle(state.jobs, at).length > 0
  const { shown, hidden } = visibleJobs(state.jobs, at)
  // Cancelled tasks are neither done nor owed.
  const counted = state.tasks.filter((t) => t.status !== "cancelled")
  if (counted.length === 0 && shown.length === 0) return { pill: undefined, ticking }

  const done = counted.filter((t) => t.status === "completed")
  const current = counted.find((t) => t.status === "in_progress")
  // The task in progress counts by its timed jobs' share, so the bar moves while they run.
  const active = settle(state.jobs, at).filter((j) => j.finishedAt === null)
  const shares = active.map((j) => fraction(j, at)).filter((s): s is number => s !== null)
  const partial = current !== undefined && shares.length > 0 ? Math.min(TASK_SHARE_CAP, ...shares) : 0
  const overall = counted.length === 0 ? 0 : (done.length + partial) / counted.length
  const busy = shown.some((j) => j.finishedAt === null)

  const first = shown[0]
  const text =
    counted.length > 0
      ? `${done.length}/${counted.length} tasks · ${(overall * 100).toFixed(1)}%`
      : first !== undefined
        ? `${clip(first.label, PILL_LABEL_CHARS)} · ${jobTiming(first, at)}${shown.length + hidden > 1 ? ` · +${shown.length + hidden - 1}` : ""}`
        : ""
  const share = counted.length > 0 ? overall : first !== undefined ? fraction(first, at) : null
  const label =
    counted.length > 0
      ? `${ledText(segments(overall, PILL_CELLS))} ${text}`
      : first !== undefined
        ? `${jobBar(first, at, PILL_CELLS)} ${text}`
        : ""

  const rows: Row[] = [
    ...shown.map((job) => ({
      id: job.id,
      label: `${jobBar(job, at, ROW_CELLS)} ${clip(job.label)}`,
      text: clip(job.label),
      share: fraction(job, at),
      detail: jobTiming(job, at),
      icon: (job.source === "shell" ? "terminal" : "clock") as RowIcon,
      tone: (job.finishedAt === null ? "warning" : "success") as Tone,
    })),
    ...(hidden > 0 ? [{ id: "jobs-more", label: `+${hidden} more jobs` }] : []),
    ...state.tasks.slice(0, SHOWN_TASKS).map((task, i) => ({
      id: `task-${i}`,
      label: `${i + 1}. ${clip(task.content)}`,
      text: `${i + 1}. ${clip(task.content)}`,
      detail:
        task.completedAt !== null
          ? `done ${localTime(task.completedAt)}`
          : task.status === "in_progress"
            ? "in progress"
            : task.status === "cancelled"
              ? "cancelled"
              : undefined,
      icon: TASK_ICON[task.status],
      tone: task.status === "completed" ? ("success" as const) : task.status === "in_progress" ? ("warning" as const) : undefined,
    })),
    ...(state.tasks.length > SHOWN_TASKS ? [{ id: "tasks-more", label: `+${state.tasks.length - SHOWN_TASKS} more tasks` }] : []),
  ]

  return {
    pill: {
      label,
      text,
      share,
      icon: counted.length > 0 ? "checklist" : "clock",
      tone: busy ? "warning" : counted.length > 0 && done.length === counted.length ? "success" : undefined,
      title: current !== undefined ? `Progress · ${clip(current.content, 40)}` : "Progress",
      rows,
    },
    ticking,
  }
}
