# Changelog

## 0.4.2（2026-12-24）

初回起動の Docker コマンドとオフィスの画面を README に追加しました。モバイルアプリ 1.1.9 では秘書の返信を資料として開き、明示された作業の進み具合や親子タスクの担当を確認できます。デモはサインインせずに試せます。アプリの配布状況は各ストアでご確認ください。

The README now includes a Docker quick start and an office preview. Mobile 1.1.9 adds report previews, checklists, task ownership and a demo that works without signing in. Mobile availability depends on each store.

## 次の版（未公開・出す時に版の節へ移す）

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
