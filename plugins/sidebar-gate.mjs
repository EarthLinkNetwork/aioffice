// 本体の左メニューの行を、会社ごとの設定で隠す口（行を持つ plugin が共通で使う）。
// AI カンパニーの管理画面（ai-company）は同じ画面を中のメニューから開けるので、その会社では左の行を 1 行にまとめられる。
// 既定は隠さない（ai-company を入れていない会社・設定を読めない時・口の無い前の版の worker では、今までどおり行を出す）。
export const SIDEBAR_SCHEMA = { type: 'boolean', default: false, title: 'Hide the sidebar line of this plugin in this company (use it when the AI Company console, which opens the same screens from its own menu, is installed)' };

// worker の data「sidebar」。会社の設定を読むだけ（ctx.config.get は capability が要らない）
export const sidebarData = ctx => async p => {
  const companyId = String(p?.companyId || '');
  if (!companyId) throw new Error('companyId is required');
  return { hidden: (await ctx.config.get(companyId))?.hideSidebarLink === true };
};

// 画面: usePluginData('sidebar') の答えから、行を出さないか。読んでいる間は出さない（出してから消えない）。読めない時は出す
export const sidebarHidden = q => !!q && !q.error && (!!q.loading || q.data?.hidden === true);
