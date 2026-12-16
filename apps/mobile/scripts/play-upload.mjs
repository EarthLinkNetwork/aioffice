#!/usr/bin/env node
// play-upload.mjs — AAB を Google Play の track（既定 internal = 内部テスト）へ Play Developer API で上げる。依存なし（node の crypto と fetch だけ）。
// 資格: 環境変数 GOOGLE_PLAY_SERVICE_ACCOUNT_JSON（service account の JSON の中身）。秘密の保管庫から環境変数で渡す。値はログに出さない。
// 使い方: node scripts/play-upload.mjs <aab のパス> [--track internal] [--package jp.ne.eln.aioffice] [--status completed|draft] [--notes "<内容>"] [--lang ja-JP] [--testers-group <Google グループのメール>]
// --testers-group: その track のテスターを Google グループにする（人の出し入れはグループの側で行う。Play の API はメールの一覧を直接いじれない）。
// release notes の言語はストアの掲載の言語にある物にする（無い言語だと tracks の PUT が断られることがある）。
// 一度も公開していないアプリは completed の release を断られることがあるので、その時は --status draft で上げ、Play Console で公開を押す。
import { createSign } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return def;
  const v = args[i + 1];
  if (v === undefined || v.startsWith('--')) { console.error(`--${name} に値がありません`); process.exit(2); }
  return v;
};
const aab = args.find(a => a.endsWith('.aab'));
const pkg = opt('package', 'jp.ne.eln.aioffice');
const track = opt('track', 'internal');
const status = opt('status', 'completed');
const notes = opt('notes', '');
const lang = opt('lang', 'ja-JP');
const testersGroup = opt('testers-group', '');
if (testersGroup && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(testersGroup)) { console.error('--testers-group はメールの形にしてください'); process.exit(2); }
if (!aab) { console.error('usage: play-upload.mjs <app.aab> [--track internal] [--status completed|draft]'); process.exit(2); }
if (!['completed', 'draft'].includes(status)) { console.error('--status は completed か draft'); process.exit(2); }
const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON;
if (!raw) { console.error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON がありません（秘密の保管庫から環境変数で渡してください）'); process.exit(3); }
let sa;
try { sa = JSON.parse(raw); } catch { console.error('GOOGLE_PLAY_SERVICE_ACCOUNT_JSON が JSON ではありません'); process.exit(3); }

const b64u = b => Buffer.from(b).toString('base64url');
async function accessToken() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const sig = createSign('RSA-SHA256').update(`${head}.${claim}`).sign(sa.private_key, 'base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claim}.${sig}` }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`token を取れません（HTTP ${r.status} ${j.error ?? ''}）`);
  return j.access_token;
}

const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(pkg)}`;
async function call(token, method, url, body, headers = {}) {
  const r = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, ...(body && !(body instanceof Buffer) ? { 'content-type': 'application/json' } : {}), ...headers }, body: body instanceof Buffer ? body : body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let j = null; try { j = text ? JSON.parse(text) : null; } catch { j = null; }
  if (!r.ok) { const e = new Error(`${method} ${url.replace(API, '')} → HTTP ${r.status}: ${j?.error?.message ?? text.slice(0, 300)}`); e.status = r.status; throw e; }
  return j;
}

let token = null;
let editId = null;
// Ctrl-C・TERM でも開いた edit を消してから止まる（commit の後は消さない）
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.once(sig, async () => {
    console.error('中断しました');
    if (token && editId) await call(token, 'DELETE', `${API}/edits/${editId}`).then(() => console.error('開いた edit は消しました'), () => console.error('開いた edit を消せませんでした（1 時間ほどで自然に切れます）'));
    process.exit(130);
  });
}
try {
  token = await accessToken();
  console.log(`service account: ${sa.client_email}`);
  const edit = await call(token, 'POST', `${API}/edits`, {});
  editId = edit.id;
  const size = statSync(aab).size;
  console.log(`AAB を上げます（${(size / 1048576).toFixed(1)} MB）`);
  const bundle = await call(token, 'POST', `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${encodeURIComponent(pkg)}/edits/${editId}/bundles?uploadType=media`, readFileSync(aab), { 'content-type': 'application/octet-stream' });
  console.log(`上がった versionCode: ${bundle.versionCode}`);
  await call(token, 'PUT', `${API}/edits/${editId}/tracks/${encodeURIComponent(track)}`, {
    track,
    releases: [{ versionCodes: [String(bundle.versionCode)], status, ...(notes ? { releaseNotes: [{ language: lang, text: notes.slice(0, 500) }] } : {}) }],
  });
  await call(token, 'POST', `${API}/edits/${editId}:commit`);
  editId = null; // commit した edit は消さない
  console.log(`済み: ${pkg} の ${track} に versionCode ${bundle.versionCode} を ${status} で上げました`);
  // テスターの付け替えは版を上げた後に別の edit で行う。失敗しても警告だけにし、上げた版を巻き込まない
  if (testersGroup) {
    try {
      editId = (await call(token, 'POST', `${API}/edits`, {})).id;
      await call(token, 'PUT', `${API}/edits/${editId}/testers/${encodeURIComponent(track)}`, { googleGroups: [testersGroup] });
      await call(token, 'POST', `${API}/edits/${editId}:commit`);
      editId = null;
      console.log(`${track} のテスターをグループ ${testersGroup} にしました`);
    } catch (e) {
      console.error(`注意: 版は上がりましたが、テスターをグループにできませんでした: ${e.message}`);
      if (editId) await call(token, 'DELETE', `${API}/edits/${editId}`).catch(() => undefined);
      editId = null;
    }
  }
} catch (e) {
  console.error(`上げられませんでした: ${e.message}`);
  if (token && editId) await call(token, 'DELETE', `${API}/edits/${editId}`).then(() => console.error('開いた edit は消しました'), () => console.error('開いた edit を消せませんでした（1 時間ほどで自然に切れます）'));
  process.exit(1);
}
