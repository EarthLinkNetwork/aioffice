import {KANBAN_COLUMNS,lockedStep,parentPending,type TItem,type Status} from './logic.ts';
import type {SendInput} from './useTasks';

export const laneGap=12;
type Card=TItem & {sent?:boolean};

export function edgeSpeed(x:number,width:number) {
  if (x<0 || x>width || width<=0) return 0;
  if (x<38) return -10;
  return x>width-38?10:0;
}
export function dropColumn(x:number,scroll:number,stride:number,width:number) {
  const at=x+scroll;
  if(x<0||x>=width||stride<=laneGap||at<0||at%stride>=stride-laneGap)return null;
  const index=Math.floor(at/stride);
  return index<KANBAN_COLUMNS.length?index:null;
}
export function movable(x:Card,tree:TItem[]) {
  return x.kind==='task' && x.can.status && !x.sent && !x.archived && x.status!=='cancelled'
    && !x.work && !x.handoff && !lockedStep(x,tree) && !parentPending(x,tree)
    && !tree.some(t=>t.parentId===x.id && !!t.work);
}
export function boardMove(start:Card,now:Card|undefined,to:Status,tree:TItem[]):SendInput|null {
  if(!now || now.id!==start.id || now.projectId!==start.projectId || now.status!==start.status
    || now.updatedAt!==start.updatedAt || !movable(now,tree) || !KANBAN_COLUMNS.includes(to)
    || now.status===to) return null;
  return {actionId:'patch',itemId:now.id,input:{status:to},patch:{status:to},rowVersion:now.updatedAt};
}
