// 資料をタスクに結ぶ行（親タスクID：…）を、PC の会話では隠し、スマホアプリの読み方（desk.ts）では読める。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { shownBody } from '../plugins/board/src/case-lib.mjs';
import { brief, parentOf } from '../apps/mobile/src/chat/desk.ts';

const ID = '4b31b1ec24a6b89cffec3e09b36bc841';
const BODY = `# 会場の比べ\n- [ ] 広さ\n- [ ] 料金\n駅から近い順に並べました。\n親タスクID：${ID}`;

test('担当の返信では結ぶ行だけを隠し、ほかの文はそのまま出す', () => {
  const agent = body => shownBody({ who: 'agent', body });
  assert.equal(agent(BODY), '# 会場の比べ\n- [ ] 広さ\n- [ ] 料金\n駅から近い順に並べました。');
  assert.equal(agent(`前\n親タスクID: ${ID}\n後`), '前\n後');
  assert.equal(agent('親タスクID：の書き方を説明します'), '親タスクID：の書き方を説明します'); // 行の形でない文は残す
  assert.equal(agent(`親タスクID：${ID}`), `親タスクID：${ID}`); // その行だけの返信は空の吹き出しにしない
  assert.equal(shownBody({ who: 'me', body: BODY }), BODY); // 人の書いた文は変えない
  assert.equal(shownBody({ who: 'agent', raw: true, body: BODY }), BODY);
});

test('同じ返信を、アプリの読み方が資料としてそのタスクに結ぶ', () => {
  const m = { id: 'm', role: 'agent', text: BODY, at: '' };
  assert.equal(brief(m).material, true);
  assert.equal(parentOf(m, [{ id: ID, kind: 'task', archived: false }])?.id, ID);
  assert.equal(parentOf(m, [{ id: 'other', kind: 'task', archived: false }]), undefined);
});

// 会社の repo の中だけ: 秘書の決まりに書いた形が、画面の読み方と同じ
const kit = new URL('../../kit/agents/secretary.md', import.meta.url);
test('秘書の決まりに書いた結ぶ行の形が、画面の読み方と同じ', { skip: !existsSync(kit) }, () => {
  const sample = /`(親タスクID：)<そのタスクの id>`/.exec(readFileSync(kit, 'utf8'));
  assert.ok(sample, '秘書の決まりに結ぶ行の書き方がある');
  assert.equal(parentOf({ id: 'm', role: 'agent', text: `# 題\n${sample[1]}${ID}`, at: '' }, [{ id: ID, kind: 'task', archived: false }])?.id, ID);
});
