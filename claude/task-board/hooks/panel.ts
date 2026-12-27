import type { Card, Detail, Details } from '../types'
import { base, byColumn } from './parse'

// The pane's groups, in board order. needs-you holds what waits for a decision, as bin/task decide_lines: a card in
// `wait for merge` is decided already, so it waits with the Ready ones.
export type Group = { key: string; label: string; cards: Card[] }
const GROUPS: { key: string; label: string; columns: string[] }[] = [
  { key: 'needs-you', label: '要対応', columns: ['Blocked', 'In review'] },
  { key: 'running', label: '実行中', columns: ['In progress'] },
  { key: 'ready', label: '待ち', columns: ['wait for merge', 'Ready'] },
  { key: 'backlog', label: 'Backlog', columns: ['Backlog'] },
]
// The longest wait first; a card whose wait is not known comes last (as bin/task decide_lines).
const byWait = (cards: Card[], more: Details): Card[] => {
  const since = (c: Card): number => more[c.id]?.since ?? Number.MAX_SAFE_INTEGER
  return [...cards].sort((x, y) => since(x) - since(y))
}
export const groups = (cards: Card[], more: Details = {}): Group[] => {
  const sorted = byColumn(cards)
  const known = GROUPS.flatMap(g => g.columns)
  return [
    ...GROUPS.map(g => {
      const mine = sorted.filter(c => g.columns.includes(base(c.status)))
      return { key: g.key, label: g.label, cards: g.key === 'needs-you' ? byWait(mine, more) : mine }
    }),
    { key: 'other', label: 'その他', cards: sorted.filter(c => !known.includes(base(c.status))) },
  ].filter(g => g.cards.length > 0)
}

// Each group folds to one line when its heading is pressed. Until the person presses one, Backlog and columns the mod
// does not know start folded, as in the Kiro view (kiro/board-extension/src/board.ts FOLDED); after that, the keys
// they left folded, kept even for a group with no cards now, so it comes back as they left it.
export const FOLDED = ['backlog', 'other']
export const isFolded = (key: string, chosen: string[] | null): boolean => (chosen ?? FOLDED).includes(key)
export const toggleFold = (key: string, chosen: string[] | null): string[] => {
  const now = chosen ?? FOLDED
  return now.includes(key) ? now.filter(k => k !== key) : [...now, key]
}

// Colors by column; a running card's stage (`In progress › review`) is its own small label.
export const STATUS_COLORS: Record<string, string> = {
  'Blocked': 'red', 'In review': 'yellow', 'wait for merge': 'green', 'In progress': 'cyan',
}
export const stage = (status: string): string => status.split(' › ')[1] ?? ''

// `jyoka/aica` -> `aica`, in a color fixed by the repo (a hash, so it never changes between refreshes or machines).
const TAG_COLORS = ['#c678dd', '#61afef', '#98c379', '#d19a66', '#56b6c2', '#ff79c6', '#a9a1e1', '#7ec699']
export const repoTag = (repo: string): { name: string; color: string } => {
  let h = 0
  for (const ch of repo) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0
  return { name: repo.split('/').pop() || repo, color: TAG_COLORS[h % TAG_COLORS.length] ?? TAG_COLORS[0]! }
}

// Terminal cells: CJK and fullwidth characters take two. Titles are cut to the pane by cells, not characters.
const wide = (cp: number): boolean =>
  (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3)
  || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) || (cp >= 0xff00 && cp <= 0xff60)
  || (cp >= 0xffe0 && cp <= 0xffe6) || (cp >= 0x1f300 && cp <= 0x1faff) || (cp >= 0x20000 && cp <= 0x3fffd)
export const cells = (s: string): number => [...s].reduce((n, ch) => n + (wide(ch.codePointAt(0) ?? 0) ? 2 : 1), 0)
export const clip = (s: string, width: number): string => {
  if (cells(s) <= width) return s
  let out = ''
  let used = 0
  for (const ch of s) {
    const w = wide(ch.codePointAt(0) ?? 0) ? 2 : 1
    if (used + w > width - 1) break
    out += ch
    used += w
  }
  return out + '…'
}

// One JSON object per line; a line that is not one (cut off mid-write, hand-edited) is skipped.
export const jsonLines = (text: string): Record<string, unknown>[] =>
  text.split('\n').flatMap(line => {
    try {
      const v: unknown = JSON.parse(line)
      return v !== null && typeof v === 'object' && !Array.isArray(v) ? [v as Record<string, unknown>] : []
    } catch { return [] }
  })
const str = (v: unknown): string => typeof v === 'string' ? v : ''

// What events.jsonl says about each card: when its last run started (its last `In progress`), the automated review's
// verdict and the PR of its last `In review`, the reason of its last `Blocked`, and its newest Status event (`column`,
// at `since`), which starts the wait of a card that is in that column now.
export type Seen = { started?: number; verdict?: string; pr?: string; reason?: string; column?: string; since?: number }
const STATUSES = ['Backlog', 'Ready', 'In progress', 'In review', 'wait for merge', 'Blocked', 'Done']
export const readEvents = (text: string): Record<string, Seen> => {
  const seen: Record<string, Seen> = {}
  for (const e of jsonLines(text)) {
    const id = str(e.id)
    if (id === '') continue
    const s = seen[id] ??= {}
    const digest = (e.digest !== null && typeof e.digest === 'object' ? e.digest : {}) as Record<string, unknown>
    const t = Date.parse(str(e.time))
    if (STATUSES.includes(str(e.event))) {
      s.column = str(e.event)
      s.since = Number.isNaN(t) ? undefined : t
    }
    if (e.event === 'In progress') {
      if (!Number.isNaN(t)) s.started = t
    } else if (e.event === 'In review') {
      s.verdict = str(digest.verdict)
      s.pr = str(e.pr) || str(digest.pr)
    } else if (e.event === 'Blocked') {
      s.reason = str(e.reason) || str(digest.reason)
    }
  }
  return seen
}

// bin/task slow_threshold(agent): the usual time is the median (the upper one of an even count) of the agent's
// finished runs in metrics.jsonl, leaving out runs where the agent never ran (blocked_by start, setup or balance),
// once there are SLOW_MIN_RUNS; a run counts as slow past max(SLOW_TIMES x usual, SLOW_FLOOR), or SLOW_DEFAULT
// with no usual.
export const SLOW_TIMES = 3
export const SLOW_FLOOR = 15 * 60
export const SLOW_DEFAULT = 30 * 60
export const SLOW_MIN_RUNS = 3
// bin/task AGENT_NEVER_RAN: a run's blocked_by when its agent never started, so it has no time of its own
export const AGENT_NEVER_RAN = ['start', 'setup', 'balance']
export type Threshold = { limit: number; usual: number | null }
export const slowThreshold = (metrics: string, agent: string): Threshold => {
  const seconds = jsonLines(metrics)
    .filter(r => r.agent === agent && !AGENT_NEVER_RAN.includes(String(r.blocked_by)))
    .map(r => typeof r.seconds === 'number' && Number.isFinite(r.seconds) ? r.seconds : 0)
    .sort((x, y) => x - y)
  const usual = seconds.length >= SLOW_MIN_RUNS ? seconds[Math.floor(seconds.length / 2)] ?? null : null
  return { limit: usual === null ? SLOW_DEFAULT : Math.max(SLOW_TIMES * usual, SLOW_FLOOR), usual }
}

// config.ini `[runner] agent`, the agent of a card whose Agent field is empty (bin/task config(), default claude).
export const defaultAgent = (ini: string): string => {
  let section = ''
  let agent = 'claude'
  for (const raw of ini.split('\n')) {
    const line = raw.replace(/\s[;#].*$/, '').trim()
    if (line === '' || line.startsWith('#') || line.startsWith(';')) continue
    const head = line.match(/^\[(.+)\]$/)
    if (head) { section = head[1]!.trim(); continue }
    const kv = line.match(/^([^=:]+)[=:](.*)$/)
    if (section === 'runner' && kv && kv[1]!.trim().toLowerCase() === 'agent' && kv[2]!.trim() !== '') agent = kv[2]!.trim()
  }
  return agent
}

// Python's round(): half to even, so "usually 9 min" here reads as in bin/task's slow reason.
const roundHalfEven = (x: number): number => {
  const r = Math.round(x)
  return Math.abs(x % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r
}
export const minutes = (seconds: number): string => {
  const m = roundHalfEven(seconds / 60)
  return m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`
}

// bin/task next_step(), in Japanese: what to do about a Blocked whose next step is known, or ''. next-step.cases.ts
// holds both to one table.
const LOGGED_OUT = /agent "([^"]+)" is not ready: `[^\n]*` exited [0-9]+: [^\n]*?(?:not (?:logged|signed) in|logged out|log ?in|sign in|"?loggedIn"?: ?false|not authenticated)/i
const NO_BALANCE = /^not enough balance on ([^ ]+) /
export const nextStep = (reason: string): string => {
  const out = reason.match(LOGGED_OUT)?.[1]
  if (out) return `${out} がログインしていません。ログインしてから、もう一度始めてください`
  const short = reason.match(NO_BALANCE)?.[1]
  return short ? `${short} の残高が足りません。足してから、もう一度始めてください` : ''
}

// How long a card has waited for the person's decision: "待ち時間 26時間"; days from 48 hours on, as bin/task waited().
export const waitingText = (d: Detail): string => {
  if (d.waiting === undefined) return '待ち時間 不明'
  const [m, h] = [Math.floor(d.waiting / 60), Math.floor(d.waiting / 3600)]
  return `待ち時間 ${m < 1 ? '1分未満' : h < 1 ? `${m}分` : h < 48 ? `${h}時間` : `${Math.floor(h / 24)}日`}`
}
// The cards that wait for a decision: the needs-you group's.
export const waitsForYou = (status: string): boolean => GROUPS[0]!.columns.includes(base(status))

// Everything the pane shows below the cards, from the two files; a missing or unreadable file shows nothing more.
export const details = (cards: Card[], events: string, metrics: string, ini: string, now: number): Details => {
  const seen = readEvents(events)
  const fallback = defaultAgent(ini)
  const out: Details = {}
  for (const c of cards) {
    const s = seen[c.id]
    if (!s) continue
    const d: Detail = {}
    const col = base(c.status)
    if (col === 'In progress' && s.started !== undefined) {
      const { limit, usual } = slowThreshold(metrics, c.agent || fallback)
      d.elapsed = Math.max(0, Math.floor((now - s.started) / 1000))
      d.usual = usual
      d.limit = limit
    }
    // the newest event here is another column: it ran on another machine, or was dragged; what is known here is old
    const current = s.column === col
    if (waitsForYou(c.status) && current && s.since !== undefined) {
      d.since = s.since
      d.waiting = Math.max(0, Math.floor((now - s.since) / 1000))
    }
    if (col === 'In review') {
      if (current && s.verdict) d.verdict = s.verdict
      if (s.pr) d.pr = s.pr
    }
    if (col === 'Blocked' && current && s.reason) {
      d.reason = s.reason.split('\n').map(l => l.trim()).filter(l => l !== '').join(' ')
      const step = nextStep(d.reason)
      if (step !== '') d.step = step
    }
    if (Object.keys(d).length > 0) out[c.id] = d
  }
  return out
}

// "12分 / 普段9分": dim within the usual time, yellow past it, red once bin/task would call the run slow.
export const elapsedText = (d: Detail): { text: string; color?: string } | undefined => {
  if (d.elapsed === undefined) return undefined
  const text = d.usual == null ? `${minutes(d.elapsed)} / 普段 不明` : `${minutes(d.elapsed)} / 普段${minutes(d.usual)}`
  const color = d.limit !== undefined && d.elapsed >= d.limit ? 'red'
    : d.usual != null && d.elapsed > d.usual ? 'yellow' : undefined
  return { text, color }
}

export const verdictColor = (verdict: string): string | undefined =>
  verdict === 'pass' ? 'green' : verdict === 'needs changes' ? 'yellow' : undefined
export const prLabel = (url: string): string => {
  const n = url.match(/\/pull\/(\d+)/)?.[1]
  return n ? `PR #${n}` : 'PR'
}
