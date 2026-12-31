# 範囲: 公開プロダクト（aioffice）の Node 版を 26.15.1 にそろえる

user の決定（2026-12-30）「長期サポートが 26 前提であれば、26 に全部上げて再テストして揃えるべき」に沿い、
この repo の Node 版の指定を **26.15.1** にそろえる。見本は local-commander#5058・promptflow#4180・kale#373。

## 保証すること
- Node 版を指定する全箇所（CI の `setup-node`・Docker の base image）を 26.15.1 にそろえた。
- Docker の base image は Debian 12（bookworm）を名指しで維持し、digest で固定する（Debian 13/trixie へ流れない）。
- 既存の試験（型・unit・build）を Node 26.15.1 で通す。試験は消さず・飛ばさない。

## 変えた場所の一覧

| ファイル | 変更 |
|---|---|
| `.github/workflows/container.yml:34` | e2e の `setup-node` の `node-version: 24` → `26.15.1`（32 行目のコメントも 26.15.1 に更新） |
| `.github/workflows/package.yml:27` | unit の `setup-node` の `node-version: 24` → `26.15.1` |
| `.github/workflows/release.yml:95` | smoke の `setup-node` の `node-version: 24` → `26.15.1` |
| `.github/workflows/embed-bench.yml:31` | bench の `setup-node` の `node-version: 24` → `26.15.1` |
| `packages/aioffice/Dockerfile:5` | `ARG NODE_IMAGE=node:24-bookworm@sha256:9d2667…` → `node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be`（Debian 12 を名指しで維持・multi-arch index の digest で固定・amd64 と arm64 を含むことを確認） |
| `test/e2e/ci-isolated.sh:56,66` | container e2e ハーネスの隔離 sandbox の image `node:24-trixie` → `node:26.15.1-trixie`（self-hosted runner 経路でのみ使う使い捨ての sandbox。製品の土台ではないので trixie のまま。製品 image の土台は bookworm を維持） |
| `docs/library-mcp.md:26` | 起動の案内「Node.js 24 で…実行する」→「Node.js 26 で…実行する」 |

## 据え置いた場所とその理由
- **AWS Lambda の runtime 指定（`nodejs24.x` など）**: この repo に存在しない（調べた所: 全 `*.yml`・`*.json`・Dockerfile・docs を `nodejs[0-9]` で grep し 0 件）。据え置く対象なし。
- **Amplify SSR の実行時版（`nodejs24.x`）**: この repo に存在しない（aioffice は自分の PC で動く Docker 配布のプロダクトで、Amplify Hosting の SSR は使わない）。据え置く対象なし。
- **`engines.node` フィールド**: 全 `package.json`（ルート + 各 plugin + packages）に存在しない。25 未満などの上限も無いため、直す対象も新設する対象も無い（指定の無い repo は変えない方針に従い、engines は新設しない）。
- **直接依存の `@types/node`**: どの `package.json` にも直接依存として無い。lockfile 上は推移依存として既に 26.6.6 に解決済み（`packages/aioffice/runtime/package-lock.json`・`apps/mobile/package-lock.json`）。直す対象なし。
- **`.nvmrc` / `.node-version`**: この repo に存在しない。対象なし。
- **corepack / yarn / pnpm**: Docker でも CI でも使っていない（`corepack enable` 等は 0 件）。Node 25+ の corepack 非同梱対応は不要。
- **tsconfig（`apps/mobile/tsconfig.json`）**: `expo/tsconfig.base` を継承し、Node 版依存の target/lib 指定を自前では持たない。変更不要。
- **`docs/review/2026-11-15-fresh-install/README.md` の `node:24-bookworm` 記述**: 当時の実測の記録（過去形の作業ログ）であり、その時点で何をしたかの事実。履歴を書き換えないため据え置く。
- **`test/e2e/stubs/claude-quota-cli:17` の「node 24 の getBuiltinModule」コメント**: `getBuiltinModule` が使える事実を述べた注記で、Node 26 でも使える。版の指定ではないため据え置く。

## 前提
- 作業機・この job の実行環境は Node 26.15.1（`node --version` = v26.15.1 で実測）。
- aioffice は Docker 配布の公開プロダクトで、AWS Lambda・Amplify SSR を使わない。

## 受け入れる限界
- container の e2e（Paperclip/Codex を動かす英日 wizard・amd64/arm64）は Docker が要るため、この job の環境（Docker 無し）では実行できず、CI の `package` → `container` workflow で検証する。ローカルでは root の unit（2559 pass / 0 fail / 2 skipped）・library-mcp（9 pass / 0 fail）・office plugin の esbuild build を Node 26.15.1 で確認した。
- `release` / `embed-bench` の workflow は tag push / label 時のみ走り、この PR では走らない。Node 版の変更は `setup-node` の値のみで、他 3 workflow と同一のため CI での実行は不要。

## 試験の実測（Node 26.15.1・ローカル）
- `npm test`（ルート・`node --test test/*.test.mjs`）: tests 2561 / pass 2559 / fail 0 / skipped 2
- `packages/library-mcp` の `npm ci --ignore-scripts && npm test`: tests 9 / pass 9 / fail 0
- `node plugins/build.mjs office`（esbuild 0.25.10）: `built office/dist`（exit 0。成果物は dist/ で gitignore のため commit しない）

標準: ci-not-product-runtime（serving.amplify-managed）— Amplify SSR の実行時版は対象外のため変更しない（上記「据え置いた場所」）。
