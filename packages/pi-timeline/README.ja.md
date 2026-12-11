# pi-timeline

エージェントの作業計画を、editor の上に 1 行で出し続ける pi extension。DSH の公式 timeline プラグイン相当の最小版。

```
timeline  3/7  ████░░░░░░  ▶ widget を書く 1m20s  !1
```

`alt+t`（または `/timeline`）でタスク一覧の全画面を開く。

## Install

```sh
pi install @335g/pi-timeline
```

## コマンド

| コマンド | 動作 |
|---|---|
| `/timeline` | タスク一覧の全画面を開く（`alt+t` と同じ） |
| `/timeline-reset` | 計画と footer の行を消去 |
| `alt+t` | タスク一覧の全画面を開く（ショートカット） |

## 何が出るか

- 進捗バー、完了数、実行中タスクと経過時間、ブロック中の件数（1 行）
- `alt+t` / `/timeline` で開く一覧: 親子のタスクツリー、状態、所要時間、合計作業時間。選択したタスクのメモ・結論は `enter` で展開する。
- 開いている間だけ 1 秒ごとに再描画する（閉じているときは何もしない）

## `timeline` ツール

モデルは `timeline` ツールで計画を出す。タスクは id で照合される：同じ id は更新、新しい id は末尾に追加、送らなかったタスクは残る。id を再利用すれば所要時間は引き継がれる。

前の計画がすべて `done` のときに新しい id を送ると、完了済みの一覧は自動で消えて新しい計画に置き換わる。

```json
{ "tasks": [
  { "id": "1", "title": "プランを立てる", "status": "done", "result": "3 タスクに分解した" },
  { "id": "2", "title": "widget を書く", "status": "active" },
  { "id": "2.1", "title": "描画を切り詰める", "parent": "2" },
  { "id": "3", "title": "テストを走らせる", "status": "blocked", "note": "typecheck 待ち" }
] }
```

- `status`: `pending`（既定）/ `active` / `done` / `blocked`
- `result`: タスク完了時の結論（`/timeline` でタスクを選んで `enter` を押すと `→ ...` と展開される）
- 状態が `active` になった時刻と `done` になった時刻だけを記録する。所要時間はその差分。
- 空 id・空 title・重複 id は捨てる。存在しない親は根に戻す。
- 途中で別の仕事が降ってきたら、新しいタスクだけを送れば追加される（既存はそのまま）。

## 状態と保存

計画は `pi.appendEntry("pi-timeline", ...)` でセッションの JSONL に保存する。セッション再開・分岐・`/reload` で復元する（ブランチ上の最新を使う）。

`/timeline-reset` で計画・footer の行・herdr 用の写しをまとめて消去する（空の状態を保存するので復元されない）。
写しは空にせず消す。herdr の Timeline ペインは「計画が無い」表示に戻り、空の計画が残らない。

同じ内容を `~/.pi/agent/timeline/<folder>.json` にも写す（作業フォルダを鏡写しにする。`PI_CODING_AGENT_DIR` を尊重）。herdr のペインがリポジトリを見ずに読めるようにするため。

## 設定

`~/.pi/agent/settings.json`（またはプロジェクトの `.pi/settings.json`）:

```json
{ "piTimeline": { "footer": "plain" } }
```

`bar`（既定）は footer の行に `done/total` とバーを出す。`plain` はラベルと実行中のタスク・経過時間だけを残し、比率とバーを落とす。[pi-timeline-herdr-view](../pi-timeline-herdr-view) が同じものを出しているとき用。読むのは `session_start` なので、変更は `/reload` で反映される。

## キー

| キー | 動作 |
|---|---|
| `alt+t` | timeline を開く |
| `esc` / `q` / `ctrl+c` | 閉じる |
| `↑` `↓` | タスクを選択（表示が追従） |
| `enter` | 選択タスクの詳細（note / result）を開閉 |
| `pageUp` `pageDown` | ページ単位で選択移動 |

## 制約

- 常設ペインは無い。組み込み footer の下に 1 行足すだけなので、詳細はショートカットで開く前提。
- 定時報告（モデルへの割り込み送信）はしない。見たいときに開く方がトークンを使わない。
- サブエージェントの進捗は別途。親の timeline には手で行を足す。

## 開発

```sh
npm test           # src/timeline.ts のロジック
node selfcheck.ts  # 拡張の配線（stub API で tool / footer 1 行 / 全画面 / 復元）
```
