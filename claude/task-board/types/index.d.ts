export type Card = { id: string; title: string; status: string; repo: string; agent: string; waitsFor: string }
export type Board = { counts: Record<string, number>; cards: Card[]; checkedAt: string; error: string }
// What the pane shows under a card, from events.jsonl and metrics.jsonl: a running card's seconds so far, its agent's
// usual and slow seconds (bin/task slow_threshold), an In review card's verdict and PR, a Blocked card's reason and,
// when it is known, what to do about it (`step`). `since`: when an In review or Blocked card came there (ms), and
// `waiting`, the seconds since; both missing when this machine's events do not say.
export type Detail = {
  elapsed?: number; usual?: number | null; limit?: number; verdict?: string; pr?: string; reason?: string; step?: string
  since?: number; waiting?: number
}
export type Details = Record<string, Detail>

declare module 'claude-code' {
  interface PluginState {
    // shipHidden: the ship above the list is hidden (kept in $.store too); badges: the ids of the achievements
    // unlocked so far (hooks/badges.ts BADGES), kept in $.store so a toast is never shown twice; folded: the keys of the
    // groups folded (kept in $.store too), or null before the person pressed a heading (hooks/panel.ts GROUPS defaults)
    'task-board': { board: Board | null; details: Details; shipHidden: boolean; badges: string[]; folded: string[] | null }
  }
}
