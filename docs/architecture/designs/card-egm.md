# カードごとの Goldfish(Review と Readiness の行)

## 何を、なぜ

- 困っていること: Goldfish のレビュー(`[runner] review_mode = goldfish`)と、Ready の前の確かめ
  (`[runner] readiness = require`)は、どちらも task-hub 全体の設定しかない。一部のカード(例: 新しいリポジトリを
  一から作る 10 枚)だけで使いたいとき、全体に入れると、ほかのリポジトリのカードまで時間と token が約 3〜4 倍になり、
  `task check` の GO が無いと始まらなくなる。2026-10-28 に一度全体に入れて、すぐ戻した
  ([lessons.md の 2026-10-27 の比べた結果](../lessons.md#自動レビューの-agent-と-goldfish-を比べる-2026-10-27タスク-253)
  でも「カードごとに選べるとよい」と書いた)
- やること: Goal の 1 行で、そのカードだけの `review_mode` と `readiness` を決められるようにする。
  `Autopilot: off` と同じ書き方(行の頭と終わりの空白、大文字と小文字、箇条書きの印、強調、終わりの句点を問わない)

  ```
  Review: goldfish
  Readiness: require
  ```

  - `Review:` の値は `agent` か `goldfish`。`Readiness:` の値は `off`、`warn`、`require`
  - カードの行が `[runner]` の設定より優先する(全体が `goldfish` でも、カードに `Review: agent` があれば agent)
  - 行が無いカードは、今までどおり `[runner]` の設定
  - 知らない値(`Review: fish`)は、その行が無いものとして扱う(行を書く前と同じ動き。今の Goal にたまたま
    `Review: yes` のような行があっても、止まらない)
- やらないこと: 新しい設定項目、レビューの中身(worker/REVIEW.md・READINESS.md)の変更、drift report の変更、
  ほかの `[runner]` の項目(`review_retries` など)をカードで変えること

## 変わる部品(HLD)

| 部品 | 変わること |
|---|---|
| ボードを読む(`tasks()`) | 変更: Goal から `Review:`・`Readiness:` の行を読み、カードに `review_mode`・`readiness_mode` を持たせる(`autopilot_off` の隣) |
| 自動レビュー(`review()` の段) | 変更: モードを「research なら agent、カードの値、`[runner] review_mode`」の順に決める |
| Ready の前の門(`readiness_gate`) | 変更: カードごとのモード(カードの値、なければ `[runner] readiness`)で判定する。全体が `off` でも、値のあるカードは読む |
| `task list` | 変更: `readiness` の列を、全体が `off` でも、値のあるカードが 1 枚でもあれば出す |
| `task review --no-write`(試し) | 変更: `--mode` が無ければカードの値、なければ `[runner] review_mode` |

```mermaid
flowchart LR
    goal["Goal の本文"] --> parse["tasks()<br/>変更: Review/Readiness の行を読む"]
    parse --> gate["readiness_gate<br/>変更: カードのモード"]
    parse --> rev["review の段<br/>変更: カードのモード"]
    cfg["[runner] review_mode / readiness"] --> gate
    cfg --> rev
```

## 流れ(LLD)

- 出来事・Status・段階は増えない。`readiness` の出来事、`waits_for` の理由の文、Review 欄の値は今までと同じ
- ファイルの形式は変わらない(`readiness.json`・`board-cache.json` に新しい項目を足さない。モードは毎回 Goal から読む)
- 外部の呼び出しは増えない(Goal は今も `tasks()` で読んでいる)

## 確かめ方(テスト。偽物の GitHub で)

- 全体が `agent` のとき、`Review: goldfish` のカードだけ goldfish のレビューになる(レポートが隠れる)
- 全体が `goldfish` のとき、`Review: agent` のカードは agent になる
- 全体が `off` のとき、`Readiness: require` のカードは GO が無ければ始まらず(`waits_for` に理由)、オートパイロットも
  Ready に移さない。行の無いカードは始まる
- 全体が `require` のとき、`Readiness: off` のカードも GO を求める(カードの行は厳しくするだけ。Issue を編集できる人なら
  だれでも行を書けるため。#164 のレビューで変えた)
- 全角のコロン(`Readiness：require`)でも効く。コードブロックの中の行は数えない
- research のカードは、`Review: goldfish` があっても agent のまま(今の決まりのまま)
- 書き方の揺れ(`- **Review: goldfish**`、`readiness: REQUIRE.`)でも効く。知らない値は行が無いのと同じ

## 直す文書

- `docs/task-format.md`: `### Autopilot: off` の隣に `### Review と Readiness` を足す
- `docs/usage.md`: `review_mode`・`readiness` の説明に「カードの行が優先」を 1 行
- `README.md`・`README.ja.md`: 自動レビューと Ready の前の確かめの行に、カードごとに決められることを 1 文
- `docs/architecture/lld.md`: Goal から読む印の段落(`autopilot: off` の段落)に 2 つを足す
- `docs/design.md`: 決定事項に 1 つ足す
