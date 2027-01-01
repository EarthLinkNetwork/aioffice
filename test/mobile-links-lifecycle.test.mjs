import test from 'node:test';
import assert from 'node:assert/strict';
import { mdInline } from '../apps/mobile/src/chat/md.ts';

const raw='https://docs.example.org/a_(b)/x?sig=a%2Bb+c==&q=123#page=3';
test('会話で Slack 形式と括弧入りの URL を途中で切らずに扱う',()=>{
  const parts=mdInline('確認（<'+raw+'|資料>）と http://example.org/b。');
  assert.deepEqual(parts.filter(x=>x.t==='link').map(x=>[x.v,x.url]),[['資料',raw],['http://example.org/b','http://example.org/b']]);
});

import { displayParts, webTarget, namesForText, linkNames } from '../apps/mobile/src/links.ts';
test('長いURLは表示だけを短くし、7件の表示・再読込・原文確認で対象が変わらない',()=>{
  const urls = Array.from({length:7},(_,i)=>raw+i);
  const text = urls.join('。')+'。';
  const parts = displayParts(text);
  const links=parts.filter(x=>x.t==='link');
  assert.equal(new Set(links.map(x=>x.v)).size,7);
  assert.deepEqual(links.map(x=>x.url),urls);
  assert.deepEqual(links.map(x=>x.v),urls.map((url,i)=>new URL(url).hostname+' '+(i+1)+' ↗'));
  assert.deepEqual(displayParts(JSON.parse(JSON.stringify(text))),parts);
  assert.equal(displayParts(text,undefined,true).map(x=>x.v).join(''),text);
});
test('送信前の全文とMarkdown原文は省略しない。ラベルだけでホストを隠さない',()=>{
  const original='[確認]('+raw+') と <'+raw+'|請求書>';
  assert.equal(displayParts(original,undefined,true).map(x=>x.v).join(''),original);
  assert.equal(displayParts(original).map(x=>x.v).join(''),'確認（docs.example.org） ↗ と 請求書（docs.example.org） ↗');
  assert.equal(mdInline(original,true)[0].url,raw);
  assert.equal(displayParts('http://example.org/a')[0].v,'http://example.org ↗');
});
test('所属する課題のページを起点に相対リンクを解決し、別会社や未知の行き先を推測しない',()=>{
  const base='https://work.example.org/A/issues/A-1';
  const path='/api/attachments/ab-cd/content?x=2#top';
  assert.equal(displayParts('[資料]('+path+')',base)[0].url,'https://work.example.org'+path);
  assert.equal(displayParts('/A/issues/123',base)[0].url,'https://work.example.org/A/issues/123');
  assert.equal(displayParts(path)[0].t,'text');
  for (const bad of ['/B/issues/9','/A/../B/issues/9','/A/%2e%2E/B','//bad.example','/anything','file:///a','javascript:alert(1)','https://good.example@bad.example','https://bad.example/\\x','https://','https://host\n.test'])
    assert.equal(webTarget(bad,base),undefined,bad);
});
test('コード・強調、隣接する日本語の句読点、SlackとMarkdownを混ぜてもURLを壊さない',()=>{
  const list=displayParts('（'+raw+'）、[資料]('+raw+')。<'+raw+'|次>');
  assert.deepEqual(list.filter(x=>x.t==='link').map(x=>x.url),[raw,raw,raw]);
  assert.equal(list.map(x=>x.t==='text'?x.v:'').join(''),'（）、。');
  assert.equal(mdInline('**重要** `記録` '+raw,true).at(-1).url,raw);
  assert.equal(displayParts('https://example.org/abc…')[0].t,'text');
});
test('Markdownの強調内のURLは強調記号を含めない',()=>{
  assert.equal(mdInline('**'+raw+'**',true).find(p=>p.t==='link').url,raw);
  assert.equal(mdInline('**'+raw+'**',true).length,1);
});
test('別の箇条書きと資料ボタンも、同名の行き先を区別する',()=>{
  const a = '[資料]('+raw+')', b = '[資料]('+raw+'x)';
  const names = namesForText('- '+a+'\n- '+b);
  const buttons = linkNames([{label:'資料',url:raw},{label:'資料',url:raw+'x'}]);
  assert.equal(mdInline(a,true,undefined,names)[0].v,buttons(raw,'資料'));
  assert.equal(mdInline(b,true,undefined,names)[0].v,buttons(raw+'x','資料'));
  assert.notEqual(buttons(raw,'資料'),buttons(raw+'x','資料'));
});
test('強調部分の末尾がURLでも記号をアドレスに含めない',()=>{
  const body = '**資料 '+raw+'**。';
  assert.equal(mdInline(body,true).find(x=>x.t==='link').url,raw);
  assert.equal(displayParts(body,undefined,true).map(x=>x.v).join(''),body);
});
test('異なる節の本文と専用ボタン、見出し付き段落で同じ表示名を区別して全文を保つ',()=>{
  const section = {text:'[資料]('+raw+')',url:{label:'資料',href:raw+'x'}};
  const another = {text:'[資料]('+raw+'y)'};
  const names = namesForText([section.text,another.text].join('\n'),undefined,[{label:section.url.label,url:section.url.href}]);
  const titles = [section,another].map(x=>displayParts(x.text,undefined,false,names)[0].v);
  assert.equal(new Set([...titles,names(section.url.href,'資料')]).size,3);
  assert.match(names(section.url.href,'資料'),/3 ↗$/);
  const withHeading = '判断基準　'+section.text;
  assert.equal(displayParts(withHeading).map(x=>x.source??x.v).join(''),withHeading);
});
