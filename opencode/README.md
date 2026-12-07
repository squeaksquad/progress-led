# Progress LED for OpenCode Desktop

A port of [progress-led](../README.md) (a Claude Code mod) to OpenCode: an LED-style progress pill above the
session composer.

- **Task list.** Follows the session's todo list: `▮▮▮▮▮▮▯▯▯▯▯▯ 2/4 tasks · 50.0%`. Click the pill for
  every task, the one in progress, and each completion stamped with your local time. A list with nothing left
  to do leaves when you send the next message.
- **Timed jobs.** A shell command that has run 3 s gets a bar of its own; one that says how long it runs
  (`--seconds N`, `--duration N`, `soak N`, `sleep N`, `timeout N`) fills its bar by the clock and moves the
  task in progress. A duration may carry a unit (`sleep 5m`, `timeout 2h`, `--duration 90s`), and `sleep`
  adds up several (`sleep 1m 30s`). Quick commands stay out of the way; more than three jobs collapse to `+N more jobs`.
- **A tool for the agent.** `progress` lets the agent put up a bar for any long job, by time (`seconds`) or
  by count (`done` / `total`), and mark it finished.

With a Status plugin that provides `opencode-status.host` running, the progress shows in its status bar and panel
(drawn as LED segments) instead of a pill; the tokens are in `src/status-contract.ts`. Without one, the pill is as
described here.

The pill is drawn from the session's own tool calls (`todowrite`, `shell`, `progress`), so it keeps no state
of its own: it is right after a reload, and each session has its own.

## What differs from the Claude Code mod

- OpenCode gives a plugin a composer pill (text, an icon, and a menu of rows), not a free drawing area above
  the prompt. The bar is therefore the text form (`▮` / `▯`) and the full list is the pill's menu.
- The task list comes from OpenCode's `todowrite` tool, which is experimental and off by default. Turn it on
  with `"experimental": { "todo": true }` in `~/.config/opencode/opencode.json`. Without it the pill still
  shows jobs.
- OpenCode's todo list also has `cancelled`; a cancelled task counts as neither done nor owed.
- Shell commands run by subagents are not shown in the lead's session.

Built for OpenCode Desktop 2.4.5. The GUI plugin API is experimental, so a future update can break this plugin.

## Install

Add the absolute path to this folder to the `plugins` array in `~/.config/opencode/opencode.json`, then check
**Settings → Extensions → Plugins**. The built `dist/` is what the desktop app loads.

## Develop

```sh
npm ci
npm test
npm run build
```

`src/progress.ts` holds the logic and has no OpenCode imports; `src/gui.tsx` is the desktop part and
`src/index.ts` the server part that adds the `progress` tool.

## License

MIT, like the original.
