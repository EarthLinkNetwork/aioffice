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
import { MENU } from './menu.mjs';
import { BUILTIN_FRAMES } from './frames.mjs';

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
    return { ok: true, company: { id: companyId, name, prefix }, menu: MENU, frames: BUILTIN_FRAMES };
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

  // 枠（frame）の中身を出す data handler 群（params だけ・会社は本体が認可した companyId）。
  // 段階的に中身を足す（仕様 §作る順 3）。まだ繋いでいない枠は { available: false } を返し、画面は「準備中」を出す。
  function reqCompany(p) {
    const companyId = String(p?.companyId || '');
    if (!companyId) throw new Error('companyId is required');
    return companyId;
  }
  const frameData = {
    // 決めてほしい事: 判断待ち（approvals）の件数
    async 'frame.inbox'(p) {
      const companyId = reqCompany(p);
      try {
        const list = await ctx.approvals.list({ companyId, status: 'pending' });
        return { available: true, count: Array.isArray(list) ? list.length : 0 };
      } catch { return { available: false }; }
    },
    // 担当の動き: 担当の人数（動きの詳細は step 3 で足す）
    async 'frame.activity'(p) {
      const companyId = reqCompany(p);
      const list = await ctx.agents.list({ companyId });
      return { available: true, agents: (Array.isArray(list) ? list : []).length };
    },
    // 秘書との話: board の desk（秘書）へ開く案内の枠（作る順 3）。
    // 話の中身は board の plugin が自分の api/状態で持つ（別 plugin の data は SDK 越しに読めない）ので、
    // この枠は「開く」導線だけを出す navigational な枠にする（画面は link で board の ?view=desk へ移る）。
    async 'frame.secretary'(p) { reqCompany(p); return { available: true, nav: true }; },
    // 自分のタスク: tasks の plugin（人ごと）へ開く案内の枠（作る順 3）。同様に navigational。
    async 'frame.tasks'(p) { reqCompany(p); return { available: true, nav: true }; },
    // 部署ごとの AI の仕事: 担当の数（部署分けは step 3 で mobile の設定から足す）
    async 'frame.depts'(p) {
      const companyId = reqCompany(p);
      const list = await ctx.agents.list({ companyId });
      return { available: true, agents: (Array.isArray(list) ? list : []).length };
    },
  };

  return { actions: { enter, scopes }, data: frameData };
}

const plugin = definePlugin({
  async setup(ctx) {
    const h = createHandlers(ctx);
    for (const [key, fn] of Object.entries(h.data)) ctx.data.register(key, fn);
    for (const [key, fn] of Object.entries(h.actions)) ctx.actions.register(key, fn);
  },
  async onHealth() { return { status: 'ok' }; },
});
export default plugin;
runWorker(plugin, import.meta.url);
