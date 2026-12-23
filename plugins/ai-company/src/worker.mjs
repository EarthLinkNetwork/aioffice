// AI カンパニーの画面の worker。認可は Paperclip の会社の member の仕組みをそのまま使う（新しい権限は作らない）。
// 肝: 見る人は本体のログインで決まる actor だけで判定し、params の人は使わない（なりすまし防止・mobile の who(c) と同じ）。
// member でない会社は、画面で隠すだけでなく、この口（enter）で断る。
//
// 見る範囲（switcher）の作り方: 1 回の呼び出しは本体が認可した 1 社だけを読める（別会社の access.members.list は
// scope 違反で断られる・mobile も自社しか読まない）。そこで、その人が「今の会社の active member」だと確かめられた時に、
// instance（会社をまたぐ）scope の覚え書き member:<userId> にその会社を足す。switcher はこの覚え書きを読む。
// → 別会社を一度も開いていないと switcher にまだ出ない（初回で収束）が、member でない会社は決して足されない（過剰公開しない）。

import { definePlugin, runWorker } from '@paperclipai/plugin-sdk';
import { isActiveUserMember, trustedViewer } from './scope-lib.mjs';
import { publicSettings } from './settings.mjs';

const NS = 'ai-company';
const memberKey = userId => `member:${userId}`;

// member でない・ログインしていない時に投げる印（画面はこれを見て「見られません」を出す）
export class NotAMemberError extends Error {
  constructor(msg = 'この会社は見られません（member ではありません）') { super(msg); this.name = 'NotAMemberError'; this.code = 'NOT_A_MEMBER'; }
}
export class NotLoggedInError extends Error {
  constructor(msg = 'ログインしていません') { super(msg); this.name = 'NotLoggedInError'; this.code = 'NOT_LOGGED_IN'; }
}

// instance scope（会社をまたぐ覚え書き）の読み書き。無ければ空
const instance = ctx => ({
  get: async key => (await ctx.state.get({ scopeKind: 'instance', scopeId: null, namespace: NS, stateKey: key })) ?? null,
  set: (key, v) => ctx.state.set({ scopeKind: 'instance', scopeId: null, namespace: NS, stateKey: key }, v),
});

// 覚え書きに会社を足す/消す（重複は id で 1 つ）。返り値 = 更新後の配列
function upsertScope(list, entry) {
  const rest = (Array.isArray(list) ? list : []).filter(x => x && x.companyId !== entry.companyId);
  return [...rest, entry].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}
function dropScope(list, companyId) {
  return (Array.isArray(list) ? list : []).filter(x => x && x.companyId !== companyId);
}

export function createHandlers(ctx) {
  const store = instance(ctx);

  // enter: 今開いている会社に入れるか。本体が認可した 1 社（context.companyId）と、ログインの actor だけで判定する。
  // p.prefix は画面が渡す今の会社の URL prefix（switcher の行き先に使う。認可には使わない）。
  async function enter(p, context) {
    const who = trustedViewer(context);
    if (!who.userId) throw new NotLoggedInError();
    const companyId = who.companyId;
    if (!companyId) throw new NotAMemberError();
    const members = await ctx.access.members.list({ companyId });
    if (!isActiveUserMember(members, who.userId)) {
      // member でなくなっていたら覚え書きからも消す（switcher に残さない）
      const cur = await store.get(memberKey(who.userId));
      if (Array.isArray(cur) && cur.some(x => x.companyId === companyId)) await store.set(memberKey(who.userId), dropScope(cur, companyId));
      throw new NotAMemberError();
    }
    // member だと確かめられた → 名前を取り、覚え書き（会社をまたぐ）に足す
    const company = await ctx.companies.get(companyId).catch(() => null);
    const name = (company && company.name) || companyId;
    const prefix = p && typeof p.prefix === 'string' && p.prefix ? p.prefix : null;
    const cur = await store.get(memberKey(who.userId));
    await store.set(memberKey(who.userId), upsertScope(cur, { companyId, name, prefix }));
    return { ok: true, company: { id: companyId, name, prefix } };
  }

  // scopes: 見る範囲（switcher）の一覧。その人が active member だと確かめ済みの会社だけ（覚え書きから）。
  // 今の会社は確かめた直後なので必ず入る。member でない人には、その会社は入らない（確かめられないので足されない）。
  async function scopes(_p, context) {
    const who = trustedViewer(context);
    if (!who.userId) throw new NotLoggedInError();
    const cur = await store.get(memberKey(who.userId));
    const list = (Array.isArray(cur) ? cur : []).map(x => ({ companyId: x.companyId, name: x.name, prefix: x.prefix || null, active: x.companyId === who.companyId }));
    return { me: who.userId, companies: list };
  }

  // settings: この会社の画面の設定（部署・差し込む枠・オフィスと日刊の置き場）。画面に要る形だけを返す。
  // 中身のデータ（課題・担当・承認・判断・問い）は、画面が本体の公開の口を、開いている人の権限で読む（api.mjs）。
  // worker で読むと、判断を読む口が SDK に無く、人ごとの権限も掛からないため
  async function settings(p) {
    const companyId = String(p?.companyId || '');
    if (!companyId) throw new Error('companyId is required');
    return publicSettings(await ctx.config.get(companyId));
  }

  return { actions: { enter, scopes }, data: { settings } };
}

const plugin = definePlugin({
  async setup(ctx) {
    const h = createHandlers(ctx);
    for (const [key, fn] of Object.entries(h.data)) ctx.data.register(key, fn);
    for (const [key, fn] of Object.entries(h.actions)) ctx.actions.register(key, fn);
  },
  // 設定を書いた時に worker を起こし直さない（読むたびに今の設定を読む）
  async onConfigChanged() {},
  async onHealth() { return { status: 'ok' }; },
});
export default plugin;
runWorker(plugin, import.meta.url);
