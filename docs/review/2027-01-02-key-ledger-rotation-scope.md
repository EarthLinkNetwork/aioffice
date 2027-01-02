# レビュー範囲: 鍵の台帳・取り替え・独自発行 API（2027-01-02）

対象 branch: `job/local-job-51de6173-d34f-43f7-9526-48c57bbfd186`
対象 diff: `git diff main...HEAD`（設計書・独自発行 API `keys.mjs`・通知 API 利用側の keyId/再試行・試験）
親票: cmydh8bzh001t1425dv51mopj（実装〜staging 試験までの追加承認あり）

## 保証すること

1. 独自発行 API（`packages/library-mcp/keys.mjs`）の 7 つの口（capabilities / describe / prepare / verify / commit / revoke / status）＋照合側 `authenticate` が、**冪等・同権限・認可限定**を満たす。
   - 冪等: prepare / commit / revoke は `requestId` で冪等。同一 `requestId` の正規再送は同じ結果・二重副作用なし。`requestId` を**別の keyId / 別の prepare に使い回す**と偽成功を返さず `bad_request` で拒否する（f332a52・レビュー指摘#2）。
   - 同権限: commit で current になる鍵の scopes は prepare 指定のまま。rotation は取り替え対象の鍵と同じ scopes でしか prepare できない（権限の釣り上げを拒否）。
   - 認可限定: 口を呼べるのは鍵の holder 本人（自分の鍵のみ）と設置の管理者（admin）だけ。未認可の呼び出しは、存在の有無も含めて 1 つの `unauthorized` に畳む（存在非開示）。revoke は冪等短絡より**前**に必ず認可する（f332a52）。
2. **クライアントにサービス秘密を持たせない**: 鍵の値は issuer の中だけに持ち、prepare の応答で holder に **1 回だけ**返す。describe / status / commit / capabilities は値もハッシュも返さない。再取得の口（getSecret / reveal / export 等）を API 面に置かない（`test/library-keys.test.mjs` の §3 静的検査で固定）。取りこぼした staged secret は再取得できず、当該 prepare の expire（`prepareTtlMs` 既定 5 分）を待って新しい `requestId` で prepare し直す契約（未 commit の prepare に取消口は設けない。staged secret は commit 前で `authenticate` を通らないため失効操作は不要）。
3. **取り替え（新旧併用 → 切替 → 旧鍵失効）**: commit で新鍵を current・rotates 対象を retiring にし、`authenticate` は current と retiring の両方を通す（併用中の認証失敗 0 件）。revoke 後は `authenticate` が null（旧鍵拒否）。判断 key の状態機械は staged（未 commit は通らない）→ current → retiring → revoked。
4. 通知 API 利用側（`plugins/mobile/src/notify-client.mjs` / `worker.mjs`）は `x-notify-key-id` ヘッダを付け、401 で 1 回だけ解き直して再送、403（権限）は解き直さず・再送しない、連続 401 でも再取得は 1 回だけ（無限再取得しない）。`onAuthReject` 未指定なら後方互換で再送しない。
5. 台帳 §2 が repo の実態と一致し、`secrets.read-ref` / `http.outbound` を新たに宣言する plugin は台帳に行が要る（`test/key-ledger-guard.test.mjs` で機械強制）。

## 保証しないこと

- 通知 API（別 repo）側の照合実装（project ごとの staged/current/retiring 集合・keyId ヘッダ引き）の正本。この repo の変更は**利用側のヘッダ付与と再試行のみ**で、T3a/b/c は模擬。実物突合は通知 API 側 staging 待ち。
- 図書室 MCP の既存 OAuth（`oauth.mjs` / `grant-store.mjs`）への HTTP 結線とエンドポイント化。`keys.mjs` は発行体モジュールとして実測済みだが、既存 OAuth HTTP 経路への配線は本差分に含めない（次段）。
- staging・本番の製品間 E2E 実測（未実施。親票は閉じない）。
- 実運用鍵・顧客鍵の操作・失効・秘密の記録・インフラ apply・課金・公開操作（タスク制約で禁止）。

## 前提

- この repo は公開・Apache-2.0。会社固有の運用語を入れない（`test/no-company-words.test.mjs` が commit の文まで強制）。上流の製品名は一般語で書く。
- 鍵の値・ハッシュ・接続情報は設計書にも台帳にも書かない（分類・置き場所・権限・残存時間だけ）。
- `keys.mjs` はプロセス内のインメモリ発行体で、隔離試験鍵によるプロセス内実認証で実測する（永続化・HTTP 層は別段）。
- base は手元 ref `main`（`origin/main` は無い・この回の起動前に自動で更新済み）。

## 受け入れる限界

- `authenticate` は鍵数に対する線形走査（インメモリ試験用発行体のため。HTTP/永続化の配線時に索引化を検討）。
- HTTP 層の status（403/404）への写像・認可境界の存在非開示の HTTP 表現は配線時に確定（`keys.mjs` 内は `unauthorized` 1 つに畳んで固定・実測済み）。
- Q6（起動係の board key が `expiresAt: null`・自動取り替えなし／台帳 §2 #8）は本体の board key の期限の口に依存し未着手。設計書に未決として記録。

## user の裁定

- 冒頭承認者の指示: 親票 cmydh8bzh001t1425dv51mopj の追加承認。実装・隔離試験・push と PR 作成、レビューと検証合格後の merge と staging 試験まで進める。実運用鍵・顧客鍵の変更や失効・秘密の記録・インフラ apply・課金変更・公開操作は禁止。実測根拠と未完を必ず記録する。
- 過去の調査限定（改訂1）のブロックは、この追加承認で実装段階へ引き継がれた（ガードの迂回はしない・正規の編集権限で実装）。

## 既定の設定での効き目

- この差分は新しい既定値や feature flag を導入しない。`keys.mjs` は新規モジュール（発行 API）で既存の経路からはまだ呼ばれない（HTTP 未配線）ため、発行 API の部分は本番の認証経路に変化を与えない。
- ただし通知 API 利用側は**後方互換ではない**。mobile の通知 worker（`plugins/mobile/src/worker.mjs:45-46`）は `onAuthReject: () => secrets().forget(ref, companyId)` を**実際に渡している**。よってこの差分が merge・配備されれば、mobile の通知経路では 401 応答で鍵を捨てて 1 回だけ解き直して再送する挙動が本番で即有効になる（設計 §4.2 T3a/b/c の意図どおりの変更）。403 は解き直さず、連続 401 でも再取得は 1 回だけ。
- keyId ヘッダ（`x-notify-key-id`）は getKey が `{ keyId, value }` 形を返す時だけ付く（`notify-client.mjs:64` の `asKey` は `k.value` を Bearer に載せる。`key` ではない）。現行の worker は文字列 getKey（`() => secrets().get(...)`）なので keyId ヘッダは付かないが、401 再送そのものは上記のとおり本番で有効になる。
- `createNotifyClient` を自作の設定（`onAuthReject` 未指定）で呼ぶ他の利用側があれば、そちらは従来どおり 401 再送しない（`onAuthReject` 未指定は後方互換）。本差分で配線されるのは上記 mobile worker の 1 経路。
