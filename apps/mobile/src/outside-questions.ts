// 外の質問（plugin の outside-questions.mjs が作る card・別の plugin が出した質問）の決め事（RN に依らない部分）。
// - 1 問: 今の判断カード（選択肢・その他（文字）・後で）で答える
// - 2〜4 問（card.questions）: 1 問 1 画面で選び、全部そろえて「答えを送る」で 1 回送る（inputs の sel:<問いの id>・free:<問いの id>）
//   課題の質問（ask_user_questions）の問いが 2 つ以上・複数を選ぶ形も、plugin の cards.mjs が同じ形（card.questions と同じ送る操作）で送る
// - 答えたら、受信箱の次の質問の card へ進む
// - 通知からは答えない: 通知を押したら card を開き、今の選択肢を見て選ぶ（通知の文は表示した時の版で、card の選択肢がその後に変わることがあるため）
import type { Card, CardQuestion } from './card.ts';

export const ANSWERS_ACTION = 'oq:answers';
export const SEL_PREFIX = 'sel:';
export const FREE_PREFIX = 'free:';

// 外の質問の card（card の id は `interaction:<会社>:oq.<hash>`）
export const isOutsideCard = (c: Pick<Card, 'id' | 'kind'>): boolean => c.kind === 'interaction' && /:oq\.[0-9a-f]+$/.test(c.id);

// 答えた後に開く次の質問（受信箱の並びの順に、答えた card と違う外の質問の最初の 1 枚）。無ければ null（受信箱に戻る）
export const nextOutsideCard = (cards: Card[], doneId: string): Card | null => cards.find(c => c.id !== doneId && isOutsideCard(c)) ?? null;

// 問いごとの選んだ物と書いた文
export type Pick1 = { sel: string[]; free: string };
export type Picks = Record<string, Pick1>;
const emptyPick: Pick1 = { sel: [], free: '' };
export const pickOf = (picks: Picks, q: CardQuestion): Pick1 => picks[q.id] ?? emptyPick;

// 選択肢を押した時: 1 つを選ぶ問いは入れ替え、複数を選べる問いは足し引きする
// 書く欄が選択肢の 1 つの問い（freeIsChoice・1 つを選ぶ）では、選択肢を選ぶと書いた文を消し、文を書くと選んだ物を外す（両方は送れない）
const exclusive = (q: CardQuestion) => !!q.freeIsChoice && !q.multiSelect;
export function toggle(picks: Picks, q: CardQuestion, optionId: string): Picks {
  const cur = pickOf(picks, q);
  const sel = q.multiSelect ? (cur.sel.includes(optionId) ? cur.sel.filter(x => x !== optionId) : [...cur.sel, optionId]) : cur.sel[0] === optionId ? [] : [optionId];
  return { ...picks, [q.id]: { ...cur, sel, free: exclusive(q) && sel.length ? '' : cur.free } };
}
export const setFree = (picks: Picks, q: CardQuestion, text: string): Picks => {
  const cur = pickOf(picks, q);
  return { ...picks, [q.id]: { ...cur, sel: exclusive(q) && text.trim() ? [] : cur.sel, free: q.allowFreeText ? text : '' } };
};

// 答えのそろった問い（選んだ物か、書いてよい問いの文がある）
export const answered = (picks: Picks, q: CardQuestion): boolean => { const p = pickOf(picks, q); return p.sel.length > 0 || (q.allowFreeText && !!p.free.trim()); };
// まだの問いの番号（0 から）。全部そろえば空
export const missingOf = (qs: CardQuestion[], picks: Picks): number[] => qs.flatMap((q, i) => (answered(picks, q) ? [] : [i]));

// 送る値（通知 API の inputs は文字列だけ・5000 字まで）
export function answerInputs(qs: CardQuestion[], picks: Picks): Record<string, string> {
  const out: Record<string, string> = {};
  for (const q of qs) {
    const p = pickOf(picks, q);
    out[SEL_PREFIX + q.id] = JSON.stringify(p.sel.filter(id => q.options.some(o => o.id === id)));
    if (q.allowFreeText && p.free.trim()) out[FREE_PREFIX + q.id] = p.free.trim().slice(0, 5000);
  }
  return out;
}
