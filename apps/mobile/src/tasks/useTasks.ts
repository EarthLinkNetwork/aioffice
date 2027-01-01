import { completionQueue } from './completion';
import type { Assigned } from './logic';
// 予定とタスクの中身を読む・押した操作を送る（画面をまたいで持つので App が 1 つ持つ）。
// 主の文書は画面の一覧（listScreens）の aioffice.tasks、プロジェクトごとの文書は読むだけの文書（screenDoc）。どちらも結びつけ（人）ごとの置き場。
// 中身は人で決まり、開いている会社では変わらない（仕様 16）。会社を替えても同じ人の文書が出る。
import { useCallback, useEffect, useRef, useState } from 'react';
import type { NotifyClient } from '../notify/client';
import {
  COMMENT_CHECK_MS, checkComment, TASKS_PLUGIN_KEY, TASKS_SCREEN, newClientActionId, parseMain, parseProject, settle,
  type Denied, type MainDoc, type Pending, type ProjectDoc, type TItem,
} from './logic';

export type TasksState = 'loading' | 'ready' | 'none' | 'failed';
export type SendInput = { actionId: 'create' | 'patch' | 'comment'; itemId?: string; input: Record<string, unknown>; patch?: Partial<TItem>; rowVersion?: string | null };
export type Tasks = ReturnType<typeof useTasks>;

// 押した後に読み直す時（plugin が 15 秒ごとに取り、写し直す。1〜2 分の内に確定する）
const RELOAD_AFTER_MS = [20_000, 45_000, 80_000, 130_000];

export function useTasks(client: NotifyClient, bindingId: string | null, onToast: (m: string) => void) {
  const [main, setMain] = useState<MainDoc | null>(null);
  const [version, setVersion] = useState('');
  const [state, setState] = useState<TasksState>('loading');
  const [docs, setDocs] = useState<Record<string, ProjectDoc>>({});
  const [pending, setPending] = useState<Pending[]>([]);
  const [denied, setDenied] = useState<Denied[]>([]);
  const seq = useRef(0);
  const bRef = useRef(bindingId);
  bRef.current = bindingId;
  const pendRef = useRef(pending);
  const update = useCallback((rows: Pending[]) => {
    pendRef.current = rows;
    setPending(rows);
  }, []);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const [, redraw] = useState(0);
  const requests = useRef(new Map<string,{key:string; at:number}>());
  const dispatch = useRef<(id:string,status:string,v:string)=>void>(()=>{});
  const [queue] = useState(() => completionQueue((...args)=>dispatch.current(...args)));
  const failed = (id:string) => {
    requests.current.delete(id);
    queue.reject(id);
    redraw(n=>n+1);
    onToast('変更を確認できません。引いて最新の状態を確認してください');
  };
  dispatch.current = (itemId,status,rowVersion) => {
    const b = bRef.current;
    if (!b) return failed(itemId);
    const key = newClientActionId();
    requests.current.set(itemId,{key,at:Date.now()});
    void client.screenAction(b,TASKS_PLUGIN_KEY,{
      screen:TASKS_SCREEN, actionId:'patch',params:{itemId},input:{status},
      docVersion:docVersion.current || '0',rowVersion,clientActionId:key,
    }).catch(()=>({ok:false})).then(r=>{
      if (!r.ok && requests.current.get(itemId)?.key===key) failed(itemId);
    });
  };
  const toggle = (row:Assigned) => { queue.tap(row); redraw(n=>n+1); };
  const display = (row:Assigned) => ({...row,status:queue.status(row),syncing:queue.busy(row.id)});

  // 一覧の更新前に始まった取得が、後から古い工程・担当を上書きしないようにする。
  const docVersion = useRef<string | null>(null);
  const reads = useRef(new Map<string,symbol>());
  const loadProject = useCallback(async (projectId: string, docId?: string) => {
    const b = bRef.current;
    if (!b) return null;
    const read=Symbol();
    reads.current.set(projectId,read);
    try {
      const r = await client.screenDoc(b, TASKS_PLUGIN_KEY, docId ?? `p-${projectId}`);
      if (bRef.current !== b || reads.current.get(projectId)!==read) return null;
      const d = r ? parseProject(r.body) : null;
      if (d) setDocs(x => ({ ...x, [projectId]: d }));
      return d;
    } catch { onToast('プロジェクトを読めませんでした。引いてもう一度'); return null; }
  }, [client]);

  const reload = useCallback(async (projects: string[] = []) => {
    const b = bRef.current;
    if (!b) { setState('none'); return; }
    const n = ++seq.current;
    try {
      const page = await client.listScreens(b);
      if (n !== seq.current || bRef.current !== b) return;
      const e = page?.docs.find(d => d.pluginKey === TASKS_PLUGIN_KEY) ?? null;
      const m = e ? parseMain(e.doc) : null;
      if (!m) { setState(s => (s === 'ready' ? s : 'none')); return; }
      if(!e?.version || e.version!==docVersion.current) {
        reads.current.clear();
        setDocs({});
        docVersion.current=e?.version??null;
      }
      setMain(m); setVersion(e?.version ?? ''); setState('ready');
      const board = m.assignments;
      for (const [id,req] of requests.current) {
        const receipt = m.results.find(x=>x.clientActionId===req.key);
        if (!receipt && Date.now()-req.at < 130_000) continue;
        requests.current.delete(id);
        const row = board && [...board.personal,...board.companies.flatMap(c=>c.items)].find(x=>x.id===id && x.canToggle);
        if (!receipt?.ok || !row || !queue.confirm(row)) failed(id);
      }
      const done = settle(pendRef.current, m.results, Date.now());
      update(done.pending);
      setDenied(d => [...d.filter(x => x.clientActionId
        ? !m.results.some(r => r.clientActionId === x.clientActionId && r.ok)
        : Date.now() - x.at < 10 * 60_000), ...done.denied]);
      await Promise.all(projects.map(id => loadProject(id, m.projects.find(p => p.id === id)?.docId)));
    } catch { setState(s => (s === 'ready' ? s : 'failed')); onToast('予定とタスクを読めませんでした。引いてもう一度'); }
  }, [client, loadProject]);

  useEffect(() => {
    queue.clear();
    requests.current.clear();
    docVersion.current=null; reads.current.clear();
    setMain(null); setDocs({}); update([]); setDenied([]); setState('loading');
    if (bindingId) reload(); else setState('none');
    const check = setInterval(()=>{
      if (!requests.current.size) return;
      for (const [id,r] of requests.current) if (Date.now()-r.at > 150_000) failed(id);
      if (requests.current.size) void reload();
    },5000);
    return () => { clearInterval(check); requests.current.clear(); for (const t of timers.current) clearTimeout(t); timers.current = []; };
  }, [bindingId, reload]);

  // 押した操作を送る。通れば「送りました」の印で先に見せ、少しずつ読み直して確定を待つ
  const send = useCallback(async (a: SendInput, openProjects: string[] = []) => {
    const b = bRef.current;
    if (!b) return false;
    const clientActionId = newClientActionId();
    const params: Record<string, string> = a.itemId ? { itemId: a.itemId } : {};
    const comment = a.actionId === 'comment' && a.itemId && typeof a.input.body === 'string' ? a.input.body : undefined;
    const row: Pending = { clientActionId, itemId: a.itemId ?? null, patch: a.patch ?? {}, at: Date.now(),
      ...(comment ? {comment} : {}), ...(typeof a.input.title === 'string' ? { title: a.input.title } : {}) };
    if (comment) update([...pendRef.current, {...row, sending: true}]);
    const r = await client.screenAction(b, TASKS_PLUGIN_KEY, { screen: TASKS_SCREEN, actionId: a.actionId, params, input: a.input, docVersion: version || '0', ...(a.rowVersion ? { rowVersion: a.rowVersion } : {}), clientActionId })
      .catch(() => ({ ok: false as const, message: '送れませんでした。電波を確かめて、もう一度' }));
    if (b !== bRef.current) return false;
    if (comment) {
      if (!checkComment(b, bRef.current, pendRef.current, clientActionId)) return r.ok;
      if (!r.ok && a.itemId) {
        const itemId = a.itemId;
        update(pendRef.current.filter(p => p.clientActionId !== clientActionId));
        setDenied(d => [...d, {itemId, clientActionId, comment, message: '送信を確認できません。再送前に履歴を確認してください', at: Date.now()}]);
        return false;
      }
      update(pendRef.current.map(p => p.clientActionId === clientActionId ? row : p));
      const check = (index: number) => {
        if (index >= COMMENT_CHECK_MS.length || !checkComment(b, bRef.current, pendRef.current, clientActionId)) return;
        const timer = setTimeout(async () => {
          timers.current = timers.current.filter(t => t !== timer);
          if (!checkComment(b, bRef.current, pendRef.current, clientActionId)) return;
          await reload(openProjects);
          check(index + 1);
        }, COMMENT_CHECK_MS[index] - (COMMENT_CHECK_MS[index-1] ?? 0));
        timers.current.push(timer);
      };
      check(0);
      return true;
    }
    if (!r.ok) { onToast(r.message); return false; }
    update([...pendRef.current, row]);
    if (a.itemId) setDenied(d => d.filter(x => x.itemId !== a.itemId || x.comment));
    onToast('送りました。1〜2 分の内に確定します');
    for (const ms of RELOAD_AFTER_MS) timers.current.push(setTimeout(() => { reload(openProjects); }, ms));
    return true;
  }, [client, version, reload]);

  return { toggle, display, main, state, docs, pending, denied, reload, loadProject, send };
}
