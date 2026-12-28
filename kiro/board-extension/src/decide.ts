// The decision view: one editor tab (a Webview) per card, in the order task-gpui shows it, with the
// Please review ticks kept on this machine, a comment box, and Approve / Send back / Note (Backlog, Ready and In progress
// show the Goal and comments; Backlog has Start). After a decision the tab goes on to the next card waiting on you. It reads the card with
// `task show <id> --json` and acts with `task merge`, `task send-back` and `task comment`: all the logic stays in
// bin/task, this only runs it and shows what it printed. src/report.ts splits the report; src/page.ts writes the page.
import * as vscode from 'vscode'
import { randomBytes } from 'node:crypto'

import type { Card } from '../../../claude/task-board/types'
import type { Action, Report, Shown } from './report.ts'
import type { Assets, Result } from './page.ts'
import type { Ran } from './task.ts'
import {
  ACTIONS, LABELS, applies, argsOf, asTicks, commandLine, confirms, decidable, leftText, movesOn, nextToDecide,
  parseReport, parseShow, prIn, prStays, question, startNote, takesText, tickedOf, viewActions, withTick, yesOf,
} from './report.ts'
import { esc, markdownOf, notice, page } from './page.ts'
import { execTask } from './task.ts'

export type Exec = (args: string[], timeoutMs: number, stdin?: string) => Promise<Ran>

export const DECIDE_COMMAND = 'taskHub.task.decide'
export const OPEN_COMMAND = 'taskHub.task.open' // the same view, from a Backlog, Ready or In progress row
export const START_COMMAND = 'taskHub.task.start'
export const CANCEL_COMMAND = 'taskHub.task.cancel'
const VIEW_TYPE = 'taskHub.decide'
const TICKS_KEY = 'taskHub.ticks'
const SHOW_MS = 60_000
// The longest an action may take (a send-back syncs the board and starts the run) before it is stopped and told.
export const ACTION_MS = 300_000

const KIND_LABEL: Record<Result['kind'], string> = { done: '済み', failed: '失敗', notrun: '動かしていません', busy: '実行中' }

type Open = {
  id: string; panel: vscode.WebviewPanel; nonce: string; closed: boolean
  shown?: Shown; report?: Report; draft: string; busy: boolean; result?: Result; reading: number
  prev: string // the last card's result, when the view went on from it to this one
  left?: string // the count the page shows
}

const validId = (id: string): boolean => /^\d{1,9}$/.test(id)
const output = (r: Ran): string => 'reason' in r ? r.reason : `${r.stdout}${r.stderr}`.trim()

// Registers the commands taskHub.task.decide / open / start / cancel. `cards` gives the board's cards as last read, in the
// view's order; `needsYou` the ids of its 要対応 group in that order (undefined while the board cannot be read);
// `refresh` reads the board again from GitHub (the refresh button's); `events` reads events.jsonl; `taskCli` runs `task`
// (src/task.ts execTask; a fake one in tests). Returns what to call when the board was read again.
export const registerDecide = (context: vscode.ExtensionContext, cards: () => Card[], needsYou: () => string[] | undefined,
  refresh: () => Promise<void>, events: () => Promise<string>, taskCli: Exec = execTask): (() => void) => {
  const open = new Map<string, Open>()
  const media = vscode.Uri.joinPath(context.extensionUri, 'media')

  const assets = (o: Open): Assets => {
    const w = o.panel.webview
    return { csp: w.cspSource, nonce: o.nonce, script: w.asWebviewUri(vscode.Uri.joinPath(media, 'decide.js')).toString(),
      style: w.asWebviewUri(vscode.Uri.joinPath(media, 'decide.css')).toString() }
  }

  // The IDE's own Markdown renderer (the built-in Markdown extension), else the text as it is.
  const render = async (md: string): Promise<string> => {
    try {
      const html = await vscode.commands.executeCommand('markdown.api.render', md)
      if (typeof html === 'string') return html
    } catch { /* no Markdown extension in this IDE */ }
    return `<pre>${esc(md)}</pre>`
  }

  const ticks = () => asTicks(context.globalState.get(TICKS_KEY))

  const draw = async (o: Open): Promise<void> => {
    if (!o.shown || !o.report || o.closed) return
    const pieces = markdownOf(o.shown, o.report)
    const html = new Map<string, string>()
    for (const md of pieces) if (!html.has(md)) html.set(md, await render(md))
    if (o.closed) return
    const s = o.shown
    o.left = leftText(needsYou(), o.id)
    o.panel.title = `#${s.task.id} 判断`
    o.panel.webview.html = page({ shown: s, report: o.report, ticked: tickedOf(ticks(), o.id, s.reported),
      draft: o.draft, readAt: new Date().toTimeString().slice(0, 5), result: o.result, busy: o.busy, prev: o.prev,
      left: o.left },
    md => html.get(md) ?? `<pre>${esc(md)}</pre>`, assets(o))
  }

  // `task show <id> --json`, then the page. A later read wins over an earlier one that answers after it. With `keep`,
  // a read that fails leaves the page as it is (after an action, so its result stays): false then.
  const load = async (o: Open, keep = false): Promise<boolean> => {
    const mine = ++o.reading
    const id = o.id
    if (!o.shown) o.panel.webview.html = notice(`#${id} 判断`, `task show ${id} --json で読んでいます...`, assets(o), false, id, o.prev)
    const ran = await taskCli(['show', id, '--json'], SHOW_MS).catch((e: unknown) => ({ reason: String(e) }))
    if (mine !== o.reading || o.closed) return true
    const got = 'reason' in ran ? ran : parseShow(ran.exitCode, ran.stdout)
    if ('reason' in got) {
      if (keep && o.shown) return false
      o.shown = undefined
      o.report = undefined
      o.panel.webview.html = notice(`#${id} 判断`, `読めませんでした: ${got.reason}`, assets(o), true, id, o.prev)
      return true
    }
    o.shown = got
    o.report = parseReport(got.report)
    await draw(o)
    return true
  }

  const post = (o: Open, message: object): void => {
    if (o.closed) return
    void o.panel.webview.postMessage(message).then(undefined, () => {})
  }
  const status = (o: Open, r: Result, clear = false): void => {
    o.result = r
    post(o, { type: 'status', kind: r.kind, label: KIND_LABEL[r.kind], text: r.text, busy: o.busy, clear })
  }

  // The cards with an action asking or running (a button, or a row's): the same card is never run twice at once.
  const working = new Set<string>()
  const once = async (id: string, go: () => Promise<void>): Promise<void> => {
    if (working.has(id)) return
    working.add(id)
    try { await go() } finally { working.delete(id) }
  }
  // What the run printed, plus for `task start` whether it did start the card.
  const said = (action: Action, ran: Ran): string => {
    const out = output(ran)
    const note = ('exitCode' in ran && ran.exitCode === 0 && (action === 'start' || action === 'retry')) ? startNote(ran.stdout) : ''
    return [out, note].filter(x => x !== '').join('\n')
  }

  const act = (o: Open, action: Action, text: string): Promise<void> => once(o.id, () => actNow(o, action, text))
  const actNow = async (o: Open, action: Action, text: string): Promise<void> => {
    if (o.busy || !o.shown || !o.report) return
    const t = o.shown.task
    // Start is a button of the view on a Backlog card only; elsewhere it is the row's
    if (!ACTIONS.includes(action) && !viewActions(t.status, t.pr || o.report.pr).includes(action)) return
    const label = LABELS[action]
    o.draft = text // what the box holds now: kept if this stops or fails
    if (!applies(action, t.status, t.pr || o.report.pr)) {
      return status(o, { kind: 'notrun', text: `${label}: #${t.id} は ${t.status} なので使えません` })
    }
    if (takesText(action) && text.trim() === '') {
      return status(o, { kind: 'notrun', text: `${label}: コメント欄が空です` })
    }
    const line = commandLine(action, t.id)
    if (confirms(action)) {
      const yes = yesOf(action)
      const answer = await vscode.window.showWarningMessage(question(action, t.id, t.title),
        { modal: true, detail: takesText(action) ? `${line}\n\n${text}` : line }, yes)
      if (answer !== yes) return status(o, { kind: 'notrun', text: `${label}: やめました` })
      if (o.busy) return
    }
    o.busy = true
    status(o, { kind: 'busy', text: line })
    const ran = await taskCli(argsOf(action, t.id), ACTION_MS, takesText(action) ? text : undefined)
      .catch((e: unknown) => ({ reason: String(e) }))
    const ok = 'exitCode' in ran && ran.exitCode === 0
    const result: Result = { kind: ok ? 'done' : 'failed', text: `${line}\n${said(action, ran)}`.trim() }
    if (ok && takesText(action)) o.draft = '' // a failure keeps the text, to try again
    const tell = (): void => {
      const told = `#${t.id} ${label}: ${ok ? '済み' : '失敗'}。${ok ? said(action, ran).split('\n').pop() : output(ran).split('\n').find(l => l.startsWith('error: ')) ?? ''}`
      void (ok ? vscode.window.showInformationMessage(told) : vscode.window.showWarningMessage(told))
    }
    if (!ok) {
      o.busy = false
      if (o.closed) tell()
      else status(o, result)
      return
    }
    // still busy until the board is read again: nothing is typed into a page that is about to show another card
    if (o.closed) tell()
    else status(o, result, takesText(action))
    const before = needsYou()
    await refresh().catch(() => {})
    o.busy = false
    if (o.closed) return
    const after = needsYou()
    const next = movesOn(action, t.status) && after ? nextToDecide(before ?? [], after, t.id) : undefined
    if (next !== undefined) {
      const note = action === 'retry' && 'exitCode' in ran ? startNote(ran.stdout) : ''
      goOn(o, next, `前のカード #${t.id} ${label}: 済み${note ? `。${note}` : ''}`)
    }
    // the card is read again, unless this tab went on to the next one
    if (o.id === t.id && !await load(o, true)) status(o, result) // not read (a finished card): the page unlocks
  }

  // Opens the next card after a decision: in this tab, or, when it is already open, by bringing that tab to the front.
  // A tab with text in its box is never turned into another card: the next one then gets a tab of its own.
  const goOn = (o: Open, id: string, prev: string): void => {
    const have = open.get(id)
    if (have) {
      have.prev = prev
      have.panel.reveal()
      post(have, { type: 'prev', text: prev })
      if (!have.busy) void load(have, true)
    } else if (o.draft.trim() !== '') {
      void openTab(id, prev)
    } else {
      open.delete(o.id)
      open.set(id, o)
      o.id = id
      o.shown = undefined
      o.report = undefined
      o.result = undefined
      o.draft = ''
      o.prev = prev
      o.panel.title = `#${id} 判断`
      void load(o)
    }
  }

  const receive = (o: Open, m: unknown): void => {
    if (typeof m !== 'object' || m === null) return
    const msg = m as Record<string, unknown>
    if (typeof msg.card === 'string' && msg.card !== o.id) return // from the card this tab showed before
    if (msg.type === 'draft' && typeof msg.text === 'string') {
      o.draft = msg.text
    } else if (msg.type === 'tick' && typeof msg.item === 'number' && typeof msg.on === 'boolean') {
      const item = o.report?.review[msg.item]
      if (item === undefined || !o.shown) return
      void Promise.resolve(context.globalState.update(TICKS_KEY, withTick(ticks(), o.id, o.shown.reported, item, msg.on)))
        .catch(() => {}) // not kept: the page keeps the tick until it is drawn again
    } else if (msg.type === 'act' && typeof msg.action === 'string' && typeof msg.text === 'string') {
      void act(o, msg.action as Action, msg.text)
    } else if (msg.type === 'open' && typeof msg.url === 'string' && /^https:\/\//.test(msg.url)) {
      void vscode.env.openExternal(vscode.Uri.parse(msg.url))
    } else if (msg.type === 'command') {
      const command = { goal: 'taskHub.task.goal', changes: 'taskHub.task.changes', log: 'taskHub.task.log' }[String(msg.name)]
      if (command) void vscode.commands.executeCommand(command, o.id)
      else if (msg.name === 'reload' && !o.busy) void load(o)
    }
  }

  // The card: a card of the board view (its node), an id, or (from the command palette) one of those waiting on you.
  const target = async (arg: unknown): Promise<string | undefined> => {
    const given = typeof arg === 'string' ? arg : (arg as { task?: unknown } | undefined)?.task
    if (typeof given === 'string') {
      if (validId(given)) return given
      void vscode.window.showWarningMessage(`タスクの番号ではありません: ${given}`)
      return undefined
    }
    const waiting = cards().filter(c => decidable(c.status)) // in the view's order: the longest wait first
    if (waiting.length === 0) {
      void vscode.window.showInformationMessage('判断を待っているカード(In review、wait for merge、Blocked)はありません')
      return undefined
    }
    const picked = await vscode.window.showQuickPick(waiting.map(c => ({ label: `#${c.id} ${c.title}`,
      description: c.status, id: c.id })), { placeHolder: 'どのカードを判断しますか?' })
    return picked?.id
  }

  // A board row's Start and Cancel: ask, run, tell what `task` printed, read the board again.
  const rowAction = (action: Action) => async (arg: unknown): Promise<void> => {
    const given = typeof arg === 'string' ? arg : (arg as { task?: unknown } | undefined)?.task
    if (typeof given !== 'string' || !validId(given)) {
      void vscode.window.showWarningMessage(`タスクの番号ではありません: ${String(given)}`)
      return
    }
    await once(given, async () => {
      const card = cards().find(c => c.id === given)
      const label = LABELS[action]
      if (!card || !applies(action, card.status, '')) {
        void vscode.window.showWarningMessage(`${label}: #${given} は${card ? ` ${card.status} なので` : ' ボードにないので'}使えません`)
        return
      }
      const line = commandLine(action, given)
      const yes = yesOf(action)
      const stays = action === 'cancel' ? prStays(card.status, prIn(await events().catch(() => ''), given)) : ''
      const answer = await vscode.window.showWarningMessage(question(action, given, card.title),
        { modal: true, detail: stays ? `${line}\n\n${stays}` : line }, yes)
      if (answer !== yes) return
      const ran = await taskCli(argsOf(action, given), ACTION_MS).catch((e: unknown) => ({ reason: String(e) }))
      const ok = 'exitCode' in ran && ran.exitCode === 0
      const text = `#${given} ${label}: ${ok ? '済み' : '失敗'}\n${line}\n${said(action, ran)}`.trim()
      void (ok ? vscode.window.showInformationMessage(text) : vscode.window.showWarningMessage(text))
      if (!ok) return
      await refresh().catch(() => {})
      const have = open.get(given)
      if (have && !have.busy && !have.closed) await load(have)
    })
  }

  const openDecide = async (arg: unknown): Promise<void> => {
    const id = await target(arg)
    if (id) await openTab(id)
  }
  const openTab = async (id: string, prev = ''): Promise<void> => {
    const have = open.get(id)
    if (have) {
      have.panel.reveal()
      if (!have.busy) await load(have)
      return
    }
    const panel = vscode.window.createWebviewPanel(VIEW_TYPE, `#${id} 判断`, vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [media], retainContextWhenHidden: true })
    const o: Open = { id, panel, nonce: randomBytes(16).toString('hex'), closed: false, draft: '', busy: false, reading: 0, prev }
    open.set(id, o)
    const sub = panel.webview.onDidReceiveMessage((m: unknown) => receive(o, m))
    panel.onDidDispose(() => {
      o.closed = true // a running action still finishes; its result is told as a notification
      sub.dispose()
      if (open.get(o.id) === o) open.delete(o.id)
    })
    await load(o)
  }

  context.subscriptions.push(vscode.commands.registerCommand(DECIDE_COMMAND, openDecide),
    vscode.commands.registerCommand(OPEN_COMMAND, openDecide),
    vscode.commands.registerCommand(START_COMMAND, rowAction('start')),
    vscode.commands.registerCommand(CANCEL_COMMAND, rowAction('cancel')),
    { dispose: () => { for (const o of [...open.values()]) o.panel.dispose() } })

  // the count stays in step with the sidebar's 要対応
  return () => {
    for (const o of open.values()) {
      const text = leftText(needsYou(), o.id)
      if (o.left === undefined || o.left === text) continue // no card drawn yet, or the same count
      o.left = text
      post(o, { type: 'left', text })
    }
  }
}
