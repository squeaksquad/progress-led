import { Plugin } from "@opencode/plugin"

// The server part only adds the `progress` tool. The desktop part reads its calls from the session's
// timeline and draws them, so the tool itself keeps no state.
export default Plugin.define({
  id: "opencode-progress-led",
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: "progress",
        description:
          "Show progress of a long-running job (a timed test, a soak, a multi-step run) on the progress pill above " +
          "the prompt. Call it when the job starts, with `label` and either `seconds` (its expected length) or " +
          "`total` (steps); again with `done` as steps finish; and with `finished: true` when it ends. Reuse the " +
          "same `id` (default: the label) for one job.",
        input: {
          type: "object",
          properties: {
            id: { type: "string", description: "Names the job across calls; default the label." },
            label: { type: "string", description: 'What the bar says, e.g. "integration tests, 6 min".' },
            seconds: { type: "number", description: "Expected length in seconds, for a timed job." },
            done: { type: "number", description: "Steps finished so far, for a counted job." },
            total: { type: "number", description: "Steps in all, for a counted job." },
            finished: { type: "boolean", description: "True when the job has ended." },
          },
          additionalProperties: false,
        },
        // A direct tool: a call made inside Code Mode would not show in the timeline the pill reads.
        options: { codemode: false },
        execute: async (input) => {
          const args = (input ?? {}) as { id?: unknown; label?: unknown; done?: unknown; total?: unknown; finished?: unknown }
          const name = typeof args.label === "string" ? args.label : typeof args.id === "string" ? args.id : "job"
          const counted =
            typeof args.done === "number" && typeof args.total === "number" && args.total > 0
              ? ` at ${Math.round(Math.min(1, Math.max(0, args.done / args.total)) * 100)}%`
              : ""
          return { content: args.finished === true ? `Progress shown: ${name} finished.` : `Progress shown: ${name}${counted}.` }
        },
      })
    })
  },
})
