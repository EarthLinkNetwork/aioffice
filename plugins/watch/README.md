# 期限・送信の証拠・外部での完了を確認する

Paperclip に追加して使う任意の plugin です。標準イメージには自動で入りません。公開リポジトリのルートで `npm ci`、`node plugins/build.mjs watch` を実行し、`plugins/watch` をローカルの plugin として登録してください。会社ごとに設定した処理だけが動きます。ホストで動かす worker は同時に 1 つにしてください。

## 会社の設定

以下は架空の設定例です。実際の会社の ID をキーにします。Paperclip のその会社の秘密への参照を使います。API はその会社を操作できる必要があります。秘密の値は設定に書きません。

```json
{
  "ownerUserIds": ["owner-id"],
  "companies": {
    "example-company": {
      "owner": "管理者",
      "ownerUserId": "owner-id",
      "apiUrl": "https://office.example.test/api",
      "apiSecretRef": {"type":"secret_ref","secretId":"example-ref"},
      "secretaryIds": ["secretary-id"],
      "mode": "preview",
      "jobs": ["deadline", "send-proof", "external-done"],
      "since": "2026-12-01T00:00:00+09:00",
      "routine": {"depth": 3, "intakeTitles": ["受信箱の整理"], "externalLabel": "要対応"}
    }
  }
}
```

- 本体の入口に認証の proxy がある時は、apiHeaders に header の名前と秘密への参照を書きます（例: `{"X-Entry-Token":{"type":"secret_ref","secretId":"entry-ref"}}`）。外の窓口へは送りません。本体は plugin から 127.0.0.1 や私的な IP への通信を断るので、apiUrl は外から届く https の URL にします。
- `preview` は読み取りのみです。持ち主の tick の応答に集計と理由を出します。既存の定期処理と照合し、既存側を停止してから `active` にしてください。実行を止めるにはその処理を jobs から外します。
- `deadline` は 15 分ごとに期限を読み、担当の再起動、優先度の変更、確認と修正の依頼、操作が必要な人への質問、回答の反映を行います。[担当の手順](instructions.md) と [受付の手順](support.md) を確認してください。画面の URL は uiBase で指定できます。
- `send-proof` は 15 分ごとに since 以降の完了を確認します。証拠がない場合は一度だけ担当へ戻し、再発は状態の rows に残します。
- `external-done` は 30 分ごとに回答待ち、重複した承認、外部の完了を照合します。取り下げ時は実行中の担当を避け、必要な間だけ担当を停止して戻します。GitHub は githubUrl と githubSecretRef を指定し、資格の本人が持ち主の場合だけ githubOwner に owner と同じ表示名を入れます。問い合わせは deskUrl と deskSecretRef、窓口の担当名は supportName です。外部は GET のみです。recheckSlack を true にすると、担当に返事の再確認を依頼します。担当の起動には利用枠を使います。
- 時刻と日替わりは日本時間です。間隔と上限の既定値は [defaults.mjs](src/defaults.mjs) と参照先にあります。設定の limits と会社内の limits は処理名をキーにした表です。例えば `{"external-done":{"wake":2,"wakeDay":6}}` で絞ります。共有枠は全社で一つです。
- 各社の状態は `watch:<処理名>` に保存します。state は再開用の記録、heartbeat は実行結果、log は期限の修正記録、closed は事後報告用です。既存の見張りから切り替える時は、下の「記録の引き渡し」で移します。設定や権限を実環境で検証する前に旧処理を廃止しないでください。

## 起動のしくみ

本体の scheduler を有効にします。各 job は会社情報を読めないので実行予定時刻だけを記録します。起動係の環境で AIOFFICE_WATCH=1 を指定するか、持ち主として会社ごとに POST /api/plugins/aioffice.watch/api/tick?companyId=対象ID を 5 分ごとに呼びます。持ち主の ID はその会社の設定に登録します。導入後、ジョブが実行されたことと tick の結果の両方を確認してください。初回の予定時刻が記録されるまでは動きません。1 時間以上遅れた時、レビューや開いた判断の全件を確認できない時は該当処理を止めます。判断一覧が offset に対応していない本体では、終わった判断は新しい 100 件で進み、開いた判断が 100 件に達すると止まります。担当の復旧は判断一覧の取得より先に行います。比較時の詳細は会社内だけで扱ってください。

`active` で最後まで進んだ回に一部の失敗や片付かない課題があると、その回の応答を 1 度だけ 502 にし、ログの `Watch job failed` に `watch needs attention: 理由` を残します。やり直すのは次の予定の回です。一覧を読めないなどで途中で止まった回は、次の呼び出しでやり直します。

担当への文の「持ち主がやること」は、設定の owner の名前に替えて書きます（owner が「管理者」なら「管理者がやること」）。担当の返事も同じ名前で読みます。

本体は口の応答を 30 秒で打ち切ります。長い回は 20 秒で 202（`running: true`）を返し、続きを最後まで動かします。もう一度呼ぶと同じ回を待ち、終わっていれば結果を返します。二重には動きません。別の仕組みも担当を起こしている時は、tick の本文に `{"woke":{"課題の ID":{"at":ミリ秒}}}` を渡すと、期限の見張りが直後に重ねて起こしません。

## 記録の引き渡し

- `GET /api/plugins/aioffice.watch/api/state?companyId=対象ID`: 動いている処理 active、処理ごとの記録 states、共有枠の当日消費 quota を返します。
- `POST` 同じ URL: `{"job":"external-done","snapshot":{"state":{}},"day":"2026-12-23","used":{"recheck":8}}` で記録を入れます。used は wake、recheck、maxReopenPerRun です。共有枠は全社で一つなので、どの会社にも同じ数を渡します（大きい方が残ります）。記録がもうある時は `replace: true` が要ります。
- どちらも持ち主だけが呼べます。回が動いている間と、その処理が active の会社への書き込みは 409 で断ります。前の見張りを止め、記録を入れ、active にする順にしてください。戻す時は jobs から外し、記録を読み出してから前の見張りを動かします。
