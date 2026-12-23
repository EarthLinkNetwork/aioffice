// 選択と確定を分離し、確定時に追加の確認や理由が必要か判定する。
// 理由が要る操作（断るなど）は理由の欄を出し、外への送信・お金・取り消せない件は確かめの画面を挟む。
import { commonActions, isCommonAction, isGuarded, type Card, type CardAction, type CardInput, type CardOption, type CardSection } from './card.ts';

export type ChoiceStep = 'send' | 'note' | 'confirm';

// 選択肢: 本体の選択肢（無ければ actions）。共通の操作（aio:）は混ぜない（別の並びに出す）
export const choiceOptions = (card: Card): CardOption[] =>
  card.options.length ? card.options : card.actions.filter(a => !isCommonAction(a.id)).map(a => ({ id: a.id, label: a.label }));

// 推奨の選択肢: plugin が primary を付けた物。無ければ、推奨の文と名前が同じ物。どれでもなければ null（推奨の文は別の欄に出す）
export function recommendedId(card: Card): string | null {
  const opts = choiceOptions(card);
  const rec = (card.recommendation || '').trim().replace(/^(推奨|AI の推奨)[:：]\s*/, '');
  return opts.find(o => o.style === 'primary')?.id ?? (rec ? opts.find(o => o.label.trim() === rec)?.id ?? null : null);
}
// 推奨の選択肢を一番上に（ほかはサーバーの並び）
export function orderedOptions(card: Card): CardOption[] {
  const opts = choiceOptions(card);
  const r = recommendedId(card);
  return r ? [...opts.filter(o => o.id === r), ...opts.filter(o => o.id !== r)] : opts;
}
export const DESCRIPTION_MAX = 80;
// 選択肢の下に出す一行: 選ぶとどうなるか（actions の description）。無ければ選択肢の note
export function optionDescription(card: Card, o: CardOption): string {
  const d = card.actions.find(a => a.id === o.id)?.description;
  const s = typeof d === 'string' ? d.trim().slice(0, DESCRIPTION_MAX) : '';
  return s || (o.note ?? '').trim();
}
// ボタンの名前: 推奨は先頭に「（推奨）」。名前の終わりに担当・見張りが付けた「（推奨）」があれば外して重ねない（12-10 の「（推奨）自分でやる（推奨）」）
const RECOMMENDED_TAIL = /\s*[（(](?:推奨|recommended)[）)]\s*$/i;
export const optionLabel = (o: CardOption, recommended: boolean): string => (recommended ? `（推奨）${o.label.replace(RECOMMENDED_TAIL, '')}` : o.label);
// 推奨の文を別の欄に出すか（推奨の選択肢が分からない時だけ。分かる時はボタンの「（推奨）」で足りる）
export const showRecommendationText = (card: Card): boolean => !!card.recommendation?.trim() && !recommendedId(card);

export function choiceStep(card: Card, optionId: string): ChoiceStep {
  const act = card.actions.find(a => a.id === optionId);
  if (act?.needsNote || act?.noteOptional) return 'note';
  if (optionId === 'aio:refresh') return 'send'; // 頼むだけで、件は決まらない
  return isGuarded(card) ? 'confirm' : 'send';
}

// 判断の画面の並び。何を聞いているか・選択肢・推奨を必ず出し、選択肢が 0 個の「押すと決まります」の空の枠は出さない。
// opts: 押すと決まる選択肢。textAnswer: 選択肢が 0 個の時に、文で答える口として前に出す操作（理由を書く共通の操作「どれでもない」など）。
// common: 「選択肢のどれでもない時」の並びに出す共通の操作（textAnswer に使ったものは除く）
export type ChoiceLayout = { opts: CardOption[]; textAnswer: CardAction | null; common: CardAction[] };
export function choiceLayout(card: Card): ChoiceLayout {
  const opts = orderedOptions(card);
  const common = commonActions(card);
  const textAnswer = opts.length ? null : common.find(a => a.needsNote) ?? null;
  return { opts, textAnswer, common: textAnswer ? common.filter(a => a.id !== textAnswer.id) : common };
}
// 文で答える欄の見出し
export const TEXT_ANSWER_TITLE = '文で答えてください';

// 入力欄の見出し: 必須なら「（必須）」。plugin が placeholder を付けた欄は、見出しが条件まで書いてある（「<選択肢>を選ぶ時だけ: …」）のでそのまま。
// 付いていない古い形の欄だけ「（書かなくてよい）」を足す
export const inputTitle = (i: CardInput): string => (i.required ? `${i.label}（必須）` : i.placeholder || i.label.endsWith('（任意）') ? i.label : `${i.label}（書かなくてよい）`);
// 入力欄の placeholder: 欄ごとの「何を書くか」。無い古い形の欄だけ、これまでの「担当への一言」
export const inputPlaceholder = (i: CardInput): string => `${i.placeholder?.trim() || '担当への一言'}`;
// 押すボタンより上に出す節（前提）: 問い・詳細・選択肢の説明（kind: body）。送る本文（outgoing）・元の文（original）・項目（field）など
// 長くなりうる節はボタンの下に出す（ボタンを画面の外へ押し下げない）。注意（caution）は別に一番上に出す
export const isPremiseSection = (s: CardSection): boolean => s.kind === 'body';
export const isAfterSection = (s: CardSection): boolean => s.kind !== 'caution' && !isPremiseSection(s);
// 理由のシートで、理由が空でも送れるか（needsNote があれば必須を優先する）
export const noteOptional = (card: Card, optionId: string): boolean => {
  const act = card.actions.find(a => a.id === optionId);
  return !!act?.noteOptional && !act.needsNote;
};

export function selectedChoice(options: CardOption[], picked: CardOption | null) {
  return options.find(o=>o.id===picked?.id && o.label===picked.label && o.note===picked.note);
}
