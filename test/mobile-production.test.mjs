import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHttpClient} from '../apps/mobile/src/notify/http.ts';

const {extra, ios, android, version} = JSON.parse(readFileSync(new URL('../apps/mobile/app.json', import.meta.url))).expo;
const connection = () => import('../apps/mobile/src/notify/connection.ts');
const oldKey = 'aioffice.appToken';
function device(old) {
  const values = new Map(old ? [[oldKey, old]] : []);
  return {
    values,
    getItemAsync: async k => values.get(k) ?? null,
    setItemAsync: async (k,v) => { values.set(k,v); },
    deleteItemAsync: async k => { values.delete(k); },
  };
}

test('一般版の新規利用は本番。旧版とは別の保存先を使う', async () => {
  assert.equal(new URL(extra.notifyBaseUrl).protocol, "https:");
  assert.notEqual(extra.notifyBaseUrl,extra.previousNotifyBaseUrl);
  assert.equal(version,'1.1.34');
  assert.equal(ios.buildNumber, '56');
  assert.equal(android.versionCode,1001034);
  const {resolveConnection} = await connection();
  const storage=device();
  const prod=await resolveConnection(extra,storage);
  assert.equal(prod.baseUrl,extra.notifyBaseUrl);
  await prod.store.set('new');
  assert.equal(storage.values.has(oldKey),false);
  storage.values.set(oldKey,'stale');
  const again=await resolveConnection(extra,storage);
  assert.equal(await again.store.get(),'new');
  await again.store.clear();
  assert.equal((await resolveConnection(extra,storage)).previous,false);
});

test('旧版から更新すると、以前の本人確認は元の宛先に限り、障害後も維持する',async()=>{
  const {resolveConnection}=await connection();
  const storage=device('old');
  const dest=await resolveConnection(extra,storage);
  assert.equal(dest.previous,true);
  const calls=[];
  const client=createHttpClient({...dest,fetch:async(url,options)=>{
    calls.push([new URL(url).origin,options.headers.authorization??options.headers.Authorization]);
    throw Error('offline');
  }});
  await assert.rejects(client.me({signal:new AbortController().signal}));
  assert.deepEqual(calls,[[extra.previousNotifyBaseUrl,'Bearer old']]);
  assert.equal((await resolveConnection(extra,storage)).previous,true);
  await assert.rejects(dest.store.set('other'));
  assert.equal(await dest.store.get(),'old');
  await dest.store.clear();
  assert.equal((await resolveConnection(extra,storage)).baseUrl,extra.notifyBaseUrl);
});

test('旧セッションの期限切れで本番へ。読み込み失敗なら別の接続に進まない', async()=>{
  const {resolveConnection}=await connection();
  const storage=device('old');
  const dest=await resolveConnection(extra,storage);
  const client=createHttpClient({...dest,fetch:async()=>({status:401,json:async()=>({})})});
  assert.equal(await client.me({signal:new AbortController().signal}),null);
  const current=await resolveConnection(extra,storage);
  assert.equal(current.previous,false);
  assert.equal(await current.store.get(),null);
  await assert.rejects(resolveConnection(extra,{...storage,getItemAsync:async()=>{throw Error('locked')}}));
  for(const bad of ['http://example.org',extra.notifyBaseUrl,'']) {
    await assert.rejects(resolveConnection({...extra,previousNotifyBaseUrl:bad},device('old')));
  }
});

test('現在の連携一覧にある通常の承認通知は開ける。古い通知は開かない',async()=>{
  const {canOpenNotification}=await connection();
  const offices=[{id:'a',canView:true},{id:'b',canView:false}];
  assert.equal(canOpenNotification(offices,'a'),true);
  assert.equal(canOpenNotification(offices,'b'),true);
  assert.equal(canOpenNotification(offices,'old'),false);
});

test('起動時のQRは、サインアウトや認証切れで画面を作り直しても再利用しない', async()=>{
  const {oncePerLaunch}=await connection();
  for (const reason of ['signOut','expired']) {
    const initial=oncePerLaunch(async()=>reason);
    const old=initial();
    assert.equal(await initial(),null);
    assert.equal(await old,reason);
    assert.equal(await initial(),null);
  }
});

test('再ログイン後に以前の401が届いても新しいサインインを取り消さない',async()=>{
  const {resolveConnection}=await connection();
  const storage=device();
  const first=await resolveConnection(extra,storage);
  await first.store.set('one');
  const start=Promise.withResolvers(),reply=Promise.withResolvers();
  const client=createHttpClient({...first,fetch:async()=>{start.resolve();return reply.promise;}});
  let signals=0;
  client.onUnauthorized(()=>{signals++});
  const pending=client.listBindings();
  await start.promise;
  await first.store.clear();
  const second=await resolveConnection(extra,storage);
  await second.store.set('two');
  reply.resolve({status:401,json:async()=>({})});
  await assert.rejects(pending);
  assert.equal(await second.store.get(),'two');
  assert.equal(signals,0);
});

test('内部配布は既存の保存先で継続・再ログインでき、一般版の認証情報に触れない', async () => {
  const {resolveConnection}=await connection();
  const storage=device('current');
  const config={...extra, testFlightInternalOnly:true};
  const initial=await resolveConnection(config,storage);
  assert.equal(initial.baseUrl,extra.previousNotifyBaseUrl);
  assert.equal(initial.previous,false);
  assert.equal(await initial.store.get(),'current');
  await initial.store.set('updated');
  assert.equal(storage.values.get(oldKey),'updated');
  assert.equal(storage.values.has('aioffice.productionSelected'),false);
  const clean=device();
  const again=await resolveConnection(config,clean);
  assert.equal(again.baseUrl,extra.previousNotifyBaseUrl);
  await again.store.set('signed-in');
  assert.equal(clean.values.get(oldKey),'signed-in');
});

test('AI Agent へ改名しても既存インストールとログインの戻り先を維持する', () => {
  const {expo} = JSON.parse(readFileSync(new URL('../apps/mobile/app.json', import.meta.url)));
  assert.equal(expo.name, 'AI Agent');
  assert.equal(expo.ios.infoPlist.CFBundleDisplayName ?? expo.name, 'AI Agent');
  assert.equal(expo.ios.bundleIdentifier, 'jp.ne.eln.aioffice');
  assert.equal(expo.android.package, 'jp.ne.eln.aioffice');
  assert.equal(expo.scheme, 'aioffice');
  assert.equal(expo.slug, 'aioffice');
});
