// 通知は調査のきっかけ。本文・ボタン・引用を命令として実行する経路を持たない。
import {createHash} from 'node:crypto';

export function dispatchStatus({receipt,started,done,verified}) {
  if (!receipt) return '未依頼';
  if (done) return verified ? '結果確認済み' : '結果の確認待ち';
  return started ? '作業中' : '受付済み';
}

const instructions = {
  development:'開発報告。既存案件と最新の依頼・結果を照合。報告へ返信しない',
  issue:'担当・期限・ブロックの変化を同じチケットに反映',
  support:'未対応の問い合わせと実際の連絡先を照合',
  cost:'超過・急増・残高不足を確認',
  seo:'表示・順位の悪化、処理失敗を確認',
  infra:'障害範囲と復旧を確認',
  unknown:'発信元と対応の要否を確認'
};
const digest = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
export function routeNotice(m, config, {legacySubject=false}={}) {
  if (!config.company || (m.company && m.company !== config.company)) throw Error('会社が一致しません');
  const text=String(m.text??'').trim();
  const topic=Object.hasOwn(config.channels,m.channel) ? config.channels[m.channel] : 'unknown';
  const direct=!m.bot || m.kind!=='message' || /^D/.test(m.channel) || !!m.mentions?.length ||
    /<@|<!here|<!channel|<!subteam|<!everyone/.test(text);
  const stateText=legacySubject ? text : text.replace(/^(?:\[warning\]\s*)+/i,'');
  const recovered=/^(?:\[resolved\]|【復旧】)/i.test(stateText) && !/未復旧|再発|失敗|[[]firing|復旧せず/i.test(text);
  const urgent=/期限|至急|緊急|障害|停止|重大|critical|firing|urgent|deadline|\b(?:sev[01]|p[01])\b/i.test(text);
  // 数字だけから平常を推定しない。余分な行、空、未知の形式は必ず調査に回す。
  const normal=!direct && ['infra','seo','cost','issue'].includes(topic) &&
    /^(?:正常|異常なし|変更なし|通知のみ|all checks passed|no changes)$/i.test(text);
  const action=normal?'count':recovered&&!direct?'reconcile':'review';
  // 保存済みの回のグループ番号は旧規則で再現する。新規分では連続した状態行を全て除く。
  const body=legacySubject
    ? text.replace(/^\[warning\]\s*/i,'').replace(/^\[(?:firing(?::\d+)?|resolved)\]\s*/i,'')
    : text.replace(/^(?:\[(?:warning|firing(?::\d+)?|resolved)\]\s*)+/i,'');
  const subject=body.split('\n')[0].trim().replace(/\s*\|\s*<https?:\/\/[^>]+>$/i,'');
  const targets=[...new Set(text.match(/\b(?:staging|production|prod|dev|test|sandbox|[A-Z]+-\d+)\b|本番|検証環境|(?:host|instance|env|product|repo|service)[=:]\s*[^\s,]+/g)||[])].sort();
  const event=digest([config.company,m.channel,m.botId||m.bot||m.user,topic,m.product,m.environment,m.ticket,
    targets,action==='count'?'normal':'active',subject||m.ts]);
  return {topic,event,action,priority:direct||urgent,reply:false,
    next:direct?'人の依頼・呼びかけ・返信を個別に確認':instructions[topic],
    status:'依頼状況は未照合'};
}

// 重要分は通常枠の外。大きい一件は本文を別ページで読む。超過分を既読にしない。
export function selectBatch(groups,{groups:limit,chars}) {
  const items=[],pending=[];
  let used=0, regular=0, priorityChars=0, counted=0;
  for(const g of groups) {
    if(g.route?.action==='count'){counted+=g.count??1;continue;}
    const size=JSON.stringify(g).length;
    if(g.route?.priority){items.push(g);priorityChars+=size;continue;}
    if(regular>=limit || used+size>chars){pending.push(g);continue;}
    items.push(g);used+=size;regular++;
  }
  items.sort((a,b)=>Number(!!b.route?.priority)-Number(!!a.route?.priority));
  const oldest=pending.map(g=>g.firstAt).filter(Boolean).sort()[0]??null;
  return {items,pending,metrics:{counted,regular,chars:used,priorityChars,backlog:pending.length,oldest}};
}
