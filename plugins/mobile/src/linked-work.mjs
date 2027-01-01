// 元の発言や判断を、同じ人のタスクに届けるための差分。本文、返事、通知先は複製しない。
import { casePlan } from './case-plan.mjs';
import { createHash } from 'node:crypto';
const verdictKey = ref => 'card:verdict:' + createHash('sha256').update(JSON.stringify([ref.interactionId,ref.itemId])).digest('hex');
const revisionKey = (cardId,version) => 'card:revision:' + createHash('sha256').update(JSON.stringify([cardId,version])).digest('hex');
const MARK = '【タスク依頼】';
export function requestTitle(text) {
  const s = String(text ?? '').trim();
  if (s.startsWith(MARK)) {
    const [lead, ...rest] = s.slice(MARK.length).trim().split('\n');
    const subject = lead.startsWith('次の提案について') && rest.find(x => x.trim());
    return (subject || lead).trim().slice(0,300) || null;
  }
  if (!s || /[?？]|^(?:>|「|『)|(?:やめて|ないで|しなくて|取り消し|取消|キャンセル|不要|しない|中止|ありがとう)/.test(s)) return null;
  if (!/(?:作って|調べて|まとめて|調整して|準備して|作成して|確認して|進めて|修正して|直して|手配して|登録して|送って|予約して|お願いし(?:ます|たい)|依頼します|してください)(?:ください|下さい|ほしい|欲しい)?[。！!\s]*$/u.test(s)) return null;
  return s.split('\n').find(x=>x.trim()).slice(0,300);
}

const scope = companyId => ({ scopeKind: 'company', scopeId: companyId, namespace: 'mobile', stateKey: 'linkedWork' });
// 課題・確認は本人の会社内で端末をまたいで一つ。個別の会話は元の端末に限定。
const owns = (r,b,u) => r.userId === u && (r.bindingId === b || (r.mirror && !r.messageId));
const BATCH = 100;
const RETAIN = 30 * 86400000;
export function createLinkedWork({ ctx, now = Date.now }) {
  const locks = new Map();
  const owners = new Map();
  const ownerKey = (c,u) => JSON.stringify([c,u]);
  const setOwner = (c,u,yes) => owners.set(ownerKey(c,u),yes);
  function edit(companyId, fn) {
    const run = async () => {
      const key = scope(companyId);
      const rows = await ctx.state.get(key) ?? [];
      let dirty = false;
      function change(r, fields) {
        Object.assign(r, fields);
        r.work.updatedAt = new Date(Math.max(now(), (Date.parse(r.work.updatedAt)||0)+1)).toISOString();
        r.pending = dirty = true;
      }
      const result = fn(rows, change, () => { dirty = true; });
      if (dirty) await ctx.state.set(key, rows.filter(r=>r.pending || (r.mirror && !r.work.inactive && r.work.state!=='done') || now()-Date.parse(r.work.updatedAt)<RETAIN));
      return result;
    };
    const p = (locks.get(companyId) || Promise.resolve()).then(run);
    locks.set(companyId,p.catch(()=>{}));
    return p;
  }

  function request(c,u,m,issueId,brief=false) {
    const title = requestTitle(m.text);
    if (!title || !u || !issueId) return;
    return edit(c,(rows,change)=>{
      const key = brief ? 'issue:'+issueId+':'+m.id : 'issue:'+issueId;
      const row = rows.find(r=>owns(r,m.bindingId,u) && r.work.key===key);
      if (row?.messageId === m.id) return;
      const r = row || {bindingId:m.bindingId,userId:u,work:{key,title,issueId,threadId:m.threadId}};
      if (!row) rows.push(r);
      r.work.state='queued';
      change(r,{messageId:m.id});
    });
  }

  function progress(c,issueId,messageId,state) {
    return edit(c,(rows,change)=>{
      for (const r of rows) {
        if (!r.messageId || r.work.issueId!==issueId || r.work.state===state) continue;
        // 補足の発言で最後のIDが変わる。未回答の依頼は同じ話の返事を確認待ちにする（自動完了しない）。
        if (r.messageId!==messageId && !['queued','working'].includes(r.work.state)) continue;
        if (state==='working' && r.work.state==='review') continue;
        r.work.state=state;
        change(r);
      }
    });
  }

  async function cards(c, deliveries, { issues=new Map(), complete=false, resolvedCards=new Set(), audiences=new Map() }={}) {
    // 一覧の description は長いと切れる。表示中と新着の親だけを ID で引き直す。
    const unread=new Set(), invalid=new Set();
    if(complete && ctx.issues?.get) {
      const parents=await edit(c,rows=>new Set(rows.filter(r=>!r.work.inactive && (r.context||r.plan))
        .map(r=>r.work.issueId)));
      for(const {item:it} of deliveries){
        if(it.issueId)parents.add(issues.get(it.issueId)?.parentId);
        if(it.kind==='mine')for(const row of it.rows){parents.add(row.parentId);parents.add(row.id)}
        if(it.kind==='approval'||it.kind==='verdicts'){
          const ref=approvalRef(it);
          for(const row of issues.values())if((ref && ref===row.identifier)||row.id===it.issueId)parents.add(row.parentId);
        }
      }
      issues=new Map(issues);
      for(const id of parents){
        const row=issues.get(id);
        if(!id||!row||row.companyId!==c||row.conversationAgentId)continue;
        try {
          const full=await ctx.issues.get(id,c);
          if(full?.id===id && full.companyId===c && full.identifier===row.identifier &&
             !full.conversationAgentId && (full.assigneeUserId||null)===(row.assigneeUserId||null) &&
             (!row.updatedAt || full.updatedAt===row.updatedAt) && typeof full.description==='string'){
            issues.set(id,{...row,description:full.description});
            continue;
          }
          if(!full || full.id!==id || full.companyId!==c || full.identifier!==row.identifier ||
             full.conversationAgentId || (full.assigneeUserId||null)!==(row.assigneeUserId||null))invalid.add(id);
          else if(full.description==null && !row.description && (!row.updatedAt||full.updatedAt===row.updatedAt))continue;
        } catch { /* この回だけ前回の表示を保持。後続の承認には結び付けない */ }
        unread.add(id);
      }
    }
    function approvalRef(it) {
      const {summary='',from}=it.card||{};
      const lead=from && summary.startsWith(from+'\n') ? summary.slice(from.length+1) : summary;
      return /^([A-Za-z][A-Za-z0-9]*-\d+)[：:]/.exec(lead.trim())?.[1];
    }
    return edit(c,(rows,change,save)=>{
      const current = new Set();
      const checked = new Set();
      const excluded = new Set();
      const validIssue = id => {
        const i=issues.get(id);
        return i && i.id===id && (!i.companyId || i.companyId===c) && !i.conversationAgentId ? i : null;
      };
      const assigned = new Set(deliveries.filter(d=>d.item.kind==='mine' && d.item.only?.includes(d.bindingId))
        .flatMap(d=>d.item.rows.map(i=>JSON.stringify([d.userId,i.id]))));
      // 会社の親を私物として一括取込しない。本人に届いた仕事からだけたどる。
      function context(own,b,u,parent) {
        if (!parent || invalid.has(parent.id) || owners.get(ownerKey(c,u))!==true || !parent.title || parent.originKind==='routine'
          || parent.assigneeUserId && parent.assigneeUserId!==u) return;
        const key='issue:'+parent.id;
        let r=own.find(x=>x.work.key===key);
        if (r?.messageId || r?.work.state==='done') return;
        const direct=assigned.has(JSON.stringify([u,parent.id]));
        if (!r && direct) return;
        if (!r) {
          r={bindingId:b,userId:u,mirror:true,work:{key,issueId:parent.id,state:'todo'}};
          own.push(r);
          rows.push(r);
        }
        const allChildren=[...issues.values()].filter(i=>i.parentId===parent.id && validIssue(i.id));
        const children=allChildren.filter(i=>!i.assigneeUserId || i.assigneeUserId===u);
        const openRefs=new Set(allChildren.map(i=>i.identifier).filter(Boolean));
        let plan=complete ? casePlan(parent,children,openRefs) : r.plan;
        if(unread.has(parent.id)){
          plan=invalid.has(parent.id)?null:r.plan && {mode:r.plan.mode,steps:r.plan.steps.map((s,i)=>({
            title:'工程 '+(i+1),done:s.done===true,reason:'工程の記録を読み取れません。再同期を待っています。'
          }))};
        }
        const step=plan?.steps.find(x=>!x.done);
        if (complete && step && step.issueId && step.title==='閲覧方法を選ぶ'
          && deliveries.some(d=>d.bindingId===b && d.userId===u && approvalStep(d.item,u)===step.issueId &&
             /規約同意/.test(d.item.card.title) && /閲覧方法の回答反映|規約同意の承認へ進む.+選択/.test(d.item.card.title+' '+d.item.card.sections?.map(x=>x.text).join(' ')))) {
          step.title='閲覧方法を選択済み・閲覧規約への同意待ち';
        }
        if (JSON.stringify(plan)!==JSON.stringify(r.plan)) { r.plan=plan; save(); }
        if (!direct) {
          const title=parent.title.trim().slice(0,300);
          if (r.work.inactive || !r.context || r.work.title!==title) {
            Object.assign(r.work,{title,ownerOnly:true,inactive:false,parentKey:undefined});
            change(r,{context:true});
          }
          current.add(r);
        }
        return key;
      }
      // 回答のあとも会社で進行している親は、本人が結果を追えるように残す。
      for (const r of rows) {
        if (!r.context || r.work.inactive || r.work.state==='done') continue;
        if (owners.get(ownerKey(c,r.userId))===undefined) { current.add(r); continue; }
        context([r],r.bindingId,r.userId,validIssue(r.work.issueId));
      }
      // 既に本人に届いた承認だけを、要約先頭の明示的な課題番号で親の工程に戻す。
      // 経緯に出てくる関連番号・別人の課題・複数候補を採用しない。
      function approvalStep(it,u) {
        if (it.kind!=='approval' || !complete || owners.get(ownerKey(c,u))!==true) return;
        const ref=approvalRef(it);
        if(!ref)return;
        const matches=[...issues.values()].filter(x=>x.identifier===ref && validIssue(x.id));
        if(matches.length!==1)return;
        const child=matches[0], parent=validIssue(child.parentId);
        if(!parent || unread.has(parent.id) || parent.id===child.id || [parent,child].some(x=>x.assigneeUserId && x.assigneeUserId!==u))return;
        const all=[...issues.values()].filter(x=>x.parentId===parent.id && validIssue(x.id));
        const siblings=all.filter(x=>!x.assigneeUserId||x.assigneeUserId===u);
        const plan=casePlan(parent,siblings,new Set(all.map(x=>x.identifier)));
        if(plan?.steps.find(x=>!x.done)?.issueId===child.id)return child.id;
      }
      const first = d => d.item.kind==='mine' ? 0 : 1;
      for (const {bindingId:b,userId:u,item:it,cardId,requestVersion} of [...deliveries].sort((a,b)=>first(a)-first(b))) {
        if (!u) continue;
        const mine = it.kind==='mine' && it.only?.includes(b);
        const recipient = it.addressee || it.approval?.requestedToUserId;
        const addressed = recipient ? recipient===u : it.kind==='oq' && it.only?.includes(b) && it.oqReturns;
        const ownerOnly = !recipient && !it.agentOnly && ['interaction','approval','decision','case','verdicts'].includes(it.kind)
          && (it.card?.actions?.length > 0 || it.card?.answerOnWeb === true);
        if (ownerOnly && owners.get(ownerKey(c,u))!==true) {
          if (owners.get(ownerKey(c,u))===false) excluded.add(JSON.stringify([cardId,u]));
          continue;
        }
        const own = rows.filter(r=>owns(r,b,u));
        if (!mine && ((it.card?.kind==='notice' && !it.card.answerOnWeb) || !['interaction','approval','decision','case','oq','verdicts'].includes(it.kind) || !(addressed || ownerOnly))) continue;
        // 既知の親の読込不能時は独立カードへの付け替えをせず、再照合まで取り下げる。
        const ref=it.kind==='approval' && approvalRef(it);
        const related=ref?[...issues.values()].filter(x=>x.identifier===ref):[issues.get(it.issueId)];
        const unavailable=x=>x && (unread.has(x.id) || x.companyId && x.companyId!==c ||
          x.conversationAgentId || x.assigneeUserId && x.assigneeUserId!==u);
        if(!mine && related.some(x=>x && (unread.has(x.parentId) || unread.has(x.id) ||
          (ref && (unavailable(x)||unavailable(issues.get(x.parentId))))))){
          excluded.add(JSON.stringify([cardId,u]));
          continue;
        }
        const grouped = it.kind==='verdicts';
        if (grouped && complete && it.workItems) checked.add(cardId);
        const sources = grouped ? it.workItems || it.question?.items || [] : mine ? it.rows || [] : [it.card];
        for (const source of sources) {
          if(mine && invalid.has(source.id))continue;
          if (grouped && !(source.ref?.interactionId && source.ref.itemId)) continue;
          const title = String(source?.title || source?.text || it.ask || '').trim().slice(0,300);
          let key = grouped ? verdictKey(source.ref) : mine ? 'issue:'+source.id : 'card:'+cardId;
          if(!grouped && !mine && requestVersion){
            // 完了したタスクを巻き戻さず、新しい依頼には別の項目を作る。
            const prior=own.filter(r=>r.work.cardId===cardId && (r.work.key===key || r.work.key.startsWith('card:revision:')));
            if(prior.some(r=>r.work.state==='done' && r.work.requestVersion===requestVersion))continue;
            const open=prior.find(r=>r.work.state!=='done');
            if(open)key=open.work.key;
            else if(prior.length)key=revisionKey(cardId,requestVersion);
          }
          if (!title) continue;
          const issueId = mine ? source.id : grouped ? source.ref.issueId : it.issueId || approvalStep(it,u);
          const parents = !mine && issueId ? own.filter(r=>r.work.issueId===issueId && r.work.key.startsWith('issue:')
            && !r.work.inactive && r.work.state!=='done' && (r.messageId || !complete || current.has(r))) : [];
          const sourceIssue=validIssue(issueId);
          const parent=sourceIssue?.parentId && sourceIssue.parentId!==issueId ? validIssue(sourceIssue.parentId) : null;
          const directParent=parent && assigned.has(JSON.stringify([u,parent.id])) ? 'issue:'+parent.id : undefined;
          const caseKey=parent ? context(own,b,u,parent) || directParent : undefined;
          const parentKey = caseKey || (parents.length===1 ? parents[0].work.key : undefined);
          const existing = own.find(r=>r.work.key===key);
          if (existing) {
            if (existing.messageId || existing.work.state==='done') continue;
            current.add(existing);
            if (mine && existing.context) { delete existing.context; save(); }
            if (!complete && !parentKey && existing.work.parentKey) continue;
            if (existing.work.issueId!==issueId || existing.work.parentKey!==parentKey || !existing.mirror || existing.work.inactive || !!existing.work.ownerOnly !== ownerOnly || existing.work.title!==title || (cardId && existing.work.cardId!==cardId) || (requestVersion && existing.work.requestVersion!==requestVersion)) {
              Object.assign(existing.work,{issueId,parentKey,inactive:false,ownerOnly,title,...(cardId && {cardId}),...(requestVersion && {requestVersion})});
              change(existing,{mirror:true});
            }
            continue;
          }
          const work = {key,title,...(ownerOnly && {ownerOnly}),...(cardId && {cardId}),...(requestVersion && {requestVersion}),state:mine?'todo':'review',...(issueId && {issueId}),...(parentKey && {parentKey})};
          const r = {bindingId:b,userId:u,work,mirror:true};
          own.push(r);
          rows.push(r);
          current.add(r);
          change(r);
        }
      }
      // 子より親が後着する場合と、最後の子が閉じた回にも計画を読み直す。
      if (complete) for (const r of current) {
        if (!r.work.key.startsWith('issue:') || r.context || r.messageId) continue;
        const source=validIssue(r.work.issueId);
        if (source && (r.plan || /契約(の)?(延長|更新)/.test(source.title) || /^office-plan: /m.test(source.description))) {
          context([r],r.bindingId,r.userId,source);
        }
      }
      for (const r of rows) {
        if (r.messageId || r.work.inactive || r.work.state==='done' || current.has(r)) continue;
        const assignment = r.work.key.startsWith('issue:');
        const audience = audiences.get(r.work.cardId);
        const noLongerForMe = (audience && !audience.has(r.userId)) || excluded.has(JSON.stringify([r.work.cardId,r.userId]));
        const lostOwnership = r.work.ownerOnly && owners.get(ownerKey(c,r.userId))===false;
        if (assignment ? !complete : !(resolvedCards.has(r.work.cardId) || checked.has(r.work.cardId) || noLongerForMe || lostOwnership)) continue;
        r.work.inactive = true;
        change(r);
      }
    });
  }
  function answer(c,b,u,cardId,answered,requestVersion) {
    return edit(c,(rows,change)=>{
      const keys = new Set(answered ? answered.map(verdictKey) : ['card:'+cardId]);
      for (const r of rows) {
        const revision=!answered && requestVersion && r.work.key.startsWith('card:revision:');
        if (!owns(r,b,u) || (!keys.has(r.work.key)&&!revision) || r.work.cardId!==cardId || r.work.state==='done') continue;
        if (requestVersion && r.work.requestVersion && requestVersion!==r.work.requestVersion) continue;
        r.work.state='done';
        change(r);
      }
    });
  }
  function batch(c,b,u) {
    return edit(c,rows=>rows.filter(r=>owns(r,b,u)&&r.pending).sort((a,b)=>Number(!!a.work.parentKey)-Number(!!b.work.parentKey)).slice(0,BATCH).map(r=>({...r.work})));
  }
  function ack(c,b,u,sent,keys) {
    if (!sent?.length || !Array.isArray(keys)) return;
    return edit(c,(rows,_,save)=>{
      for (const r of rows) {
        if (!owns(r,b,u) || !r.pending || !keys.includes(r.work.key)) continue;
        if (!sent.some(x=>x.key===r.work.key && x.updatedAt===r.work.updatedAt)) continue;
        save();
        r.pending=false;
      }
    });
  }
  // 工程を見せてよい行: 担当が外れていない、工程のある行。だれの行かは呼ぶ側が決める（owns・本人だけ）
  const planned = (rows,mine) => rows.filter(r=>mine(r) && !r.work.inactive && r.plan);
  // 段の見出しは mobile の本人向け文書と、本人だけが読む口（plansFor）にだけ載せる。tasks の同期台帳には残さない。
  function enrich(c,b,u,doc,maxBytes) {
    if (!doc.today || owners.get(ownerKey(c,u))!==true) return;
    return edit(c,rows=>{
      const plans=new Map(planned(rows,r=>owns(r,b,u)).map(r=>[r.work.key,r.plan]));
      let available=maxBytes-Buffer.byteLength(JSON.stringify(doc));
      const lists=Object.values(doc.today);
      for (const list of lists) if (Array.isArray(list)) for (const item of list) {
        const plan=plans.get(item.work?.key);
        if (!plan || item.work.plan) continue;
        const size=Buffer.byteLength(JSON.stringify({plan}));
        if (size>available) continue;
        available-=size;
        item.work.plan=plan;
      }
    });
  }
  // PC の画面が読む、本人の工程。条件は enrich と同じ（端末は問わない）。題・本文・カードは返さない。
  // 会社の持ち主かをまだ確かめていない間（起動の直後）は、出せる工程があっても ready:false で伏せ、工程が無いのと区別する。
  function plansFor(c,u) {
    return edit(c,rows=>{
      const owner=owners.get(ownerKey(c,u));
      const mine=owner===false ? [] : planned(rows,r=>r.userId===u);
      if (owner===undefined && mine.length) return {ready:false,plans:[]};
      return {ready:true,plans:[...new Map(mine.map(r=>[r.work.key,{key:r.work.key,issueId:r.work.issueId,plan:r.plan}])).values()]};
    });
  }
  return {request,progress,cards,answer,batch,ack,enrich,plansFor,setOwner};
}
