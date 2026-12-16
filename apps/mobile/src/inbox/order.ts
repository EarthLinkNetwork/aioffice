// 受信箱の絞り込みと並び（TestFlight の指摘 F3）。RN に依らない部分。
// - 出どころで絞る: すべて・秘書・開発（外の仕組みの質問）・報告。並びの既定は 秘書 → 開発 → 報告（同じ出どころの中はサーバーの並び）
// - 種類で絞る: 急ぎだけ・返信だけ（もう一度押すと外れる）。出どころの絞り込みと重ねられる
// - 急ぎの物は、どの絞り込みでも必ず出す（一番上に）。急ぎで絞っても、出どころで絞っても見逃さない
import { ORIGINS, isUrgent, originOf, type Card, type CardOrigin } from '../card.ts';

export type OriginSeg = 'all' | CardOrigin;
export type KindSeg = 'all' | 'urgent' | 'mail';

export const ORIGIN_SEGS: { key: OriginSeg; label: string }[] = [{ key: 'all', label: 'すべて' }, ...ORIGINS];
export const KIND_SEGS: { key: Exclude<KindSeg, 'all'>; label: string }[] = [
  { key: 'urgent', label: '急ぎだけ' },
  { key: 'mail', label: '返信だけ' },
];
// 種類の絞り込みは押すと付き、もう一度押すと外れる
export const toggleKind = (cur: KindSeg, k: Exclude<KindSeg, 'all'>): KindSeg => (cur === k ? 'all' : k);

const rank = (o: CardOrigin) => ORIGINS.findIndex(x => x.key === o);
const inKind = (c: Card, k: KindSeg, now: number) => (k === 'all' ? true : k === 'urgent' ? isUrgent(c, now) : c.risk === 'external-send');

// 出す行: 絞り込みに合う物と、急ぎの物（絞り込みに合わなくても）。急ぎ → 秘書 → 開発 → 報告、同じ所はサーバーの並び
export function inboxRows(cards: Card[], origin: OriginSeg, kind: KindSeg, now = Date.now()): Card[] {
  return cards
    .map((c, i) => ({ c, i, urgent: isUrgent(c, now), o: originOf(c) }))
    .filter(x => x.urgent || ((origin === 'all' || x.o === origin) && inKind(x.c, kind, now)))
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || rank(a.o) - rank(b.o) || a.i - b.i)
    .map(x => x.c);
}

// 出どころの札の数（その出どころのカードの数。急ぎも数える）
export const originCount = (cards: Card[], o: OriginSeg): number => (o === 'all' ? cards.length : cards.filter(c => originOf(c) === o).length);

// 絞り込みに合わないのに急ぎだから出している行か（行に「急ぎなので出しています」を添える）
export const shownBecauseUrgent = (c: Card, origin: OriginSeg, kind: KindSeg, now = Date.now()): boolean =>
  isUrgent(c, now) && !((origin === 'all' || originOf(c) === origin) && inKind(c, kind, now));
