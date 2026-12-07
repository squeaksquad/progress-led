import assert from "node:assert/strict"
import { test } from "node:test"
import {
  applyProgress,
  clockText,
  commandSeconds,
  derive,
  ledText,
  localTime,
  segments,
  sweep,
  toolName,
  view,
  type Entry,
  type ToolCall,
} from "./progress.ts"

const T0 = Date.UTC(2026, 9, 29, 14, 41)
const MIN = 60_000

const call = (name: string, input: unknown, at: number, overrides: Partial<ToolCall> = {}): Entry => ({
  kind: "tool",
  call: { id: `call-${name}-${at}`, name, status: "completed", input, created: at, ran: at, completed: at, ...overrides },
})
const todos = (statuses: Record<string, string>, at: number) =>
  call("todowrite", { todos: Object.entries(statuses).map(([content, status]) => ({ content, status })) }, at)
const user = (at: number): Entry => ({ kind: "user", at })

test("the bar lights the share of its segments, as text", () => {
  assert.equal(ledText(segments(0.5, 12)), "▮".repeat(6) + "▯".repeat(6))
  assert.equal(ledText(segments(0, 4)), "▯▯▯▯")
  assert.equal(ledText(segments(2, 4)), "▮▮▮▮")
  assert.equal(ledText(sweep(0, 4)), "▮▯▯▯")
  assert.equal(ledText(sweep(4000, 4)), "▯▯▮▯")
})

test("a command says how long it runs, or does not", () => {
  assert.equal(commandSeconds("pytest --seconds 90"), 90)
  assert.equal(commandSeconds("bench --duration=300"), 300)
  assert.equal(commandSeconds("sleep 30 && echo ok"), 30)
  assert.equal(commandSeconds("timeout 120 npm test"), 120)
  assert.equal(commandSeconds("sleep 0.5"), 0.5)
  assert.equal(commandSeconds("npm test"), null)
})

test("a command's duration may carry a unit", () => {
  assert.equal(commandSeconds("sleep 5m"), 300)
  assert.equal(commandSeconds("timeout 2h npm test"), 7200)
  assert.equal(commandSeconds("bench --duration=90s"), 90)
  assert.equal(commandSeconds("bench --duration 1.5m"), 90)
  assert.equal(commandSeconds("sleep 1m 30s && echo ok"), 90)
  assert.equal(commandSeconds("soak 1d"), 86400)
  assert.equal(commandSeconds("sleep 0.5"), 0.5)
  assert.equal(commandSeconds("sleep 0"), null)
  assert.equal(commandSeconds("sleep $DELAY"), null)
  assert.equal(commandSeconds("sleep 5min"), null)
  assert.equal(commandSeconds("sleep 1m abc"), null)
  assert.equal(commandSeconds("sleep 10 20x"), null)
  assert.equal(commandSeconds("sleep 5 > /dev/null; echo ok"), 5)
  assert.equal(commandSeconds("pytest --seconds 90"), 90)
  assert.equal(commandSeconds("npm test"), null)
})

test("clock and tool names read plainly", () => {
  assert.equal(clockText(75), "1:15")
  assert.equal(clockText(3725), "1:02:05")
  assert.equal(toolName("mcp__opencode__shell"), "shell")
  assert.equal(toolName("todowrite"), "todowrite")
})

test("the pill follows the task list and stamps completions in local time", () => {
  const entries = [
    user(T0),
    todos({ "Read the plan": "in_progress", "Make the change": "pending", "Run the tests": "pending", Commit: "pending" }, T0 + MIN),
    todos({ "Read the plan": "completed", "Make the change": "in_progress", "Run the tests": "pending", Commit: "pending" }, T0 + 2 * MIN),
    todos({ "Read the plan": "completed", "Make the change": "completed", "Run the tests": "in_progress", Commit: "pending" }, T0 + 5 * MIN),
  ]
  const { pill, ticking } = view(derive(entries, true), T0 + 6 * MIN)
  assert.equal(ticking, false)
  assert.equal(pill?.label, `${"▮".repeat(6)}${"▯".repeat(6)} 2/4 tasks · 50.0%`)
  assert.equal(pill?.title, "Progress · Run the tests")
  assert.deepEqual(
    pill?.rows.map((row) => [row.label, row.detail, row.icon]),
    [
      ["1. Read the plan", `done ${localTime(T0 + 2 * MIN)}`, "circle-check"],
      ["2. Make the change", `done ${localTime(T0 + 5 * MIN)}`, "circle-check"],
      ["3. Run the tests", "in progress", "arrow-right"],
      ["4. Commit", undefined, "dash"],
    ],
  )
})

test("a failed or unfinished todowrite call changes nothing, and cancelled tasks are not owed", () => {
  const entries = [
    todos({ a: "completed", b: "pending", c: "cancelled" }, T0),
    call("todowrite", { todos: [{ content: "a", status: "pending" }] }, T0 + MIN, { status: "error" }),
    call("todowrite", '{"todos":[', T0 + MIN, { status: "streaming" }),
  ]
  assert.equal(view(derive(entries, true), T0 + 2 * MIN).pill?.label.endsWith("1/2 tasks · 50.0%"), true)
})

test("a finished list leaves when the user speaks again, an open one stays", () => {
  const finished = [todos({ a: "completed", b: "completed" }, T0)]
  assert.equal(view(derive(finished, false), T0 + MIN).pill?.tone, "success")
  assert.equal(view(derive([...finished, user(T0 + MIN)], false), T0 + 2 * MIN).pill, undefined)
  const open = [todos({ a: "completed", b: "pending" }, T0), user(T0 + MIN)]
  assert.notEqual(view(derive(open, false), T0 + 2 * MIN).pill, undefined)
})

test("a slow shell command earns a row after three seconds; a quick one leaves no trace", () => {
  const running = [call("shell", { command: "npm test", description: "Run the tests" }, T0, { status: "running", completed: undefined })]
  assert.deepEqual(view(derive(running, true), T0 + 1000), { pill: undefined, ticking: true })
  const shown = view(derive(running, true), T0 + 10_000).pill
  assert.equal(shown?.icon, "clock")
  assert.equal(shown?.tone, "warning")
  assert.equal(shown?.label.endsWith("Run the tests · 0:10 elapsed"), true)

  const quick = [call("bash", { command: "ls" }, T0, { completed: T0 + 200 })]
  assert.deepEqual(view(derive(quick, true), T0 + 1000), { pill: undefined, ticking: false })

  const slow = [call("shell", { command: "npm test" }, T0, { completed: T0 + 42_000 })]
  const done = view(derive(slow, true), T0 + 50_000)
  assert.equal(done.pill?.rows[0]?.detail, `done ${localTime(T0 + 42_000)} · took 0:42`)
  assert.equal(done.pill?.rows[0]?.tone, "success")
  assert.deepEqual(view(derive(slow, true), T0 + 42_000 + 20_000), { pill: undefined, ticking: false })
})

test("a timed command fills its bar by the clock, and moves the task in progress", () => {
  const entries = [
    todos({ soak: "in_progress", report: "pending" }, T0),
    call("shell", { command: "./soak --seconds 120" }, T0, { status: "running", completed: undefined }),
  ]
  const { pill, ticking } = view(derive(entries, true), T0 + 60_000)
  assert.equal(ticking, true)
  assert.equal(pill?.label.endsWith("0/2 tasks · 25.0%"), true)
  assert.equal(pill?.rows[0]?.label, "▮▮▮▮▮▯▯▯▯▯ ./soak --seconds 120")
  assert.equal(pill?.rows[0]?.detail, `1:00 / 2:00 · ends ${localTime(T0 + 120_000)}`)
})

test("a background command is followed only when it says how long it runs", () => {
  const silent = [call("shell", { command: "npm run dev", background: true }, T0)]
  assert.deepEqual(derive(silent, true).jobs, [])
  const timed = derive([call("shell", { command: "sleep 60", background: true }, T0)], false).jobs
  assert.equal(timed.length, 1)
  assert.equal(timed[0]?.finishedAt, null)
})

test("a foreground command left running in a stopped session was interrupted", () => {
  const entries = [call("shell", { command: "npm test" }, T0, { status: "running", completed: undefined })]
  assert.deepEqual(derive(entries, false).jobs, [])
})

test("the progress tool reports a counted job, updates it by id, and finishes it", () => {
  const entries = [
    call("progress", { label: "migrate tables", total: 8 }, T0),
    call("mcp__opencode__progress", { id: "migrate tables", done: 2 }, T0 + 30_000),
  ]
  const { pill } = view(derive(entries, true), T0 + 40_000)
  assert.equal(pill?.rows.length, 1)
  assert.equal(pill?.rows[0]?.label, "▮▮▮▯▯▯▯▯▯▯ migrate tables")
  assert.equal(pill?.rows[0]?.detail, "2/8 · 0:40")

  const finished = [...entries, call("progress", { id: "migrate tables", done: 8, finished: true }, T0 + 90_000)]
  assert.equal(view(derive(finished, true), T0 + 95_000).pill?.rows[0]?.detail, `done ${localTime(T0 + 90_000)} · took 1:30`)
})

test("a reported job past its length says how far over, and is forgotten in the end", () => {
  const jobs = applyProgress([], { label: "integration tests", seconds: 60 }, T0, "job-1")
  const over = view({ tasks: [], jobs }, T0 + 90_000).pill
  assert.equal(over?.rows[0]?.detail, "1:30 / 1:00 · over by 0:30")
  assert.equal(view({ tasks: [], jobs }, T0 + 60_000 + 31 * MIN).pill, undefined)
})

test("more than three jobs collapse to a count", () => {
  const jobs = [1, 2, 3, 4, 5].flatMap((n) => applyProgress([], { label: `job ${n}`, total: 10, done: n }, T0 + n, `job-${n}`))
  const { pill } = view({ tasks: [], jobs }, T0 + 10_000)
  assert.equal(pill?.rows.length, 4)
  assert.equal(pill?.rows[3]?.label, "+2 more jobs")
  assert.equal(pill?.label.endsWith("· +4"), true)
})

test("the pill and its rows carry their bar as a share and their words without it", () => {
  const counted = [
    call("progress", { label: "migrate tables", total: 8 }, T0),
    call("progress", { id: "migrate tables", done: 2 }, T0 + 30_000),
  ]
  const { pill } = view(derive(counted, true), T0 + 40_000)
  assert.equal(pill?.share, 0.25)
  assert.equal(pill?.text, "migrate tables · 2/8 · 0:40")
  assert.equal(pill?.rows[0]?.text, "migrate tables")
  assert.equal(pill?.rows[0]?.share, 0.25)

  const untimed = derive([call("shell", { command: "npm test" }, T0, { status: "running", completed: undefined })], true)
  const running = view(untimed, T0 + 10_000).pill
  assert.equal(running?.share, null)
  assert.equal(running?.rows[0]?.share, null)

  const tasks = derive([todos({ a: "completed", b: "in_progress", c: "pending", d: "pending" }, T0)], true)
  const listed = view(tasks, T0 + 1000).pill
  assert.equal(listed?.share, 0.25)
  assert.equal(listed?.text, "1/4 tasks · 25.0%")
  assert.equal(listed?.rows[0]?.text, "1. a")
  assert.equal(listed?.rows[0]?.share, undefined)
})
