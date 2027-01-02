# Changelog

## 0.6.0（2027-01-01）

- 標準イメージには従来の8個に加え、管理画面、予定とタスク、タスクボード、スマホ連携、見張りを同梱しました。追加の5個は管理者が選択して導入します。
- 権限の追加を拒否された場合や登録元が違う場合には、既存のプラグインを外さずに更新を止めます。管理者が停止したものも自動で起動しません。
- 予定とタスクで個人と会社の担当分を切り替えられます。実際の利用には会社ごとの設定とアクセス権が必要です。

| plugin | 前の版 | この版 |
| --- | --- | --- |
| ai-company | 0.6.0 | 0.7.0 |
| mobile | 0.27.8 | 0.27.12 |
| tasks | 0.6.2 | 0.7.0 |

- 標準イメージで追加のプラグインを選べるようにしました。権限追加の拒否や登録元の相違がある場合は更新を止め、既存の登録を維持します。標準版のモバイルAPIは会社の所有者だけに制限します（mobile 0.27.12）。

- iPhone でコメントと履歴の日時を正しく表示し、通知の取得が遅れたときに他の処理が止まらないようにしました（mobile 0.27.11）。

- コメントを送信直後に画面に表示し、保存を自動で確認します。結果の重複を防ぎ、報告に失敗した場合は同じ結果を再送します（mobile 0.27.10）。

- タスクに追加したコメントを次の同期で共有相手にも反映します。長いやり取りでも直近20件を表示します（tasks 0.6.4）。

- スマホのカンバンで空の列を表示し、カードをドラッグして移動できます。旧形式の契約で確認済みの前工程を照合し、次の承認を同じ親に表示します（mobile 0.27.9）。承認の必要な仕事は端末からの直接移動を拒否します（tasks 0.6.3）。

## 0.5.0（2026-12-29）

- 新しい担当には役割別の指示と共通ルールを設定します。同じデータで新版を起動すると、秘書・デザイン課・調べもの係の未編集の配布部分を更新し、個別に書き換えた部分を保留します。追記は残ります。
- 担当が判断を求める前に、過去の回答や送信の記録を照合し、個別に決められる質問を分ける手順を共通化しました。起動時は同梱プラグインと稼働版も照合します。

### 関連アプリとプラグインの変更

以下は同じ期間に更新された各製品の変更です。スマホ連携には別途 mobile と通知サービスが必要です。標準コンテナで自動的に有効にはなりません。

- mobile 0.27.8。通信制限で拒否された回答を待機後に再照合します。差し戻しの上限に達した質問は担当側に保留し、修正が通ったら届けます。

- モバイル 1.1.28、mobile 0.27.7。受付済みの依頼を本人の一覧から除き、依頼前の照合と審査を担当間で統一しました。

- モバイル 1.1.27、mobile 0.27.6。判断カードの内部情報を取り除き、質問ごとの説明、選択状態、任意入力と承認前の確認を改善しました。

- secretary 0.5.0。販売・購入・配送で予約と実績を分け、取引先で発送を確認した場合にだけ古い発送準備の問いを取り下げる手順を追加しました。本人の出品取引を読み取る追加手順は接続済みの会社で使えます。

- モバイル 1.1.25、mobile 0.27.4。対応する通知 API と組み合わせ、PC の QR コードと番号照合で端末をつなげます。従来のサインインと接続も使えます。通知 API が未設定のときは必要な設定を表示し、端末の解除に失敗したときは再試行できます。

- モバイル 1.1.21、mobile 0.27.0。アプリの表示名を AI Agent に変更しました。タスクの画面で回答を選び、案件ごとの会話をさかのぼれます。日本語の音声入力は端末内で処理します。添付を担当が受け取るには、添付の受け渡しに対応した通知サービスとプラグインが必要です。

- board 0.5.1、ai-company 0.5.1。秘書の返信のうち、資料をタスクに結ぶための行（`親タスクID：…`）を PC の会話に出さないようにしました。

- tasks 0.6.0、ai-company 0.5.0。PC のタスクの「今日」を、スマホアプリと同じ「自分のタスク」「AI に依頼中」に分け、次の予定・遅れ・AI の状態を出します。AI の仕事の工程（今の作業・全工程・元の情報）を見られ、前の工程が済むまで次の作業は開けません。タスクから受信箱・元の仕事・元の会話へ移れ、秘書の返信の資料をタスクの中で読めます。範囲「自分の物」を足し、ほかの人が先に変えていた時は上書きせずに知らせます。担当へ渡す前の確かめに、コメントと添付と子の数が出ない不具合を直しました。

- mobile 0.26.0、tasks 0.5.0。PC のタスクでも、AI の仕事との結び付きを返し、AI の作業待ちと本人の未完了を分けます。別の会社の仕事の写しは、その会社を開いた時だけ出ます。自分で足したタスクはどの会社でも出ます。本人の仕事の工程を読む口を足しました（画面への表示は次の段）。

- モバイル 1.1.12、mobile 0.25.0、tasks 0.4.2。本人の依頼と確認に対応する会社の親を同期し、既存の確認も同じIDで紐づけます。「今日」と秘書から工程をたどり、順不同の項目はチェックリストで確認できます。確認用の印は端末内に保存し、正式な回答は元のカードで行います。

- mobile 0.24.1、tasks 0.4.1。本人が担当の未完了課題を未着手候補と進行中も含めて同期します。個人の会社に届く宛先未指定の確認も、名簿の持ち主のタスクにのみ反映します。

- モバイル 1.1.11、mobile 0.24.0、tasks 0.4.0。秘書への依頼と本人宛ての確認をタスクに結び、AIの作業待ちと本人の未完了を分けます。同じ返事の受信箱と会話での重複通知を抑え、ライトとダークを選べます。

| plugin | 前の版 | この版 |
| --- | --- | --- |
| ai-company | 0.3.0 | 0.6.0 |
| board | 0.5.0 | 0.5.2 |
| mobile | 0.23.2 | 0.27.8 |
| secretary | 0.4.0 | 0.5.0 |
| tasks | 0.3.4 | 0.6.2 |

## 0.4.2（2026-12-24）

初回起動の Docker コマンドとオフィスの画面を README に追加しました。モバイルアプリ 1.1.9 では秘書の返信を資料として開き、明示された作業の進み具合や親子タスクの担当を確認できます。デモはサインインせずに試せます。アプリの配布状況は各ストアでご確認ください。

The README now includes a Docker quick start and an office preview. Mobile 1.1.9 adds report previews, checklists, task ownership and a demo that works without signing in. Mobile availability depends on each store.

## 次の版（未公開・出す時に版の節へ移す）

モバイルのプラグイン 0.23.4 で、アプリから承認・却下した時に、依頼した担当が元のタスクとつながったまま動き出すようにしました。これまでは承認した送信が実行されずに止まることがありました。本体との通信が詰まった時も、時間を区切って別の道で反映します。承認カードには内部の ID を出さず、宛先と件名を見出しつきで表示します。秘書のプラグイン 0.4.1 で、この時に仕組みが書く文を、持ち主の言葉として数えないようにしました。

Mobile plugin 0.23.4 resumes the requesting agent on the original task after you approve or reject from the app. Previously an approved send could stall. If the connection to the host hangs, the decision now falls back to another route in time. Approval cards no longer show internal IDs and now label the recipient and subject. Secretary plugin 0.4.1 no longer treats these automatic notes as the owner's own words.

モバイルのプラグイン 0.23.5 で、質問に返事をした後に担当が出し直した質問を、まとめて確かめる待ち（15 分）なしで確かめるようにしました。

Mobile plugin 0.23.5 checks a question right away when an agent reissues it after your reply, instead of holding it for the 15-minute batch.

図書室の接続サーバー 1.1.0 で、承認済みの接続を再起動後も引き継げます。旧版から移行する場合のみ、OAuth 接続を一度登録し直してください。保存先と失効手順は[接続の手引き](docs/library-mcp.md#停止と試験)をご覧ください。

Library gateway 1.1.0 keeps approved connections across restarts. Re-register existing OAuth connections once when upgrading from the in-memory version.

[図書室の接続サーバー](docs/library-mcp.md) を設定すると、外部 AI から自分の記録を検索・追加・訂正できます。書き込みを許可した接続では会話からの自動記録が既定で有効です。手動だけにする場合は `learning: false` を指定してください。食い違う候補は本人の確認まで保留します。

With the [library gateway](docs/library-mcp.md), external assistants can search and update personal notes. Automatic capture defaults to on for writable connections. Set `learning: false` for manual writes only. Conflicting proposals await the owner's decision.

**更新すると、秘書の声かけが始まります。** すでに使っている環境でも、更新後に起動係が秘書プラグインの設定へ `dailyThread: { "enabled": true }` を書きます。朝 8 時から夜 10 時まで（会社の時間帯）、秘書は見回りの結果を、その日の課題「今日の秘書 YYYY-MM-DD」に書きます。その日の最初の声かけには「昨日からの続き」を添えます。

- 始めたくない場合・止める場合は、秘書プラグインの会社の設定で `dailyThread` を `{ "enabled": false }` にしてください。人が書いた値は上書きしません。
- AI の起動の回数は増えません。見回り 1 回で読む量と書く量は増えます。
- 「秘書に話す」で送った文は、その日の課題がある間はそこに続きます。別の話にする時は「新しい話」を選びます。

### English

**After this update the secretary starts speaking to you.** On existing installations too, the launcher writes `dailyThread: { "enabled": true }` to the secretary plugin settings. Between 08:00 and 22:00 (office time zone) the secretary posts what it found on its rounds to one task a day, "今日の秘書 YYYY-MM-DD", and the first message of the day carries over what was left from yesterday. To keep it off, or to stop it, set `dailyThread` to `{ "enabled": false }`; a value a person wrote is never overwritten. The number of AI runs does not change, but each round reads and writes more. What you send to the secretary continues today's talk unless you choose "A new talk".

## 0.4.1（2026-12-23）

コンテナイメージの配布中にレジストリが `unknown blob` を返した場合に限り、試験済みのイメージを最大2回再送します。送信のたびに共通の版とCPU別の版を確認し、公開済みの場合や確認できない場合は停止します。プラグインの機能・設定は v0.4.0 と同じです。

### English

If the registry reports `unknown blob`, the release workflow retries the same tested image up to twice. Before each upload it checks both the shared and architecture-specific tags and stops if either exists or cannot be checked. Plugin behavior and configuration are unchanged from v0.4.0.

## 0.4.0（2026-12-23）

同じ問い合わせに返信が届くたびに仕事が分かれないよう、秘書プラグインに、未完了の親課題を探す機能を追加しました。

- 会社ごとに許可した取り込み担当が、問い合わせ番号やメールのスレッド ID で照合します。候補が一つに決まったときは親課題の ID を返します。
- 相手だけが一致したり、複数の候補が見つかったり、記録や再照合の結果に食い違いがあったりするときは保留します。担当は親を増やさず、確認後に取り込みを再開できます。
- [設定と使い方](https://github.com/EarthLinkNetwork/aioffice/blob/v0.4.0/plugins/secretary/README.md) に従って、会社の設定と担当の手順を更新してください。初期状態では無効です。照合は読み取り専用です。過去の記録の整理やメールの送受信は行いません。

### English

The secretary plugin can now look up an open parent task for follow-up mail. Authorized agents can match a reference number or thread ID. The lookup returns the parent ID for a unique match and puts ambiguous or conflicting matches on hold. This read-only feature is disabled by default. Configure it per company and update the intake instructions before use.

| plugin | 前の版 | この版 |
| --- | --- | --- |
| secretary | 0.2.6 | 0.3.1 |

## 0.3.0（2026-12-23）

AI オフィス 0.3.0 では、仕事を任せた後の期限と、送った証拠が課題に残っているかを確認するためのプラグインを公開しました。

- **見張り（watch）** は期限のある仕事、送信の証拠が見当たらない完了報告、外部で解決した問い合わせを確認します。書き込みを有効にすると担当への差し戻しや課題の完了も行います。まずは [読み取りだけの設定](https://github.com/EarthLinkNetwork/aioffice/blob/v0.3.0/plugins/watch/README.md) で確認してください。会社ごとの権限と接続先、定期実行の設定が必要です。
- **AI カンパニーの管理画面（ai-company）** から、所属する会社のオフィスや導入済みのタスクボードへ移動できます。一部のメニューは今後の拡張用です。
- **予定とタスク（tasks）** はプロジェクト別の仕事をリスト、カンバン、カレンダーで表示します。設定した時刻に秘書へ知らせることもできます。
- **スマホ連携（mobile）** では、複数の選択肢にチェックを入れて答える確認に対応しました。スマホアプリはテスト段階です。

これらは追加で導入するプラグインです。標準の Docker イメージには同梱していません。標準版では日英の期限案内と処理の既定値をそろえ、図書室のバージョン表記を修正しました。

### English

AI Office 0.3.0 adds three optional plugins. Watch checks deadlines, flags completed work that lacks proof of sending, and follows up on tasks resolved elsewhere. Start in preview mode before enabling changes. The AI Company console links to the office and installed boards for companies you belong to. Plans and tasks offers list, Kanban and calendar views with scheduled reminders. The optional mobile integration now accepts multiple selections. The mobile app remains in testing.

| plugin | 前の版 | この版 |
| --- | --- | --- |
| ai-company | （新規） | 0.1.1 |
| library | 0.1.0 | 0.2.1 |
| mobile | 0.18.1 | 0.22.1 |
| notify | 0.4.1 | 0.4.2 |
| office | 0.1.0 | 0.1.1 |
| tasks | （新規） | 0.3.2 |
| watch | （新規） | 0.1.0 |

## 0.2.0（2026-12-16）

AI オフィス 0.2.0 は、受信箱で「答えられない・消せないカード」を出さないことと、秘書が自分で直せる物は聞かずに直すことを中心にした版です。

### 受信箱（スマホアプリ）
- 押す口の無いお知らせ（報告・直してほしい・止まり）は、必ず「閉じる」で消せるようになりました。閉じた物は、中身が変わった時だけまた出ます。
- 出す前に、機械と AI の両方で「この中身だけで答えられるか」を確かめます（前提・選択肢・問いの文・量）。足りない物は書いた担当に戻して書き直させます。
- 担当が何度書き直しても直らない問いは、足りない所の印を付けて、元の選択肢のまま出します（答えられない一覧にまとめません）。
- 送れない相手への送信の承認は差し戻し、ほかの手（スキップ・自分でやる など）がある承認は、選べる判断のカードで出し直させます。
- カードの詳細の並びを「聞いている事 → 前提 → 送る物 → 選択肢 → 詳しく」にしました。

### 秘書
- 担当がエラーで止まり 30 分たっても戻らない時は、持ち主に聞かずに秘書へ直す課題を作ります。お知らせは「秘書に直させています」の報告になります（一時的な失敗ではお知らせを出しません）。
- 答えの無い提案を 24 時間ごとに催促し、残る仕事は担当に回します。
- AI の利用枠で止まりにくくし、止まった時は受信箱に出ます。朝の語りかけが届くようにしました。
- 見回りの間隔を設定（`roundIntervalMinutes`・60〜720 分・既定 60）で変えられるようにしました。

### タスクボード（PC）
- PC のタスクボードから秘書に話せるようになりました。読んでいる間に来た返事を取りこぼしません。

### 新しい plugin
- question-intake（外からの質問の受け口）
- rules（会社の業務ルールの記録を置く口）

### 公開版の image
- 秘書が使う部品が image に入っておらず build が落ちていたのを直しました。image に入れる plugin が読むファイルを全部写しているかを試験で確かめます。

| plugin | 前の版 | この版 |
| --- | --- | --- |
| board | 0.1.0 | 0.2.0 |
| mobile | 0.8.0 | 0.18.1 |
| notify | 0.4.0 | 0.4.1 |
| question-intake | （新規） | 0.1.0 |
| rules | （新規） | 0.1.0 |
| secretary | 0.1.0 | 0.2.6 |
