import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {ownsPush} from '../apps/mobile/src/notify/push-logic.ts';
import {inboxScope} from '../apps/mobile/src/screens/lifecycle.ts';
import {visibleCards,entryFor} from '../apps/mobile/src/tasks/receipt.ts';
const require=createRequire(import.meta.url);
const config=require('../apps/mobile/app.json').expo;
const configure=require('../apps/mobile/app.config.js');
test('通常版のIDと通知を維持し、社内βは別アプリ・別スキーム・同じ会社・通知なし',()=>{
 const stable=configure({config});
 process.env.AIOFFICE_BETA_IOS='1';
 try {
  const beta=configure({config});
  assert.notEqual(beta.ios.bundleIdentifier,stable.ios.bundleIdentifier);
  assert.notEqual(beta.scheme,stable.scheme);
  assert.match(beta.name,/β/);
  assert.notEqual(beta.icon,stable.icon);
  assert.equal(beta.extra.previousNotifyBaseUrl,stable.extra.previousNotifyBaseUrl);
  assert.equal(beta.extra.testFlightInternalOnly,true);
  assert.equal(beta.ios.entitlements['aps-environment'],undefined);
  assert.equal(stable.ios.entitlements['aps-environment'],'production');
  assert.ok(!JSON.stringify(beta.plugins).includes('expo-notifications'));
 } finally {delete process.env.AIOFFICE_BETA_IOS}
});
test('回答済みの古い行を件数・一覧から除き、別の依頼や作業結果は残す',()=>{
 const task=id=>({id,work:{state:'review',cardId:id}});
 const a={bindingId:'o',id:'a',kind:'approval',requestVersion:'v',title:'申請',actions:[{id:'approve',label:'承認'}]};
 const b={...a,id:'b'}, c={...a,kind:'notice',id:'c'};
 const work=[task('a'),task('b'),task('missing')];
 const view=inboxScope(work,visibleCards([a,b,c],[{...entryFor(a,'approve'),state:'accepted'}]));
 assert.deepEqual(view.answers,[b]);
 assert.deepEqual(view.updates,[c]);
 assert.deepEqual(inboxScope(work,[]).answers,[]);
 const inbox=readFileSync(new URL('../apps/mobile/src/screens/Inbox.tsx',import.meta.url),'utf8');
 assert.doesNotMatch(inbox,/反映状況を見る/);
});
test('通知は通常版だけ。設定の欠落や誤配線でもβには登録しない',()=>{
 assert.equal(ownsPush('ios',config.ios.bundleIdentifier,false),true);
 assert.equal(ownsPush('ios',config.ios.bundleIdentifier+'.beta',false),false);
 assert.equal(ownsPush('ios',config.ios.bundleIdentifier,true),false);
 assert.equal(ownsPush('ios',null,false),false);
 assert.equal(ownsPush('android',config.android.package,false),true);
});
test('βの最終構成でも自動付与された通知権限を外す。他の権限は残す',()=>{
 const {withoutPush}=require('../apps/mobile/plugins/with-beta-notifications');
 assert.deepEqual(withoutPush({'aps-environment':'development',other:true}),{other:true});
});
