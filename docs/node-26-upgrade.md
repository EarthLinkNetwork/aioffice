# Node.js 26.15.1 への統一（2026-12-31）

この repo の開発・CI・container runtime の Node.js を、最新の長期サポート版 **26.15.1** に統一した。

## 背景
- 最新の長期サポート版が 26 系に移ったため、開発・CI・container runtime の Node を 26 系へ統一する。

## 変えた場所

| ファイル | 変更前 | 変更後 | 種類 |
|---|---|---|---|
| `.github/workflows/package.yml` | `node-version: 24` | `node-version: '26.15.1'` | CI toolchain（unit + container 呼び出し） |
| `.github/workflows/container.yml` | `node-version: 24` | `node-version: '26.15.1'` | CI toolchain（e2e を host で直接回す node） |
| `.github/workflows/embed-bench.yml` | `node-version: 24` | `node-version: '26.15.1'` | CI toolchain（埋め込み bench） |
| `.github/workflows/release.yml` | `node-version: 24` | `node-version: '26.15.1'` | CI toolchain（release smoke） |
| `packages/aioffice/Dockerfile` | `node:24-bookworm@sha256:9d2667…7496` | `node:26.15.1-bookworm@sha256:46b1474…84be` | 配る container の base image |
| `test/e2e/ci-isolated.sh`（2 箇所） | `node:24-trixie` | `node:26.15.1-trixie` | e2e の使い捨て sandbox container（可変タグを避け patch まで固定） |
| `test/e2e/stubs/claude-quota-cli` | コメント「node 24 の getBuiltinModule」 | 「node 26 の…」 | コメントの版の整合 |
| `package-lock.json` | — | npm 11（Node 26 同梱）で再生成（`license` フィールドの正規化のみ） | lockfile 再生成 |
| `docs/library-mcp.md`（起動の節） | 「Node.js 24 で…実行する」 | 「Node.js 26.15.1（repo 全体で統一した長期サポート版）で…実行する」 | 運用手順の版の整合（library-mcp の test は `package.yml` の unit job が 26.15.1 で回す） |

### base image の digest
`node:26.15.1-bookworm` の manifest list（OCI image index）digest を Docker Hub registry から解決して固定した。amd64・arm64 の両方を含むことを確認済み:

```
sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be
```

- `node:26-slim` の既定の土台は Debian 13（trixie）に変わったため、ネイティブ依存の土台を変えないよう **bookworm（Debian 12）を名指し**で維持した。
- `test/e2e/ci-isolated.sh` の sandbox は元から trixie（Debian 13）の使い捨て container で、OS は変わらず node バイナリだけ 24→26 になる（apt で入れる docker.io・iptables 等の差は無い）。可変タグの `node:26-trixie` だと patch が勝手に動いて指定の 26.15.1 と乖離し得るため、`node:26.15.1-trixie` に固定して CI の toolchain・Dockerfile の base image と版をそろえた。

## 24 のまま残した場所／上げなかった場所と理由

| 対象 | 残した版・方針 | 理由 |
|---|---|---|
| `plugins/build.mjs`・`test/plugin-notify-slack.test.mjs`・`test/worker-net-lint.test.mjs` の esbuild `target: 'node22'` | **node22 のまま** | plugin は自 repo の container だけでなく「各社の Paperclip」に配る成果物（`package.json` の説明）。target は配布先 runtime の**互換の下限**であり、上げると古い Paperclip host で壊れうる。esbuild 0.25.10 は `node26` target も受け付ける（実測）が、互換の下限を上げる利得は無いため据え置いた。Amplify SSR を 24 に残すのと同じ「実行環境 vs 開発ツールチェーン」の区別。 |
| `engines` / `.nvmrc` / `.node-version` / `.tool-versions` | **追加しない（元から無い）** | この repo は版を CI の `setup-node` と Dockerfile の digest で固定する設計で、engines 等の宣言を持たない。新設は既存設計外の制約追加になるため見送り。 |
| AWS Lambda runtime（`nodejs24.x` 等） | **該当なし** | repo 内に Lambda runtime の指定は無い（`nodejs[0-9]+\.x` の文字列ゼロ）。 |
| Amplify SSR runtime | **該当なし** | この repo に Amplify Hosting / SSR の設定は無い。 |

## 検証（Node 26.15.1 ローカル実測）
- `node --version` → `v26.15.1`、`npm --version` → `11.21.3`。
- root: `npm install && npm test` → tests 2561 / pass 2559 / fail 0 / skipped 2（skipped はデータ依存の条件 skip で版非依存）。
- `packages/library-mcp`: `npm ci --ignore-scripts && npm test` → tests 9 / pass 9 / fail 0。
- 全 workflow YAML を `yaml.safe_load` で parse 検証、全て OK。
- Dockerfile base image digest は registry で multi-arch を確認。

container e2e（`package.yml` の container job・amd64/arm64 で Dockerfile を build し wizard を英日で通す）は Docker と 2.6GB の埋め込み部品が要るためローカルでは実行できず、PR の GitHub Actions で検証する。
