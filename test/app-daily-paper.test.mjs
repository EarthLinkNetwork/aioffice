import { test } from 'node:test';
import assert from 'node:assert/strict';
import { editionDate, splitTask, makePaper, filterTasks } from '../apps/mobile/src/chat/paper.ts';

const issue = {
  edition: '2026-12-23', events: ['会議・変更', '発表'],
  news: ['取り込み途中です。未確認のメールがあります。', '第一報', '続報', '第三報'],
  today: ['新規（あと 6 日）', '通常', '返信（期限きょう）', '発注（期限 3/22）',
    '連絡（期限 12/17 を過ぎた）（12/9 の号から）', '連絡（12/9 の号から）'],
};
test('記事と収集状態は別々。新着と会社の各記事を順序通り省略せずに渡す', () => {
  const p = makePaper(issue);
  assert.equal(p.notice, issue.news[0]);
  assert.deepEqual(p.news, issue.news.slice(1));
  assert.deepEqual(p.events, issue.events);
  assert.equal(p.dated, 4);
  assert.equal(p.fresh.length, 4);
  assert.equal(p.carried.length, 2);
  assert.equal(issue.news.length, 4);
});
test('配信の末尾にある期限と元の号だけを分け、本文の括弧・重複タイトルを保持', () => {
  const p = makePaper(issue);
  assert.deepEqual(p.carried[0], { title: '連絡', source: '12/9', kind: 'late', due: '12/17 期限超過' });
  assert.deepEqual(p.carried[1], { title: '連絡', source: '12/9', kind: 'none', due: '期限なし' });
  assert.deepEqual(p.fresh.map(x => x.due), ['あと 6 日','期限なし','今日まで','期限 3/22']);
  for (const title of ['予定（期限 3/22）を確認', '（期限きょう）', '通知（旧号から）', '依頼（12/1 の号から）見送り', '連絡（期限 20/99）']) {
    assert.equal(splitTask(title).title, title);
  }
  assert.equal(splitTask('確認（担当）（あと 2 日）（1/1 の号から）').title, '確認（担当）');
});
test('期限ありは超過・当日も含む。号ごとに絞り、全件に戻せる', () => {
  const p = makePaper(issue);
  assert.equal(filterTasks(p.fresh, 'today')[0].index, 2);
  assert.deepEqual(['all','late','today','dated'].map(k => filterTasks(p.fresh,k).length),[4,0,1,3]);
  assert.deepEqual(['all','late','today','dated'].map(k => filterTasks(p.carried,k).length),[2,1,0,1]);
});
test('未取得の案内だけの号と、長い70件の号、翌日の号名', () => {
  const empty = makePaper({ ...issue, news: issue.news.slice(0,1), today: [], events: [] });
  assert.deepEqual([empty.dated,empty.news.length,empty.fresh.length,empty.carried.length],[0,0,0,0]);
  const p = makePaper({ ...issue, news: ['取り込み途中の案件'], today: [...Array(10).fill('新'.repeat(140)), ...Array(60).fill('前（12/9 の号から）')] });
  assert.deepEqual([p.fresh.length,p.carried.length,p.news.length],[10,60,1]);
  assert.equal(p.fresh[0].title.length,140);
  assert.equal(editionDate('2026-12-23'),'2026年12月23日（水）');
  assert.equal(editionDate('2026-12-24'),'2026年12月24日（木）');
  assert.equal(editionDate('12/23'),'12/23');
  assert.equal(editionDate('2026-02-30'),'2026-02-30');
});

test('会社をまだつないでいない時も日刊から設定を開ける', async () => {
  const { readFileSync } = await import('node:fs');
  const app = readFileSync(new URL('../apps/mobile/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /route.name === 'daily' && !officeId \? \[gear\]/);
  assert.match(app, /<Daily [^>]*onSettings=\{gear.onPress\}/);
});

test('文字サイズの変更時は紙面とタブの古い行高を破棄する。読み取り側は繋ぎ直さない', async () => {
  const { readFileSync } = await import('node:fs');
  const view = file => readFileSync(new URL('../apps/mobile/src/' + file, import.meta.url), 'utf8');
  const paper = view('screens/Daily.tsx');
  assert.match(paper.slice(paper.indexOf('function Paper(')), /<View key=\{fontScale\}/);
  assert.match(view('ui.tsx').split('function TabBar(')[1], /<View key=\{fontScale\}/);
  assert.match(paper, /<Paper key=\{state.edition\?\.edition\}/);
});
