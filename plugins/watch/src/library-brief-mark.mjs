// 図書室の添え書きの印（課題の本文の <!-- library-brief:begin … --> 〜 <!-- library-brief:end -->）を見つける・除く・過去の近い判断の 1 行。import の無い小さな部品
export const BEGIN = '<!-- library-brief:begin';
export const END = '<!-- library-brief:end -->';
// 印は行頭だけを見る（引用や枠の中の写しを「添え済み」と見なさない・設計の見直し 2）
const BEGIN_LINE_RE = /^<!-- library-brief:begin\b/m;
// 節の形は「## 図書室から…」の見出し → begin の印 → 中身 → end の印（見出しを先に置くのは、前の節（返信の案など）に印の行を混ぜないため）
const BLOCK_LINE_RE = /^(?:## 図書室から[^\n]*\n)?<!-- library-brief:begin\b[^\n]*\n[\s\S]*?^<!-- library-brief:end -->[^\n]*(?:\n|$)/gm;
// 取り込み・受け渡し係の引用の前は、行頭でなくても塊ごと消す（添え書きが図書室に戻る「こだま」を作らない）
const BLOCK_ANY_RE = /(?:## 図書室から[^\n]*\n(?:[> ]*))?<!-- library-brief:begin\b[\s\S]*?<!-- library-brief:end -->/g;
export const hasBrief = desc => BEGIN_LINE_RE.test(String(desc ?? ''));
export const countBriefs = desc => (String(desc ?? '').match(/^<!-- library-brief:begin\b/gm) || []).length;
export const stripBrief = desc => String(desc ?? '').replace(BLOCK_LINE_RE, '');
export const stripBriefAll = text => String(text ?? '').replace(BLOCK_ANY_RE, '');

// 画面の 1 行（受信箱の facts・Slack の要対応ボード）。「承認・却下・選んだもの」は断片の本文の「結果:」「選んだもの:」から
const outcomeOf = h => { const m = /(?:結果|選んだもの)\s*[:：]\s*([^\s・。]{1,20})/.exec(h.snippet || ''); return m ? m[1] : null; };
export const precedentFacts = (entry, n = 3) => (entry?.hits || []).slice(0, n).map(h => `過去の近い判断（図書室・参考）: ${h.kind === 'rule' ? '⚖️ ' : ''}${h.title}（${[h.date, outcomeOf(h)].filter(Boolean).join('・') || '日付なし'}）`);
export const precedentLine = entry => { const hs = entry?.hits || []; return hs.length ? `📚 近い判断: ${[...hs[0].title].slice(0, 30).join('')}${hs.length > 1 ? ` ほか ${hs.length - 1}` : ''}` : null; };
