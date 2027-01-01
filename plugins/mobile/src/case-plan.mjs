// 進捗は表示情報。実行権限や承認の代わりにはならない。本文やURLは配らない。
const contract = [
  {title:'閲覧方法を選ぶ'},
  {title:'契約内容を確認する',checks:['契約期間','契約金額','支払条件']},
  {title:'契約への合意を承認する'},
  {title:'先方への送付記録を確認する'},
  {title:'先方の更新完了を確認する'},
  {title:'本人へ完了を知らせる'},
];
const label = x => typeof x==='string' && x.trim() && x.length<=80 && !/[\r\n]/.test(x);
export function casePlan(parent, children, openRefs=new Set()) {
  const line = parent.description?.match(/^office-plan: (.+)$/m)?.[1];
  if (line) {
    try {
      const {mode,steps}=JSON.parse(line);
      if (!['flow','checklist'].includes(mode) || !Array.isArray(steps) || !steps.length || steps.length>20) return null;
      const clean=[];
      for (const s of steps) {
        if (!label(s.title) || (s.checks && (!Array.isArray(s.checks) || s.checks.length>12 || !s.checks.every(label)))) return null;
        const source=children.find(i=>i.identifier && i.identifier===s.issue);
        // 開いている課題を完了にしない。別の親のIDを画面に混ぜない。
        const done=!source && !openRefs.has(s.issue) && s.done===true && label(s.evidence);
        const info={};
        // 一覧の見出しに出してよい短い要約のみ。証拠、連絡先、鍵付きのURLは配らない。
        for(const k of ['owner','reason','material']) {
          if(label(s[k]) && !/https?:|@|[{}]/i.test(s[k]))info[k]=s[k];
        }
        if(label(s.deadline) && Number.isFinite(Date.parse(s.deadline)))info.deadline=s.deadline;
        clean.push({title:s.title,done,...info,...(source && {issueId:source.id}),...(s.checks?.length && {checks:s.checks})});
      }
      return {mode,steps:clean};
    } catch { return null; }
  }
  // 旧形式の契約。親子はすでにIDで照合済み。工程の候補を示すだけで完了は推測しない。
  if (!/契約(の)?(延長|更新)/.test(parent.title)) return null;
  const patterns=[/契約書.*(閲覧|確認依頼)/,/契約(内容|条件).*確認/,/契約書?.*合意/,/契約書?.*(送付|送信)/,/更新完了.*確認/,/本人.*(通知|知らせ|伝え)/];
  return {mode:'flow',steps:contract.map((step,i)=>{
    const matches=children.filter(c=>patterns[i].test(c.title));
    return {...step,done:false,...(matches.length===1 && {issueId:matches[0].id})};
  })};
}
