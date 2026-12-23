import {createContext,useContext} from 'react';
import type {TItem} from './logic';
import {receipt} from './receipt';
import type {Card} from '../card';
import type {ResolvedCard} from '../notify/client';

export const Receipts=createContext<{
  read:(x:TItem)=>ReturnType<typeof receipt>;
  cardFor:(x:TItem)=>Card|null;
  history:ResolvedCard[];
  refresh:()=>void;
}>({read:()=>null,refresh:()=>{},cardFor:()=>null,history:[]});
export const useReceipts=()=>useContext(Receipts);
