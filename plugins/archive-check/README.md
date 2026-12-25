# Archive Check for Claude Code

Claude Code Desktop（Code タブ）の入力欄の上に、そのセッションをアーカイブしてよいかを小さな札で出す mod（Claude Code のプラグイン）。札を押すと右側に枠が開き、理由と、その場でできる操作が並ぶ。

An unofficial Claude Code mod that shows, above the prompt in Claude Code Desktop, whether the session is safe to archive: **Done**, **Check** or **Busy**. Press the badge to open a pane on the right with the reasons and an action for each (mark a follow-up done, ask Claude to commit, push, schedule or start a suggested task, answer a waiting wrap-up question, ask Claude to tidy up the artifacts this session created). It also keeps "follow-ups" — checks that can only be done later — that Claude writes down, so you notice them before archiving.

Anthropic の公式のものではありません。

## 札

| 札（en / ja） | 意味 | 何で決まるか |
| --- | --- | --- |
| `Busy` / `作` | アーカイブすると作業を失う | 未コミットの変更 / 今のブランチ（HEAD）の、remote に無いコミット（HEAD がマージ済みの PR の head と同じなら除く）/ 未起動の提案カード（期限切れは除く）/ 動いている背景タスク（`run_in_background` の Bash・PowerShell と Monitor。終わりの知らせが届くか、TaskStop で止めるまで）/ 動いているエージェント |
| `Check` / `注` | アーカイブしてよいが、先に確かめること | 後続 / このセッションで作った Artifact（片付けを頼むか残すまで）/ 開いた PR の CI が終わっていない / 返事待ち（最後の wrap_up の質問・AskUserQuestion・「新しいセッションか、ここでやるか」）/ タスク一覧の残り / 開いた PR / 材料が読めなかった |
| `Done` / `済` | どれも無い | |

- 材料（Desktop の記録・git・PR の状態・会話・設定 `guide` の Markdown）が読めなかったとき、判定が途中で失敗したときは `Done` にせず `Check` にして、枠に何が読めなかったかを出す。git の管理外のフォルダは「失うものが無い」として扱う
- 1 分ごとと、ツールの呼び出し・ターンの終わり・背景タスクの終わりの知らせが届いたときに判定し直す
- 背景タスクの終わりの知らせは、Claude が作業している最中に届いても拾う（その知らせは mod が読める会話の行 `$.session.messages()` には出ず、届いた時点でしか拾えない）

## 右側の枠

札を押すと開き、もう一度押すと閉じる。「アーカイブすると失うもの」「アーカイブする前に確かめること」に分けて並べ、行ごとに操作を付ける。

| 行 | 操作 |
| --- | --- |
| 後続 | `Mark done`（mod だけで消す）/ `Schedule`（予定タスクにするよう Claude に頼む） |
| 作った Artifact | `Ask to tidy up`（要るかを調べて要らないものを消すよう Claude に頼む）/ `Keep`（mod だけで枠から外す）/ 1 件なら `Open` |
| 返事待ちの wrap_up の質問 | 質問の選択肢と同じ返事を送る（`commit` などアプリの操作は、同じことを Claude に頼む） |
| 未起動の提案カード | `Ask to start`（起動を Claude に頼む） |
| 未コミットの変更 / remote に無いコミット | `Ask to commit` / `Ask to push` |
| 開いた PR | `Open`（GitHub の PR を開く） |

- 「頼む」ボタンは、その依頼文を自分で入力したのと同じ形でこのセッションに送る（`$.prompt.submit`）。Claude が動いている間に押すと、そのターンが終わってから届く
- 枠に出すのはこのセッションのものだけ。他のセッションが書き出した後続は出さない

## 後続

「今やる作業は無いが、時間が経たないと結果が分からない確認」（3 日後に反応を見て値下げを決める / 数日使ってから効いたか確かめる など）。mod が登録するツール `mcp__archive-check__followup` で Claude が書き出し（`add` / `done` / `list`）、いつ書き出すかの指示を mod がシステムプロンプトに 1 節足す。後続はセッションごとに mod の store に置き、CLI が止まって開き直しても残る。

## 作った Artifact

使い終わった claude.ai の Artifact（前後の比較・確認用のページなど）が、要るのか要らないのか分からないまま残り続けるのを、畳む前に拾うための行。
このセッションで新しく作った Artifact（Artifact ツールの公開か、claude-artifacts の MCP の `publish_files` / `publish_version` / `create_from_type`。型から作ったものを含む）を
会話の記録から拾う。前の会話の Artifact の更新（`url` か `slug` を渡した公開）と資産の上げ下ろしは数えず、このセッションで消したものは外す。読むのはメインの会話の新しい 4096 件までで、エージェントが公開したものは数えない。

- 要るかどうかの判断と削除は Claude と本人に任せ、mod は消さない（消すのは Claude の道具）。`Ask to tidy up` は、作った Artifact の
  URL を並べて「artifact-sweep で調べて、要らないものを消して」と頼む。artifact-sweep は作者の手元の skill で、このリポジトリには入っていない。
  無ければ、それぞれがどこから張られているかを調べ、消す前に聞くよう頼む文になっている
- 頼んだ分（依頼が入った分）と `Keep` を押した分は、このセッションの枠に出さなくなる。あとで同じセッションで作った分は、また出る

## 設定

| 項目 | 既定 | 中身 |
| --- | --- | --- |
| `language` | `en` | `en` は英語（Done / Check / Busy）、`ja` は日本語（済 / 注 / 作）。画面の文言・ボタンが送る依頼文・Claude への既定の指示が切り替わる |
| `guide` | 空 | Claude に渡す「後続をいつ・どう書き出すか」の指示を、この Markdown ファイルの中身に差し替える（`~` はホーム）。自分の決まり（予定タスクの作り方など）を書く場所。読めないとき・中身が空のときは既定の指示を使い、枠に「読めなかった」を出す（その間、札は `Check` になる） |

```sh
claude plugin install archive-check --marketplace tanmen/claude-tanmen-plugins --config language=ja --config guide=~/archive-check.md
```

入れたあとに変える（名前は `archive-check@tanmen` の形で渡す。変えたあとは Claude Code を起動し直すと効く）:

```sh
echo '{"language":"ja"}' | claude plugin configure archive-check@tanmen --values-stdin
```

## 読むもの・書くもの

- 読むだけ:
  - Desktop のセッションの記録（Windows は `%LOCALAPPDATA%\Claude-Data\claude_*\claude-code-sessions\…\<セッション>.json`、次に `%APPDATA%\Claude\claude-code-sessions\…`。中に `claude-code-sessions` がある候補を順に見る。macOS は `~/Library/Application Support/Claude/claude-code-sessions/…`）。このセッションの分だけ。アプリの内部のファイルで、形が変わると読めなくなる
  - `~/.claude/sessions/` の各 json（使うのはこの CLI の起動時刻だけ）
  - 作業フォルダの `git rev-parse` / `git status` / `git rev-list`、このセッションの会話（ツールの呼び出しと結果を含む）とエージェントの一覧、設定 `guide` の Markdown
  - このセッションに入ってくるプロンプトのうち、`prompt.submit` の origin が `task-notification` のものの本文（背景タスクやエージェントの終わりのほか、Artifact のコメントや check-in など、Claude Code が差し込む知らせも同じ origin で届く）。拾うのは `<task-notification>` の中の task-id と status だけで、本文は残さない。ほかの origin のプロンプトは読まず、どれも止めも書き換えもしない
- GitHub に問い合わせる: PR の状態を `gh pr view` で引く。このセッションの記録に載った開いている PR ごとに、同じ PR は 3 分に 1 回まで（判定は 1 分ごととツールの呼び出しのたび）。今のブランチに remote に無いコミットがあるときは、マージ済みの PR も引く。資格情報は gh が持ったままで、mod には渡らない
- 書く: mod 自身の store（後続、枠に出さなくなった Artifact の id、このセッションで最後に「頼む」ボタンを押した結果。依頼文の本文は残さない）だけ。アプリの記録やリポジトリには書かない

## 必要なもの

- Claude Code Desktop の Code タブ（手元で動くセッション）。ターミナルの Claude Code にも読み込まれ、札は出さないが、後続のツールとシステムプロンプトの 1 節は入り、判定（git など）も回る。ターミナルで書き出した後続は Desktop の枠には出ない（そのセッションで `list` を呼ぶと読める）
- PR を見るには `gh`（ログイン済み）
- Claude Code 2.1.295（Windows 版 Desktop に同梱のもの）で確かめた。背景タスクの知らせの届き方は 2.1.299 で確かめた。Windows の記録の場所（`Claude-Data`）は 2.1.317 で確かめた。macOS の記録の場所は確かめていない。mod の API（function hooks）は early access で、版が上がると動かなくなることがある

## usage-bars と並べる

[usage-bars](../usage-bars) と一緒に入れると、札がバーの左に並んで 1 行になる。どちらが先に読み込まれても同じ並びで、usage-bars のバーを押して詳細を開いている間も、札はバーの横（下端）に付く。ほかの mod が同じ帯に描いているときも、その行の左に札が付く。

Claude Code 2.1.325 から、入力欄の上の帯は mod ごとの行に分かれ、そのままだと縦に積まれる。並べているのは archive-check の側（帯の行の並びを決める hook）だけなので、usage-bars の版は問わない。この並べ方は 2.1.325 の帯の作りに合わせてあり、それより前の Claude Code では一緒に入れると正しく出ない。

## 外すとき

```sh
claude plugin uninstall archive-check@tanmen
```

## 開発

リポジトリの根で `scripts/check.sh` を回すと、validate・test・型チェックをまとめて回せる（名前を外すと全部の mod。道具の探し方は usage-bars の README の「開発」と同じ）。

```sh
sh scripts/check.sh archive-check
```

1 つずつ回すなら、mod のフォルダで:

```sh
claude plugin validate .
claude plugin test .
```

作業中の mod は `claude --plugin-dir .` で読み込める。型チェックは usage-bars の README の「開発」と同じ（一度 `--plugin-dir` で起動すると `.claude-plugin/types/` が置かれ、`tsc -p .` が通る）。

## License

MIT
