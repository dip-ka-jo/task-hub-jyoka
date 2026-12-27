# Blocked の質問に選択肢で答える

設計メモです(2026-12-25)。実装は #164 で入りました(`choices_of`、`task send-back --choice`)。エージェントが判断を求めて止まるとき、質問に選択肢とおすすめを
付けられるようにします。人は 1 つ選ぶだけで答えられ、カードはそのまま再開します。

## 何を、なぜ

- 困っていること: Blocked に答えるには、(a) Goal に書き足すか Issue にコメントし、(b) 別にカードを Ready に移す。
  ターミナルなら `task send-back` の 1 回で済むが、スマートフォンでは文を打って列も動かす必要がある。答えが
  「A か B か」だけのときも同じ手間がかかる
- 範囲(2026-12-25 に決定): 最初の版は、選択肢を見せることと、`--choice` で答えることの 2 つだけ。
  通知のボタンは、`[notify] ntfy` と `[intake]` をまだ使っていないので後にする
- やること(最初の版)
  - レポートの `## Blocked` に、番号付きの選択肢とおすすめを書けるようにする
  - `task send-back <id> --choice <番号>`: 選んだ答えを Issue のコメントに残し、カードを走らせ直す
- あとにすること
  - ntfy の Blocked の通知に、選択肢のボタンを付ける。押すと同じことが起きる(タスク 3)
  - Kiro の判断の画面に、選択肢のボタンを付ける(タスク 4)
  - スマートフォンから自由な文で答える。ntfy のボタンは文を入力できないので、`task intake` の文の形を増やす必要がある
  - replanner が選択肢を足す。Claude Code の mod にボタンを付ける(mod は読むだけの表示のまま)
- やらないこと
  - GitHub のコメントを読んで自動で再開する([決定事項 41](../../design.md#決定事項)のまま。費用が増え、メモと答えを区別できない)
  - 1 枚で複数の質問に別々に答える形
  - task-hub 自身が付けた Blocked への選択肢(下の「対象」)
  - 新しいコマンド、常駐、手元のファイル、列

### 入口ごとの答え方

| 入口 | 最初の版 | 直すもの |
|---|---|---|
| スマートフォンの通知 | 本文に選択肢が出る。ボタン(最大 3 つ)はタスク 3 で、`task intake` の設定と常駐が要る | なし(ボタンは `ntfy_post`、`action_message`) |
| CLI | `task send-back 12 --choice 2`。補足は `--choice 2 "ただし..."`。自由な答えは今の `task send-back 12 "文"` | `cmd_send_back` |
| `/chief` の会話 | 選択肢を見せ、選ばれたら上のコマンドを動かす | `skills/chief/SKILL.md` |
| Kiro の判断の画面 | 選択肢は Blocked の欄にそのまま出る。コメント欄に「2」と書いて差し戻せば答えになる | なし(ボタンはタスク 4) |
| GitHub の Issue | 選択肢はレポートのコメントに出る。「2」とコメントして Ready に移せば答えになる | なし |

「2」だけのコメントでも通じるのは、次の実行のプロンプトに、前回のレポート(質問と選択肢)と人のコメントの両方が
入るためです(`build_prompt`)。

### 対象

選択肢を読むのは、エージェントが自分で `## Blocked` を書いた実行だけです。research のカードも含みます。

- 開始、`[setup]`、残高、利用の上限、レポートなし、変更なし、自動レビューの不合格、マージキュー、Reject は対象外。
  直すことが要るもので、選んでも進まない。`finish` か `report_comment` が理由を書くので、コードでも選択肢は付かない
- レビューの不合格に「承認する」のような選択肢を足すと、画面を見ずに不合格を通せてしまう。これはしない
- 秘密、ログイン、権限は選択肢にしない。`ask:` の承認も選択肢にしない。Claude Code では、コメントで承認しても
  `permissions.ask` が残り、また断られるため(承認は今までどおり `ask:` を `can:` に移す)。これは PROMPT で頼む決まりで、
  コードでは見分けない

## 変わる部品(HLD)

| 部品 | 変わる責任 |
|---|---|
| `task _run` | レポートの選択肢を Issue、PR、出来事に写す |
| `task intake` | 選択肢のボタンを受け、答えをコメントし、その 1 枚を Ready に移す(今は Ready に動かさない) |
| エージェントの CLI | `## Blocked` に選択肢を書いてよい |
| スキル(/chief) | 選択肢を見せ、頼まれたら `task send-back --choice` を動かす |

```mermaid
flowchart LR
    agent["エージェント<br/>.task-report.md"] --> fin["finish(変更)<br/>選択肢を残して写す"]
    fin --> gh[("Issue、PR<br/>質問と選択肢")]
    fin --> ev[("events.jsonl(変更)<br/>digest.choices")]
    fin --> post["ntfy_post(変更)<br/>answer_actions(新規)"]
    post --> phone["スマートフォン<br/>ボタン 1、2、3"]
    phone --> intake["action_message(変更)<br/>answer_message(新規)"]
    you(["あなた"]) --> sb["cmd_send_back(変更)<br/>--choice"]
    ev -- "今の質問" --> asked["asked(新規)"]
    asked --> intake
    asked --> sb
    intake --> ans["human_comment、set_status(Ready)"]
    sb --> ans
    ans --> watch["sync → launch(今のまま)<br/>human_comments → build_prompt"]
```

## 流れ(LLD)

### レポートの形式

```markdown
## Blocked

Should an empty name block saving?

1. Block it and show an error under the field
2. Save it as "Untitled"

Recommended: 1 (the other required fields already work this way)
```

- 1 行目が質問、または今までどおりの「人に求めること」。`AgentReport.blocked` の読み方は変えない
- 選択肢は `1.` から続く番号の行。2 つか 3 つ。字下げした次の行は、前の選択肢の続き
- `Recommended: <番号>` は任意。後ろの理由も任意。見出しと同じく、レポートの言語が日本語でもこの語だけは英語
- 3 つまでなのは、ntfy のボタンが 3 つまでのため。どの入口でも同じ選択肢が見える

`choices_of(section)`(新規)が、質問、選択肢、おすすめを読みます。迷ったら「選択肢なし」にします。

| レポート | 扱い |
|---|---|
| 1 行だけ、古いレポート | 選択肢なし。今までと同じ |
| 番号が飛ぶ、1 から始まらない、2 つ目の質問や番号の並びがある | 選択肢なし |
| 1 つだけ、4 つ以上、番号でなく `-` | 選択肢なし |
| 質問がない、または 240 文字を超える。選択肢の 1 つが 100 文字を超える | 選択肢なし |
| 選択肢の前か後ろに、ほかの文がある | 選択肢なし |
| `Recommended:` がない、番号が合わない | 選択肢は使う。おすすめだけなし |

- 選択肢なしと読んだときも、カードは今までの Blocked になり、文で答えられる。読む処理は例外を出さず、実行を止めない
- 質問の後ろの文は、読めても読めなくても、`issue_comment` と `pr_body` がそのまま `## Blocked` に残す。今は 1 行目しか
  残らないので、読めない選択肢が人にも見えなくなるのを防ぐ
- 長さの上限は、通知で切られた文に人が同意しないためのもの。目安の 140 文字と `?` は PROMPT で頼むだけで、
  コードでは確かめない

`worker/PROMPT.md` の「If you are stuck」に足す指示の案です。

```text
When what you need is a decision between a few known options, make the line a question (one line, at most
140 characters, ending with "?") and list 2 or 3 options under it, numbered from 1, one short line each. Say what
happens, not how. Add `Recommended: <number> (<why>)` if you would pick one. Write nothing else in the section.
Ask one question: the one the rest depends on. Put other open questions under Details. The human may pick an
option or answer in their own words. Do not list options for a secret, a login, access, or what an `ask:` line
names, and never offer an option that a `never:` line or the Goal rules out.
```

### 質問が複数あるとき

1 回の Blocked で聞くのは 1 つです。ほかの判断が決まる元の質問を選び、残りは Report の Details に書きます。

- 人は、選択肢の答えに文を足して、残りにも一度に答えられる(`--choice 2 "二つ目は..."`)
- 質問を分けると、答えるたびに実行が 1 回増える。どれも同じくらい大事なら、選択肢を付けず、1 行で聞いてよい
- 前の答えは、次の実行のレポートの `Comments:` に残り、その次の実行に「前回のレポート」として渡る。コメントそのものは
  1 回しか渡らない(今の `human_comments` の決まり)

### 今の質問の決め方

質問の正体は、`events.jsonl` の Blocked の出来事 1 つです。id とその `time` で表します。

`asked(tid)`(新規)は、そのカードの**いちばん新しい Status の出来事**を返します。それが Blocked で、digest に `choices` が
あるときだけです。ほかの列に動いた、別の理由で Blocked になった、新しい質問が出た、のどれでも、古い質問は消えます。
`autopilot_merge` が「最新の Status の出来事がその In review か」を見るのと同じやり方です。GitHub は読みません。

### ボタンで答える

```mermaid
sequenceDiagram
    autonumber
    actor You as あなた(スマートフォン)
    participant Run as task _run
    participant N as ntfy
    participant In as task intake
    participant GH as GitHub
    participant W as task watch
    Run->>GH: レポート(質問と選択肢)、Blocked
    Run->>N: 通知とボタン(番号、質問の時刻、トークン)
    Note over Run: replanner が動くこともある
    You->>N: ボタン 2
    N->>In: task-hub answer 12 2 <時刻> <トークン>
    In->>In: トークンを確かめる。合わなければ記録だけ
    In->>In: asked(12) の時刻が同じか。違えば断る
    In->>GH: ボードを読む。Blocked でなければ断る
    In->>GH: human_comment(答えと質問)
    In->>GH: set_status(Ready)
    In->>N: answered: 2. ...
    W->>GH: 次の確認で開始(前の実行が終わり、枠が空いてから)
```

- 文の形: `task-hub answer <カード> <選択肢> <質問の時刻> <トークン>`。質問と選択肢の文は入れない
- トークン: `task-hub answer 1`、カード、質問の時刻、選択肢の HMAC-SHA256 の先頭 32 文字。鍵は今の `state/action.key`。
  署名の先頭の語が違うので、Merge や Reject のトークンとは入れ替えられない。`[intake] secret` は通知に入れない
- ボタンの名前は `1. <選択肢の先頭>`(40 文字まで)。全文とおすすめは通知の本文にある。端末で何文字見えるかは
  確かめていない(推測では 40 より短い)ので、必ず番号から始める
- `task intake` は `sync` を呼ばない。始めるのは `task watch`。`task intake` のサービスの環境でエージェントを起動しないため

ntfy の上限: 公式の文書(<https://docs.ntfy.sh/publish/#action-buttons>、2026-12-25 に確認)に
「You can define up to three user actions in your notifications」とあります。4 つ以上送ったときの動きは
書かれていないので、3 つを超えて送りません。通知の本文は 4,096 バイトまでで、日本語で上限まで書いた場合の試算は
約 3,600 バイトです。

### 断る場合

| 場合 | 見分け方 | 結果 |
|---|---|---|
| 偽のトークン、ボタンの形でない文 | HMAC、正規表現 | 記録だけ。返事なし(今と同じ) |
| 二度押した、別の選択肢も押した | 最新の出来事が Ready か In progress | 断る。理由を返す |
| 質問が新しくなった | 出来事の `time` が違う | 断る。新しい通知を使うように返す |
| 答えたあと開始に失敗した、マージキューで止まった | 最新の Blocked に `choices` がない | 断る |
| 人が GitHub で列を動かした | ボードの Status が Blocked でない | 断る |
| カードが Done、ボードにない | `tasks()` に出ない | 断る |
| GitHub の失敗 | `RuntimeError` | `error` を返す。同じボタンをまた押せる |
| `task intake` が止まっていた | ntfy が文を持つ 12 時間のうちに起動 | 今の質問ならそのとき答えになる |

`intake-actions.json`(使ったトークン)は使いません。答えると Ready の出来事が書かれ、その質問は二度と「今の質問」に
ならないためです。

### 仕分けが動いている間に押したとき

`finish` は Blocked の通知のあとに replanner を動かします。ここで押すのは自然なので、ボタンは受けます。
Ready のカードは `waits_for` に「its last run, still running」と出て、前の実行が終わってから始まります。今の
`test_ready_while_the_replanner_runs_waits_for_it` が確かめている動きです。

- replanner の `answered` も次の実行に渡る。食い違えば、人のコメントが Goal への追加の指示として効く
- 答えたあとに `replan` の通知が来ることはある。その通知にボタンは付けない
- `task send-back --choice` は、今の `task send-back` と同じく、実行が残っている間は断る

### 答えの残り方と渡り方

Issue には、あなたの `gh` で、印のないコメントを書きます。

```markdown
Answer: 2. Save it as "Untitled"

Question: Should an empty name block saving?

(補足の文があれば、ここに入る)
```

- スマートフォンからなら、最後に `(from the phone, task intake)` を足す。どこから答えたかを後でたどれる
- 次の実行には `human_comments` が渡す。reviewer にも渡る。エージェントは `Comments:` に、何をしたかを書く
- 新しい渡し方は作らない。Goal も書き換えないので、`task check` の GO は古くならない

## データ

| ファイル | 書く者 | 読む者 | 変わること |
|---|---|---|---|
| `.task-report.md`、Issue のレポート、PR の本文 | エージェント、`finish` | 人、次の実行、Kiro、task-gpui | `## Blocked` の 1 行目の後ろも残る |
| `state/events.jsonl` | 今までと同じ(追記) | 今までの読む側、`asked` | Blocked の digest に `choices`。例 `["1. Block it (recommended)", "2. Save it"]` |
| `state/action.key` | `action_key` | 答えのトークンも | 形は同じ |

- `DIGEST_KEYS` の `reason` の後ろに `choices` を足す。通知の本文、`task events --digest`、`task show --digest` に出る
- `reason` は、選択肢があってもなくても `## Blocked` の 1 行目だけにする。今の `digest` は節の全部を `clip` するが、
  Issue に 1 行目しか書かないので結果は 1 行目だった。節の全部を残すと、選択肢のない複数行の Blocked で通知の文が
  変わってしまうため、`digest` の側で 1 行目に絞る。digest は 1 件で最大約 350 文字増える
- `StatusLifecycle` は変わらない(Blocked → Ready はもうある)
- `task show --json` は、最初の版では変えない。レポートがそのまま入っている。タスク 4 で `question` を足す
- GitHub の欄、列、設定は増えない。人が画面ですることもない

## 外部の呼び出しと費用

| いつ | 増える呼び出し |
|---|---|
| Blocked になるとき | GitHub 0。ntfy の通知は同じ 1 件にボタンが付くだけ |
| ボタンを 1 回押す | GraphQL 約 5 ポイント(欄 1、カード 100 枚ごとに 1、コメント 1、Status 1、先頭へ 1)。REST 0。つないだカードはチームへの写しが今と同じだけ。ntfy は送り 1 と返事 1 |
| `--choice` で答える | 今の `task send-back` と同じ。`asked` は手元のファイルだけ |
| 偽の、または古いボタン | GitHub 0(列だけが違うときは、ボードの読みの約 2) |

- コメントと Status の点数は「1 前後」で、測った値ではない(lld.md の 7 章と同じ)
- `task watch` の 1 時間あたりの費用は変わらず、約 60 ポイント。毎分の同期に呼び出しを足さない
- 答えのたびに実行が 1 回増える。`task start` と同じ、エージェント側の費用がかかる

## 失敗したとき

- 選択肢が読めない: 実行のログに 1 行書き、選択肢なしの Blocked にする
- ボタンを作れない(鍵のファイルが書けないなど): ボタンなしで通知する。今の `review_actions` と同じ
- `task intake` の設定がない: ボタンなし。本文に選択肢は出る
- コメントのあとに Status の変更が失敗: カードは Blocked、コメントは残る。もう一度押すとコメントは 2 つになる。
  今の `task send-back` と同じ
- `events.jsonl` に書けない: `asked` が見つからないので断る。文で答えられる
- ファイルを書く者は増えない。答えは人のコメントと Status だけなので、動いている実行の記録には触らない
- CLI とボタンで同時に答えると、コメントが 2 つ残ることがある。実行は `launch_lock` で 1 つだけ。食い違えば、エージェントは
  推測せずに報告する(PROMPT の今の決まり)。まれなので、ロックは足さない

### ほかの仕組みとの関係

- 同時実行の上限: 答えたカードも、ほかの Ready のカードと同じに枠が空くのを待つ。優先はしない
- autopilot: Ready に戻すのは一度も動いていないカードだけなので、Blocked には触らない。答えたあとの実行がレビューを通れば、
  今までどおりマージキューに入る
- autopilot の「Blocked を片付ける」([autopilot-unblock.md](autopilot-unblock.md))は未実装。入っても、先に動いたほうが Status の
  出来事を書くので、残りのボタンは断られる
- In review の CI の自動修正(別の設計)がなくても成り立つ。両方とも `action_message` を触る場合は、PR の順番だけ合わせる。
  そちらが付ける Blocked に選択肢は付かない

### 信頼の境界

- 選択肢はエージェントが書いた文で、選ぶとあなたの名前のコメントになる。そこで全文を見せ、長い選択肢は受けない
- 通知のトピックを読める人は、ボタンを押すのと同じ文を送れる。今の Merge と Reject と同じ強さ。トピックの名前か
  `ntfy_token` で守る。ボタンでできるのは、出した選択肢のどれかで 1 枚を走らせ直すことだけ

## 互換性

- 古いレポート、古い出来事: 選択肢なし。今までと同じ
- 古い `task intake` と新しい通知: `not a button's message` と記録して何もしない。`task update` は `task intake` を
  再起動しないので、更新のあとに再起動が要る(setup.md に今もある注意)
- 古い Kiro の拡張と task-gpui: `## Blocked` を Markdown で表示するので、選択肢も出る
- task-rs(`rust/`): 直さない。TUI は知っている digest のキーだけを出すので、質問は出て、選択肢は出ない
- エージェントのベンダー: 形式は Markdown だけ。どのエージェントでも同じ
- Windows: 標準ライブラリだけで、改行は `splitlines` で読む。`--choice` とトーストの本文は動く。`task intake` を常駐させる
  手順は Linux のものしかなく、Mac と Windows ではターミナルで開いておく

## 確かめ方

`tests/test_task.py`(偽物の GitHub と ntfy)に足します。

- 選択肢のあるレポート: Issue、PR、出来事、通知に、質問と選択肢とおすすめが出る
- 崩れた形(上の表の行ごと): カードは Blocked になり、文は Issue に残り、ボタンは付かない
- 選択肢のない今の Blocked: 1 行なら Issue のコメントも digest も足す前と同じ。複数行なら、Issue には全部が残り、digest の
  `reason` は 1 行目だけ
- `--choice 2`: コメントが 1 つ、印なし。次のプロンプトと reviewer に入り、同じ PR が更新される
- `--choice` の断り: 選択肢がない、範囲の外、Blocked でない。どれも何も書かない
- ボタン: 1 回目で Ready。二度押し、別の選択肢、新しい質問、偽のトークン、別のカードのトークンは何も変えない
- replanner が動いている間のボタン: 1 つの worktree で 2 つの実行が動かない

実際に確かめること: Android と iOS の ntfy で、ボタンが 3 つ見えて押せること。日本語の選択肢の見え方。

守る約束(lld.md の 9 章に足すもの): 選択肢の答えは、今の質問にだけ効く。コメントを残してから Ready に戻す。
読めない選択肢は、選択肢のない Blocked と同じに扱い、実行を止めない。

## タスクの分け方

1 と 2 が最初の版で、1 つの PR にまとめます。3 と 4 は、使う入口が決まってから登録します。

1. **選択肢を読んで見せる**: `choices_of`、`AgentReport`、`digest`、`DIGEST_KEYS`、`worker/PROMPT.md`、task-format.md
   - 受け入れ条件: 選択肢が Issue、PR、通知の本文、`task events --digest` に出る。崩れた形と古いレポートは今までの Blocked
   - PROMPT の見出しを数えている今のテスト(`test_the_report_the_worker_is_asked_for_...`)も合わせる
2. **`task send-back --choice`**: `asked`、答えの文、`cmd_send_back`、`/chief` のスキル、usage.md、README 2 つ(`--blocked-by 1`)
   - 受け入れ条件: 番号 1 つで、コメントが残り、同じ PR で走り直す。今の質問がなければ何も書かずに断る
3. **通知のボタン**: `answer_actions`、`answer_message`、`ntfy_post`、`action_message`、operations.md、setup.md(`--blocked-by 2`)
   - 受け入れ条件: ボタン 1 回でカードが再開する。「断る場合」の表のとおりに断る。Merge と Reject は変わらない
4. **Kiro の判断の画面のボタン**(あと。`--blocked-by 2`): `task show --json` に `question`(`time`、文、選択肢)を足す。押すと確かめてから
   `send-back <id> --choice <番号> --asked <時刻>`。`--asked` は、画面を開いている間に質問が変わったら断るため
   - 受け入れ条件: 選んで確かめると再開する。古い画面からの答えは断る。lld.md の約束 27 も直す

CI: `bin/task_hub.py` を変える PR は、全部のテストが動きます。1 と 2 は、片方だけでは使えないので 1 つの PR にします。

## HLD・LLD に入れる変更

- hld.md
  - 2 章の図: `task intake` の線に「選択肢のボタン」。3 章の表: `task intake` の「Ready には動かさない」を「選択肢の答えのときだけ、
    そのカードを Blocked から Ready に戻す」に
  - 4.1: 止まったときの段落に、選択肢で答える流れ
  - 6 章: 答えのボタンの HMAC の中身と、今の質問だけを受けること
- lld.md
  - 1 章: `AgentReport` と新しい関数。3 章: `task send-back` と `task intake` の行。4.11: `--choice` の流れとボタンの図
  - 5 章: 出来事の `choices`。7 章: ボタンの費用。8 章: 失敗の行。9 章: 守る約束
- design.md: 新しい決定事項(選択肢は `## Blocked` の中、質問は 1 つ、答えは人のコメント、ボタンは今の質問だけ)。
  決定事項 22 と 27 から参照する
- operations.md: digest の表と「1000 文字に収まる」の数字、ボタンの節、「Ready には動かしません」が文での登録の話であること

## ドキュメントとのずれ

- `run_replan` のコメントは「Answer in the Goal, then move the card to Ready」とだけ書く。今はコメントと `task send-back` でも答えられる
  (決定事項 24、41)。タスク 2 で文を直す
- `skills/chief/SKILL.md` の「When the user answers a Blocked task」は、Goal に書き足して `task start` する手順のまま。Goal を変えると
  `task check` の GO が古くなる(`goal_hash`)。タスク 2 で `task send-back` に直す

## 決めてほしいこと

どちらも通知のボタン(タスク 3)の話です。最初の版(1 と 2)は、答えがなくても進められます。

1. **スマートフォンのボタンで、カードを Ready に戻してよいか。** 決定事項 22 は「スマートフォンから送った文では Ready に動かさない。
   始めるのは人」です。文での登録はこのまま変えず、答えのボタンだけを例外にします。
   - おすすめ: よい。押すのは人で、一度承認したカードの続きに限る。Merge と同じ HMAC と、今の質問だけを受ける決まりで守れる。
     認めないと、コメントは残っても再開せず、「選ぶだけで再開」にならない
2. **ntfy と `task intake` を、いま使っているか(使うつもりか)。** 通知のボタンには両方の設定と、`task intake` の常駐が要ります。
   - おすすめ: 使うなら、タスク 1、2、3 の順。使わないなら、3 と 4 を入れ替えて Kiro のボタンを先にする。3 と 4 は互いに
     待たないので、入れ替えても作り直しはない
