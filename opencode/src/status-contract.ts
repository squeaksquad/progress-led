// The tokens other plugins use to report into the Status plugin. Tokens are plain { kind, id } objects, so a
// plugin can import this file by path or keep a verbatim copy of it; only the ids have to match.
import { Contract, Registry, type MountedSession } from "@opencode/plugin/gui"

export type StatusTone = "success" | "warning" | "danger"

export interface StatusRow {
  readonly id: string
  readonly label: string
  /** Muted second line. */
  readonly detail?: string
  /** An app icon name, or one of the contributing plugin's `ctx.icons` names. */
  readonly icon?: string
  readonly tone?: StatusTone
  /** Draws an LED bar: 0..1 fills it, null shows an indeterminate sweep, undefined draws none. */
  readonly bar?: number | null
  readonly run?: () => void
}

export interface StatusView {
  /** Full one-line summary; the panel's section heading line. */
  readonly label: string
  /** Shorter text for the bottom status bar; defaults to `label`. */
  readonly short?: string
  readonly icon?: string
  readonly tone?: StatusTone
  /** Section title in the panel, e.g. "Claude usage". */
  readonly title: string
  readonly bar?: number | null
  readonly rows?: readonly StatusRow[]
}

export interface StatusInput {
  /** The routed session; undefined on Home and drafts. */
  readonly session: MountedSession | undefined
}

export interface StatusSection {
  readonly id: string
  /** Lower first. Suggested: usage 10–20, delegations 30, message times 40, progress 50. */
  readonly order?: number
  show(input: StatusInput): StatusView | undefined
}

export const StatusSection = Registry.define<StatusSection>("opencode-status.section")

/** Provided while the Status plugin runs. Contributors hide their own composer pills while it is active. */
export interface StatusHost {
  /** Opens the Status panel for the routed session, scrolled to a section when given. */
  open(section?: string): void
}

export const StatusHost = Contract.define<StatusHost, "opencode-status.host">("opencode-status.host")
