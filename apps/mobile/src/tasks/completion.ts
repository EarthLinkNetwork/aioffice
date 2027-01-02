import type { Assigned } from './logic';

// 行ごとに一つだけ送信中にし、後続のタップは最後の状態にまとめる。
export function completionQueue(write: (id:string,status:string,version:string)=>void) {
  const pending = new Map<string,{target:string;sent:string}>();
  const previous = new Map<string,string>();
  return {
    status: (row:Assigned) => pending.get(row.id)?.target ?? row.status,
    busy: (id:string) => pending.has(id),
    reject: (id:string) => pending.delete(id),
    clear() { pending.clear(); previous.clear(); },
    tap(row:Assigned) {
      if (!row.canToggle || !row.updatedAt || row.ai) return;
      const active = pending.get(row.id);
      const current = active?.target ?? row.status;
      if (current !== 'done') previous.set(row.id,current);
      const target = current === 'done' ? previous.get(row.id) ?? 'todo' : 'done';
      if (active) { active.target = target; return; }
      pending.set(row.id,{sent:target,target});
      write(row.id,target,row.updatedAt);
    },
    confirm(row:Assigned) {
      const active = pending.get(row.id);
      if (!active) return;
      if (row.status !== active.sent || !row.canToggle || !row.updatedAt || row.ai) {
        pending.delete(row.id);
        return false;
      }
      if (active.target === row.status) pending.delete(row.id);
      else {
        active.sent = active.target;
        write(row.id,active.target,row.updatedAt);
      }
      return true;
    },
  };
}
