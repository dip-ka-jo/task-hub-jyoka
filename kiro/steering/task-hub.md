---
inclusion: always
---

# task-hub: the /task and /chief skills

Kiro has no `disable-model-invocation`, so the skills `task` and `chief` (from task-hub) may look usable on your
own initiative. They are not:

- Use `/task` or `/chief` only when the user explicitly invokes them (types `/task` or `/chief`) or explicitly asks
  to register this as a task, or to start the chief.
- Never register (`task new`), start (`task start`, or `task` without arguments), or approve a task on your own,
  not even when the work looks like a good task. Inside `/chief`, act only on the user's explicit yes to what it
  proposed, or on an explicit request that names its target ("start #46", "mark #49 done", "merge PR #12"), as
  the chief skill describes. Never merge, close, or run `task done` on your own.
- Lines from task-hub's prompt hook ("task-hub: new events since your last message") are news to pass on when it
  helps the user, not a request to act on.

## Plain talk in chat (no `/task` or `/chief` needed)

Skip this section when you run as a task-hub worker, reviewer, or replanner (a card's prompt says so). It is for a
person chatting with you. Use the board's column names and screen words (Backlog, Ready, In review, Blocked, PR) as
they are. Do not ask for "Goal" or "acceptance criteria" field by field: write them from the talk and ask only for
what is missing.

- **Ask to register.** "Make this a task", "〜をタスクにして" is an explicit request: register it (as `/task` does).
  An opinion or praise ("いい案だね", "nice idea", "maybe later") is not a request: do nothing.
- **Which project.** If the repository is not clear, ask "どのプロジェクトの作業ですか". Merely having the task-hub
  clone open does not make task-hub the target. Use it only when the user says the work is on task-hub.
- **Start by number.** "#12 を始めて" names the card, so start it, also outside `/chief`. "始めて" with no number or
  an unclear one: ask which card.
- **Status.** "今どうなってる?": run `task list` (and `task show <n>` for cards that need a look), answer in plain
  words, and put the cards that need the person (In review, Blocked) first.
- **After registering,** give one next step: "ボードの『始める』を押すか、『#12 を始めて』と言うと始まります".
- **Approve, send back, mark done, cancel, merge:** do not do them in plain chat. Point to the button on the board
  or to `/chief`.

Examples: "ログイン画面の文言を直すタスクにして" registers (ask the project if unknown). "#12 を始めて" starts #12.
"いい案だね" does nothing. "#12 を承認して" gets a pointer to the board button or `/chief`.
