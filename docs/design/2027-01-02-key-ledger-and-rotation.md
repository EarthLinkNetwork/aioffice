# 鍵の台帳と取り替えの設計（ドラフト・2027-01-02）

読み手: この repo の開発者と、開発元の鍵更新の取りまとめ担当。
目的: この repo（公開・Apache-2.0）にある全部の鍵を値なしで台帳化し、取り替え（新旧併用 → 切替 → 旧鍵失効）と「クライアントにサービス秘密を持たせない」構成を、開発元の鍵の標準（規則 secret.rotate / secret.verifier-set / secret.per-holder / secret.residual・各版 1）に照らして設計する。

状態: **ドラフト（差分更新可能な構造）**。上流の設計（開発元の秘密管理サービスの ADR-0044・ADR-0055・SDD-0009。SDD-0009 は設計中）が動いたら、節ごとに差し替える。
実装の着手は、認証・権限の変更として**人間の承認の後**（この文書の承認が先）。

---

## 1. 範囲と前提

- この repo は他社にも配る汎用の部分だけを置く公開 repo。特定の会社の運用の語は入れない（`test/company-words.mjs`・`test/no-company-words.test.mjs` が commit の文まで強制）。そのため上流の製品名はこの文書に書かず、「秘密管理サービス」「開発の取りまとめの仕組み」のような一般語で書く。
- 鍵の**値・ハッシュ・接続情報はこの文書にも台帳にも書かない**（分類と置き場所・権限・残存時間だけ）。
- 対象 = この repo のコードが発行する・保持する・参照する全部の鍵。検索範囲: `plugins/`・`packages/`・`apps/`・`.github/` の全ファイルに対する secret_ref / Bearer / Authorization / keyId / token の横断検索と、全 plugin の manifest の capabilities（`secrets.read-ref`・`http.outbound`）の確認、起動係（`packages/aioffice/launcher/`）と図書室 MCP（`packages/library-mcp/`）の資格情報の確認（2027-01-02・main a787aca + 独立レビューの指摘の反映）。

## 2. 鍵の台帳（値なし）

| # | 鍵 | 発行元 | 利用側（保持場所） | 環境 | 権限 | 残存時間・取り替え | 標準 v1 の対象か |
|---|---|---|---|---|---|---|---|
| 1 | 通知 API の project キー（`notifyKey` / `notifyKeysByCompany`） | 通知 API（アプリを出した会社が運用） | mobile plugin。本体の secret_ref 参照のみ（`secrets.read-ref`）。呼ぶたびに解決・5 分キャッシュ（`plugins/mobile/src/secret-cache.mjs`） | 各社の本体の設置ごと | 通知 API の `/api/v1/plugin/*` のみ | 期限の仕組みなし。値の差し替え＝取り替え。401 で cache を捨て、次の呼び出しで解き直す（`worker.mjs`。即時の再送・403 対応・回数の制限は現行に無い） | 対象外（設置ごとの tenant 鍵）。ただし §4 で keyId 化を設計 |
| 2 | 会社ごとの判断の key（board API key・利用者別） | 本体（cli-auth / board-api-keys） | mobile plugin の状態 `decisionKeys[userId]`（利用者別に分離） | 各社の本体の設置ごと | board（判断を読む・決める）。呼ぶ口は `KEY_PATHS` の 4 つに限定（試験で固定） | 30 日 TTL。期限 7 日前に自動入替（新 key を置いてから旧 key を失効列へ）。持ち主検証・失効列の再試行あり（`relay.mjs`） | 対象外（利用者ごとの tenant 鍵）。per-holder の趣旨は既に満たす |
| 3 | `hostHeaders`（アクセス中継などのサービストークン） | 外部（設置者の環境に依存） | mobile plugin。secret_ref 参照のみ | 設置ごと | `hostUrl` への HTTP ヘッダ付与のみ（authorization / cookie は不可） | 期限管理なし。60 秒間隔で解き直し可 | 対象外（外部発行） |
| 4 | Slack webhook（notify plugin） | Slack（外部） | notify plugin。secret_ref 参照のみ | 設置ごと | 送信のみ | 期限管理なし（外部で再発行） | 対象外（外部発行）。§6 の再発行記録の対象 |
| 5 | 図書室 MCP の OAuth トークン（独自発行） | `packages/library-mcp` 自身 | 外部の MCP クライアント | 設置ごと | `library.read` / `library.write` | access 1 時間・refresh 30 日・code 90 秒。保存は AES-256-GCM + 0700/0600 の権限検査（`grant-store.mjs`） | 対象外（利用者ごとの tenant 鍵）。§5 の独自発行 API の対象 |
| 5b | 図書室 MCP の静的クライアント資格（設定の `hash` で照合する長命の Bearer） | 設置者（値を自分で作り hash を設定に書く） | 外部のクライアント。repo 側は sha256 の hash だけを持つ（`oauth.mjs` の `identify`） | 設置ごと | OAuth と同じ scopes | 期限なし。取り替え＝設定の hash の差し替え | 対象外（設置者発行）。§5 の写像と §6 の対象 |
| 6 | CI のトークン | GitHub（run ごとに自動発行の `GITHUB_TOKEN` のみ） | `.github/workflows/` | CI | repo 範囲 | run ごとに失効。長命の鍵は置かない | 対象外（外部発行） |
| 7 | watch plugin の見回り先の鍵（`apiSecretRef`・`apiHeaders`・`githubSecretRef`・`deskSecretRef`） | 見回り先の各サービス（別の本体の設置・GitHub・外部のボード） | watch plugin。secret_ref 参照のみ（`secrets.read-ref` + `http.outbound`・`plugins/watch/src/manifest.mjs`） | 設置ごと | 見回り先の読み取り（期限・完了の証拠・外部の返事の確認） | 期限管理なし（発行元で再発行） | 対象外（設置者が設定・外部発行）。§6 の対象 |
| 8 | 起動係の board key（持ち主の名義） | 本体（board-api-keys） | 起動係。`/data/aioffice/board-key.json`（0600・ファイル）。図書室 MCP も同じファイルを読む（`inside-office.mjs`） | 設置ごと | board（起動係から本体への全呼び出し） | **期限なしで作る（`server.mjs` の `expiresAt: null`）・自動の取り替えなし** → 未決 Q6 | 対象外（設置ごとの tenant 鍵）。ただし期限なしは標準の趣旨に反するため Q6 で扱う |
| 9 | AI エンジンの資格情報（Claude の token・API の鍵を `keyEnv` に注入） | AI の提供元（外部） | 本体の secrets に secret_ref。起動係が担当の env に付け替える（`ai-catalog.mjs`・`server.mjs` の relink） | 設置ごと | AI の呼び出し | 期限は提供元に依存。取り替え＝secrets の値の差し替え + 付け替え | 対象外（外部発行）。§6 の対象 |
| 10 | メール送信のアプリ パスワード（持ち主のメールの提供元） | メールの提供元（外部） | 起動係。AUTH の 1 行にだけ載せ、error・戻り値・ログに入れない（`smtp.mjs`） | 設置ごと | 持ち主から持ち主への 1 通の送信のみ | 期限管理なし（提供元で再発行） | 対象外（外部発行）。§6 の対象 |
| 11 | リリースの資格情報（ストア搬入のサービスアカウント・Android の upload 署名鍵） | ストア / 署名鍵は配布者が発行 | `apps/mobile/scripts/play-upload.mjs`（環境変数で受ける）・署名の設定（`with-android-release-signing.js`）。repo には置かない | リリース作業 | ストアへの搬入・release の署名 | 期限はストアの規則に依存 | 対象外（外部発行）。§6 の対象 |

**標準 v1 の直接対象（開発元の製品どうしのサービス間の鍵）はこの repo に存在しない。** 根拠: 上表のとおり、全部が (a) 設置者・利用者ごとに発行される tenant 鍵、(b) 外部サービス発行、(c) CI の短命トークンのいずれかで、標準が対象外と明記する分類に入る。開発元が自社運用で使う通知 API の鍵の秘密管理サービスへの収容は、通知 API 側（別 repo）の作業。
初版のこの結論は #1〜#6 だけの表に基づいていたが、独立レビューの指摘（watch plugin・起動係・リリース資格の漏れ）を受けて #5b・#7〜#11 を足した後も、分類 (a)(b)(c) の判定は変わらない。

台帳の保守規則: 鍵を足す・消す変更は、同じ PR でこの表を更新する。secret_ref・`secrets.read-ref`・`http.outbound` を新たに使う plugin はこの表に行が要る。

## 3. クライアントにサービス秘密を持たせない構成（現状成立・保つ規則）

現状の根拠:

- スマホアプリ（クライアント）は本人名義の Bearer トークンだけを持ち、照合はサーバー側の部品が行う（`apps/mobile/src/notify/client.ts` に明記）。通知 API の project キーはアプリに入らない。
- AI カンパニーの画面（`plugins/ai-company`）は同一 origin + 開いている人の cookie で本体の口を呼び、capabilities に `secrets.read-ref` も `http.outbound` も無い（`manifest.mjs`）。サービス秘密を一切持たない。
- 図書室 plugin（`plugins/library`）は外へ送る宣言と `secrets.read-ref` を持たない（`manifest.mjs` の保証 2・6）。

保つ規則（設計として固定する）:

1. 画面（ui entrypoint）と共有アプリには secret_ref・サービス秘密を渡す口を作らない。秘密を解決できるのは worker だけ。
2. 新しい plugin が `secrets.read-ref` か `http.outbound` を足す時は、§2 の台帳に行を足し、鍵の発行元・権限・残存時間を書く。
3. 秘密はログ・例外の文言・戻り値・card・通知の本文に出さない（既存の `host-auth-client.mjs`・`notify-client.mjs` の規約を全 plugin に広げる）。

## 4. 内部鍵の利用者別分離と staged / current / retiring の取得フロー（設計）

標準の趣旨（照合する側は有効な鍵の**集合**を読み keyId で照合・利用側は current と keyId を読み、拒まれたら 1 回読み直す）を、この repo の 2 つの経路に写す。

### 4.1 判断の key（済みの部分と残り）

- 利用者別の分離: **済み**（`decisionKeys[userId]`・鍵は人ごと・共有しない）。
- 新旧併用: **済み**（入替は「新 key を状態に置いてから旧 key を失効列へ」。切替中も旧 key は本体側で有効なまま、失効列の処理で失効する）。
- 残存時間の上限: 失効列に入った鍵が通り続ける時間は、失効の再試行の周期（会社ごとの定期の `what=sync`＝**毎分**・`plugins/mobile/src/worker.mjs` の tick の注記）と本体の失効反映に依存する。**宣言値（案・未決 Q1): 失効操作の成功から 0 秒（本体が即時失効）・失効操作が失敗し続ける場合の上限は key の期限（30 日）**。この宣言を README か本文書に固定する。

### 4.2 通知 API の project キー（新設計・通知 API 側との契約）

現状は 1 つの値だけで、取り替え＝値の差し替え。401 を受けたら cache を捨て、次の呼び出しが解き直す（即時の再送・403 対応・回数の制限は無い）。これを keyId 付きの段階取り替えにする。

- 通知 API（照合する側）: project ごとに `staged`・`current`・`retiring` の `{keyId, value}` 集合を持ち、受けた要求の keyId ヘッダで直接引く。keyId が無い要求は移行中だけ集合の全部と定数時間で比べる。知らない keyId は集合を 1 回取り直してから判定（取り直しは間引く）。
- mobile plugin（利用側）: secret_ref の解決結果を `{keyId, value}` の形に拡張し（未決 Q2: 本体の secrets の値の形）、送信時に `x-notify-key-id: <keyId>` を付ける。**401 の時だけ** 1 回解き直して再送する（**実装済み** 2027-01-02: `plugins/mobile/src/notify-client.mjs` の `call`・`onAuthReject` に `secretCache.forget` を配線＝`plugins/mobile/src/worker.mjs`。確定修正3/T3c: **403 は権限で鍵の差し替えでは直らないため解き直さず・再送しない**。401 が連続しても解き直しは 1 回だけで無限再取得しない＝T3b）。
- 残存時間の上限（案・未決 Q1）: 利用側のキャッシュ TTL 5 分 + 通知 API 側の照合キャッシュ ≤ 5 分 ⇒ **retiring を落としてから最大 10 分**で旧鍵は通らなくなる。これを契約に数値で書く。
- この契約の正本は通知 API 側（別 repo）。この repo 側の変更は `notify-client.mjs`（ヘッダ付与）と secret 解決の形だけ。

## 5. 独自発行 API のインターフェース（設計・図書室 MCP と今後の発行体の共通契約）

この repo 内の独自発行体（現状は図書室 MCP の OAuth。今後増える発行体も同じ契約に合わせる）に、次の 7 つの口を**冪等・同権限・認可限定**で備える。

| 口 | 形（案） | 意味 | 冪等性 |
|---|---|---|---|
| capabilities | `GET /keys/capabilities` → `{ kinds: [{kind, ops, ttl, scopes}] }` | 発行できる鍵の種類と上限 | 読むだけ |
| describe | `GET /keys/{keyId}` → `{ keyId, kind, scopes, state, expiresAt, holder }` | 1 つの鍵の状態（値は返さない） | 読むだけ |
| prepare | `POST /keys/prepare` 本文 `{ requestId, kind, scopes, holder, rotates? }` → `{ prepareId, secret, expiresAt }` | 発行の下準備（staged）。`rotates` に取り替える keyId を渡すと (a) 新しい鍵の scopes が取り替え対象と**一致**すること（同権限・権限の釣り上げを拒否）、(b) 呼び出し元が取り替え対象の **holder 本人**（または admin）であることを検査する。`secret` は発行を頼んだ holder に**ちょうど 1 回**だけ返す。値はまだ有効にしない | 同じ `requestId` は同じ `prepareId` を返す。**再送では `secret` を返さない**（取りこぼしたら当該 prepare の expire（`prepareTtlMs` 既定 5 分）を待って新しい `requestId` で prepare し直す＝再取得の口も未 commit prepare の取消口も無い。staged secret は commit 前で `authenticate` を通らないため失効操作は不要） |
| verify | `POST /keys/{prepareId}/verify` 本文 `{ secret }` → `{ ok, reason? }` | 新しい鍵が届いて使えることの確認（疎通・commit の前に必須） | 何度呼んでも状態を変えない |
| commit | `POST /keys/{prepareId}/commit` 本文 `{ requestId }` → `{ keyId, expiresAt }` | 新しい鍵を current にし、古い鍵を retiring にする | 同じ `requestId` の再送は同じ結果を返し、二重に切り替えない |
| revoke | `POST /keys/{keyId}/revoke` 本文 `{ requestId, reason }` → `{ ok }` | 失効。失効済みへの再送も `{ ok }`（エラーにしない） | 再送で副作用なし |
| status | `GET /keys/status` → `{ keys: [{keyId, state, expiresAt}] }` | 発行体の全鍵の段階（値なし） | 読むだけ |

横断の規則:

- **同権限**: commit で出る新しい鍵の scopes は prepare の指定のまま・古い鍵と同じ権限で通る。権限は値でなく鍵の名前（住所）に結びつけ、値のハッシュを権限の key にしない。
- **認可限定**: これらの口を呼べるのは、その鍵の holder 本人（自分の鍵のみ）と、設置の管理者（owner-gate）だけ。クライアント（アプリ・画面）には出さない。
- **秘密の扱い**: 値（`secret`）を返すのは prepare の応答 1 回だけ（それも発行を頼んだ holder にだけ）。describe / status / commit は値もハッシュも返さない。**再取得契約**: 取りこぼした値は再取得できない。holder は当該 prepare の expire（`prepareTtlMs` 既定 5 分）を待ち、新しい `requestId` で prepare し直す（再 fetch の口も未 commit prepare の取消口も設けない。未 commit の staged secret は `authenticate` を通らないため失効は不要。`revoke` は commit 済みの keyId のみを対象とする）。
- 図書室 MCP への写像（差分実装の見取り）: 既存の OAuth の code / access / refresh の発行が prepare + commit に、token revocation が revoke に相当する。capabilities / describe / status と `requestId` の冪等化が不足分。静的クライアント資格（§2 #5b・設定の hash 照合）はこの口の外にあり、取り替えは設定の差し替えのまま（§6 で記録）。将来この口に寄せるかは Q5 と一緒に決める。

## 6. 外部鍵の再発行の記録テンプレート

外部発行・設置者発行の鍵（§2 の #1 通知 API キーの設置者側・#3 hostHeaders・#4 Slack webhook・#5b 静的クライアント資格・#7 watch の見回り先の鍵・#9 AI エンジンの資格情報・#10 メールのアプリ パスワード・#11 リリースの資格情報）は自動で取り替えられないため、設置ごとに次を記録する（値は書かない）。

```
鍵: <台帳の行番号と名前>
再発行の可否: 可 / 不可（理由）
手順: <発行元の画面・操作。URL は発行元の正本へのリンクのみ>
担当: <役割で書く（例: 設置の管理者）。個人名は書かない>
期限: <いつまでに取り替えるか・定期なら周期>
疎通の確認: <新しい鍵で 1 回呼んで確かめる操作>
旧鍵の失効: <疎通の確認の後に行う操作。発行元に失効が無い場合はその旨>
記録日: <YYYY-MM-DD>
```

運用規則: 疎通の確認が済むまで旧鍵を失効させない。失効が済んだら台帳の行の「残存時間・取り替え」に記録日を足す。

## 7. 試験の設計（ドラフト・実装は人間の承認後）

隔離した試験鍵 = この repo の試験の中だけで発行し、外のサービスに登録しない鍵。実運用・顧客の鍵は使わない。

| # | 試験 | 経路 | 実測 / 模擬 |
|---|---|---|---|
| T1 | 新旧併用中の認証失敗 0 件 | 独自発行 API: prepare→verify→commit で新鍵を current に・rotates 対象を retiring に → 新 secret も旧 secret も `authenticate` が両方通す | **実測 済み**（`test/library-keys.test.mjs` の T1・プロセス内の実 crypto 照合） |
| T2 | 切替後の旧鍵拒否 | 独自発行 API: revoke の後に旧 secret で `authenticate` → null（拒否）。`describe` が `revoked` | **実測 済み**（`test/library-keys.test.mjs` の T2） |
| T3a | 再試行で回復 | mobile plugin: 通知 API 偽物が 401 を 1 回返す → `onAuthReject`（`secretCache.forget`）→ 新 keyId で再送して成功 | **模擬 済み**（`test/mobile-notify-retry.test.mjs` T3a。通知 API は別 repo・偽物 fetch） |
| T3b | 無限再取得しない | 通知 API 偽物が 401 を返し続ける → 解き直し・再送は 1 回だけ（2 呼び出しで止まる）・401 を返す | **模擬 済み**（同 T3b） |
| T3c | 403 は鍵の差し替えでは直らない | 通知 API 偽物が 403 → 解き直さず・再送せず 403 を返す（401 と区別） | **模擬 済み**（同 T3c） |
| T4 | 判断の key の入替（新旧併用・旧鍵失効・失効列の再試行） | 発行体: staged は照合で通らない → commit で current → rotation で旧鍵が retiring（新旧併用）→ revoke で失効列に入り旧鍵は通らず新鍵だけ通る | **実測 済み**（発行体の状態機械は `test/library-keys.test.mjs` の T4）。plugin 側（本体の口の偽物で 7 日前入替）の実物突合は**模擬/未実測**（本体は上流製品・通知 API 側 staging 待ち） |
| T5 | 独自発行 API の冪等性 | 同じ `requestId` で prepare / commit / revoke を 2 回ずつ → 2 回目が同じ結果・副作用なし（鍵は 1 本だけ） | **実測 済み**（`test/library-keys.test.mjs` の T5） |
| T6 | 認可境界 | holder でない caller の describe / revoke → 一貫した `unauthorized`（存在しない keyId も同じ応答＝存在を漏らさない。Q3 を「存在も権限も 1 つの拒否に畳む」で固定）・caller 無しは status も拒否・admin は全件 | **実測 済み**（`test/library-keys.test.mjs` の T6） |

模擬に留まる理由の記録: T3a/b/c・T4 の相手（通知 API・本体）は別の製品で、この repo の隔離環境に実物が無い。実物との突合は通知 API 側の staging で別途実測する（製品別の待ちとして報告する）。T1・T2・T5・T6 はこの repo 内の独自発行体（`packages/library-mcp/keys.mjs`）に対する**プロセス内の実認証**で実測した（隔離試験鍵＝試験の中だけで発行し外に登録しない鍵）。

## 8. 疑問・契約未決・依存（境界の分離）

| ID | 未決 | 依存先 | この repo 側の扱い |
|---|---|---|---|
| Q1 | 残存時間の上限の宣言値（判断の key・通知 API キー） | 開発元の標準の契約（ADR-0044 C7 相当）と通知 API の照合キャッシュ | §4 の案の数値で進め、契約確定時に差し替え |
| Q2 | 本体の secrets が `{keyId, value}` の形を持てるか | 上流製品（本体）の secrets の口 | 持てない間は secret_ref の id に keyId を畳み込む案を保留 |
| Q3 | 認可境界で「存在を漏らさない」応答（404 か 403 か） | 開発元のセキュリティ標準 | T6 の期待値を未決のまま二重に書かない |
| Q4 | 開発元の自社運用の通知 API キーの秘密管理サービス収容 | 通知 API 側 repo | この repo の作業なし（台帳に注記のみ） |
| Q5 | 上流の設計（SDD-0009）確定による §5 の口の形の変更 | 開発元の設計 | ドラフトのまま。確定前に実装を merge しない |
| Q6 | 起動係の board key が期限なしで作られ、自動の取り替えが無い（§2 #8） | 本体の board key の期限の口と起動係の実装 | 期限つきで作り 7 日前に入れ替える案（mobile plugin の §4.1 と同型）を人間承認の対象に含める |

## 9. 受け入れ条件（実装段階の Done）

1. §2 の台帳が repo の実態と一致（新しい secret_ref の台帳同期ガード）。→ **達成**（`test/key-ledger-guard.test.mjs`: 全 plugin manifest の `capabilities` 配列を parse し、`secrets.read-ref`/`http.outbound` を宣言する集合が台帳 §2 の {mobile #1/#3, notify #4, watch #7} と一致することを機械強制。新しい plugin がこれらを足して台帳に行が無いと落ちる。§3 で「持たない」とした ai-company・library が実際に持たないことも裏で固定）。worker/src に外へ送る口が無いことは既存 `test/plugin-library.test.mjs`・`test/mobile-worker.test.mjs` でも実測。
2. T1〜T6 が全部通り、T1・T2・T4（発行体の状態機械）・T5・T6 は実測、T3・T4（plugin 側）は模擬と明記した記録が残る。→ **達成**（`test/library-keys.test.mjs` に T4 追加。`node --test test/library-keys.test.mjs` = 16 件 pass / 0 fail。T3a/b/c は `test/mobile-notify-retry.test.mjs` に模擬で 5 件 pass）。
3. §3 の規則 1〜3 に反する口が無い（capabilities の静的検査）。→ **達成**（`test/library-keys.test.mjs` の「§3 規則1-3 の静的検査」= API 面に秘密の再取得口が無い・capabilities に値/ハッシュが無い・クライアント相当は status/describe 拒否）。
4. 未実測（通知 API との実物突合・staging・本番）を製品別に報告し、完了扱いにしない。→ §10 に製品別の待ちとして記録。

## 10. 実装の現況（2027-01-02・req-7ea26cd 改訂1＝実行 / 冒頭承認者の実装許可の範囲）

この回で実装し、プロセス内の隔離試験鍵で実測した分:

| 項目 | 変更保存場所 | 試験 | 状態 |
|---|---|---|---|
| 独自発行 API の 7 つの口（capabilities/describe/prepare/verify/commit/revoke/status）＋ `authenticate`（照合側）。冪等・同権限・認可限定・prepare の secret 単回＋再取得契約・rotates の holder 確認と同権限 | `packages/library-mcp/keys.mjs`（新規） | `test/library-keys.test.mjs`（T1/T2/T4/T5/T6 ＋ 確定修正1/2 ＋ レビュー指摘#2/#3/#rotates ＋ 認可の一貫性 ＋ §3 規則1-3 静的検査・16 件） | **実測 済み** |
| レビュー指摘#3 修正: **prepare の冪等短絡も返す前に必ず `gate`（認可）を通す**。不変条件「冪等短絡でも返す前・存在を漏らす前に認可」を revoke/commit（#2）と prepare に揃えた。非 holder/非 admin が他人の `requestId` を再送しても prepareId も存在も漏らさない。失効した prepare は `byPrepareReq` からも掃除し、認可前の gone オラクルも閉じる | `packages/library-mcp/keys.mjs`（prepare 冪等短絡・`expirePrepares`） | `test/library-keys.test.mjs`（「レビュー指摘#3修正」「認可の一貫性: verify/commit も…」の 2 件） | **実測 済み** |
| 通知 API 利用側の keyId ヘッダ（`x-notify-key-id`）と 401 の 1 回再試行（403 は非再試行・無限再取得しない） | `plugins/mobile/src/notify-client.mjs`・`plugins/mobile/src/worker.mjs`（変更） | `test/mobile-notify-retry.test.mjs`（T3a/b/c ＋ 後方互換・5 件） | **模擬 済み**（相手の通知 API は別 repo） |
| 確定修正 1/2/3 の設計への反映 | この文書 §4.2・§5・§7 | — | 反映済み |

再現手順: リポジトリ root で `npm install` の後 `node --test test/library-keys.test.mjs test/mobile-notify-retry.test.mjs`（または全量 `npm test`）。

**実装したが未配線・未実測（製品別の待ち）**:

- **通知 API（別 repo）**: §4.2 の照合側（project ごとの staged/current/retiring 集合・keyId ヘッダ引き）の正本。T3a/b/c の実物突合は通知 API 側 staging 待ち。この repo の変更は利用側のヘッダと再試行のみ。
- **図書室 MCP の HTTP への配線**: `keys.mjs` はモジュールとして実測済みだが、`packages/library-mcp/oauth.mjs` の既存 OAuth（grant-store 永続化・owner-gate 認可）への結線と HTTP エンドポイント化は本差分に含めない（次段）。T1/T2 は発行体モジュールに対する実測で、既存 OAuth HTTP 経路そのものの実測は別途。
- **Q6（起動係の board key が期限なし `expiresAt: null`・自動取り替えなし／§2 #8）**: 本体の board key の期限の口に依存。未着手。
- **staging・本番の製品間 E2E 実測**: 未実施。親票 cmydh8bzh001t1425dv51mopj は閉じない。
- **Q3（認可境界の存在非開示）**: `keys.mjs` 内では「存在も権限も 1 つの `unauthorized` に畳む」で固定・実測。HTTP 層の status（403/404）への写像は配線時に確定。
