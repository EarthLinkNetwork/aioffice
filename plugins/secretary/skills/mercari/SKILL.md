---
name: mercari
description: 本人の接続でメルカリの出品取引の状態だけを読み、販売の共通手順に渡す。
---

# メルカリの出品取引

- 毎回、同じ会社・本人の接続で `get_profile` と `list_my_transactions` の両方が使える場合だけ実行する。使えない場合、本人の登録済みアカウントIDがない場合は「要設定」。他の連携で代用しない。認証情報は読み出さない。
- `scope.service` は mercari、`role` は seller。元の取引の `listing_id` を `transactionId` とする。プロフィールの id は登録済みの `accountId` と照合し、一致しなければ止める。登録の代わりに今回のプロフィールの id を採用しない。
- 同じ接続で `get_profile({})`、`list_my_transactions({})` を呼ぶ。`next_cursor` があればそのまま `cursor` に指定して続ける。最後に `get_profile({})` を再読する。他の道具を操作しない。アプリのリンクを開かない。
- このディレクトリから `node ../../src/mercari.mjs` に JSON を標準入力で渡す。共通手順の `scope, question, history` と、今回の予約・本人申告の配列 `events`、前後のプロフィール `before, after`（id のみ）、順に取得した応答の配列 `pages`。ページには `as_of, next_cursor, transactions`、各取引には `listing_id, transaction_status, transaction_url` だけを使う。標準出力の判定を共通手順に返す。非ゼロ終了は未確認。入力をコマンド引数・ログに残さない。直接連携できる場合は同モジュールの `readMercari({scope,getProfile,listMyTransactions})` に同じ接続の読み取り関数（構造化された応答を返す）を渡す。
- wait_payment は支払い待ち、wait_shipping は発送待ち、wait_review は発送済み・購入者の評価待ち、wait_done は購入者評価済み・出品者の評価待ち。取引一覧から消えたことは完了の証拠にならない。確認日時はサーバーの `as_of`。発送した日時や集荷の日時ではない。
