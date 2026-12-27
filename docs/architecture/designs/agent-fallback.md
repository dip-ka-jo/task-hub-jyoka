# エージェントの代わり(`[runner] fallback`)

設計メモです(2026-12-07)。カードのエージェントのログインが切れているとき、Blocked にせず、設定に書いた
代わりのエージェントで始めます。コードは 1 か所(開始の確かめ)と、マージキューの競合の解消の 1 か所です。

## 何を、なぜ

- 困っていること: 無人で動かしていると、エージェントのログインの期限切れに誰も気づかない。その日に始まったカードが
  全部「agent exited without a report (exit 1)」で Blocked になり、人がログを読み、設定を直し、カードごとに
  走らせ直す
  - 2026-11-13: `[runner] agent` を claude から kiro に戻した(運営者の config.ini のコメント)
  - 2026-12-07: Agent 欄が claude のカード 2 枚が、`Failed to authenticate: OAuth session expired` で同時に Blocked。
    `[check] claude` がなかったので、確かめずに起動していた
- やること
  - `[runner] fallback`(エージェントの名前を順に)。カードのエージェントの `[check]` が失敗したら、順に `[check]` で確かめ、
    最初に通ったもので始める
  - 代わりで始めたことを Issue のコメントと出来事 `agent fallback`(既定で通知)で知らせる
  - `[runner] reviewer` と `replanner` が `agent` なら、代わりに合わせる
- やらないこと
  - 始めたあとの認証の失敗(ログの文で見分ける)からの代わり。途中まで進んだ作業や、すでに作った PR に、別の
    エージェントが重ねて同じ作業をするおそれがある。`[check]` を書けば、ほとんどは始める前に分かる
  - カードの Agent 欄を書き換えること。カードのエージェントは「使いたいもの」のまま残し、ログインし直せば次から戻る
  - 名前で書いた reviewer と replanner の代わり(使う人が少なく、実行の記録に 2 つ目の欄が要る)
  - `task check` と `task review --no-write` の代わり(人が手で動かす試しで、その場で分かる)

## 変わる部品(HLD)

- 開始(`launch`)と、マージキューの競合の解消(`launch_fix`)の、エージェントの準備の確かめだけ。部品は増えない

```mermaid
flowchart LR
    launch["launch / launch_fix(変更)"] --> ready{"ready_agent(新規)<br/>カードのエージェントの check_ready"}
    ready -- "通った" --> run["今までどおり始める"]
    ready -- "失敗" --> fb{"[runner] fallback を順に check_ready"}
    fb -- "通った" --> tell["tell_fallback(新規)<br/>Issue のコメント、出来事"] --> run
    fb -- "どれも失敗、または空" --> blocked["Blocked(今までの理由 + 試した名前)"]
```

## 流れ(LLD)

- `ready_agent(name)`: `fallback_agents()` を先に読む(`[agents]` にない名前は、カードのエージェントが通るときでも
  開始の失敗)。`check_ready(name)` が通れば `(name, "")`。失敗なら代わりを順に試し、通れば `(代わり, 失敗の理由)`。
  どれも通らなければ、元の理由に「`[runner] fallback a, b: not ready either`」を足して `RuntimeError`
- `launch`: `t["agent"]` を `ready_agent` の結果にしてから reviewer と replanner を確かめる(`agent` は
  `helper_agent` が `t["agent"]` を読むので、代わりに合わせて 1 回で済む)。`start_run` の直前に `tell_fallback`
  (worktree やプロンプトの準備で失敗したときに、始めていない代わりを知らせないため)
- `launch_fix`: 同じ。`merge_worktree` の前
- Status と段階は増えない

## データ

- 実行の記録(`runs/<id>.json`)の `agent` が代わりの名前になる。カードの Agent 欄は変えない。止まった実行の再開
  (`relaunch`)と `check_slow` と `task stats` は実行の記録の `agent` を読むので、代わりのまま続く
- Issue のコメント: `<!-- task-hub agent -->` で始める。`human_comments` は `<!-- task-hub` で始まるものを読まないので、
  次の実行のプロンプトには入らない
- 出来事 `agent fallback`(`reason`)。`NOTIFY_EVENTS` の既定に足す
- 設定: `[runner] fallback`(既定は空)

## 外部の呼び出しと費用

- 代わりで始めたときだけ、Issue のコメントが REST で 1 回増える。代わりを使わない開始は同じ
- `[check]` の実行が、失敗したときに代わりの数だけ増える(各 60 秒で打ち切り)

## 失敗したとき

- Issue のコメントが失敗しても、実行は止めない(`contextlib.suppress`)。出来事は手元のファイルなので残る
- 代わりも全部失敗: 今までどおり Blocked。理由に試した名前が入る

## 互換性

- `fallback` を書かなければ、今までと同じ動き
- 古い `bin/task` は `[runner] fallback` を読まない(知らない項目は無視される)
- Windows: `check_ready` は同じ関数を通るので同じ

## 確かめ方

- `tests/test_task.py`
  - カードのエージェントの `[check]` が失敗し、代わりが通る: In review。実装とレビュー(`reviewer = agent`)が代わりで動き、
    コメントは 1 つ、出来事は 1 つ、カードの Agent 欄はそのまま
  - 代わりも失敗: Blocked。エージェントは起動しない。理由に試した名前
  - カードのエージェントが通る: 代わりを使わない。`fallback` に知らない名前があれば Blocked
  - マージキューの競合の解消が代わりで動く
- lld.md の 9 章に 30 を足す

## タスクの分け方

- 小さいので 1 PR(コード、テスト、docs)

## 決めてほしいこと

- 出来事 `agent fallback` を既定で通知するか(この PR は通知する。ログインし直すのは人なので)
