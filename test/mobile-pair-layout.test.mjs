import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transformSync} from 'esbuild';

// 実際の画面と共通文字を展開して、端末の Text に届く合成後の値を検査する。
test('QR承認待ちの番号は先頭ゼロを保ち、本文用の行高で切れず小画面にも1行で収まる', async t => {
  const hooks = [];
  let index = 0;
  const jsx = (type, props) => ({type, props});
  const theme = {useColors: () => ({ink:'black'}), font:{}};
  const imports = {
    'react/jsx-runtime': {jsx, jsxs:jsx, Fragment:'Fragment'},
    'react-native': {Text:'Text', View:'View', ScrollView:'ScrollView', StyleSheet:{create:s=>s}},
    react: {useEffect(){}, createContext:v=>v, useContext:v=>v, useRef:v=>({current:v}),
      useState(v){ const i=index++; return [hooks[i] ??= v, next=>{hooks[i]=next;}]; }},
    'expo-camera': {useCameraPermissions:()=>[null,()=>{}]},
    './theme':theme, '../theme':theme, '../notify/bind-link':{},
    './InlineLinks':{useLinkedText:content=>({content})},
  };
  function load(name) {
    const file = new URL('../apps/mobile/src/'+name+'.tsx', import.meta.url);
    const {code} = transformSync(readFileSync(file,'utf8'),{loader:'tsx',format:'cjs',jsx:'automatic'});
    const mod = {exports:{}};
    new Function('module','require',code)(mod,id=>imports[id]);
    return mod.exports;
  }
  imports['../ui'] = load('ui');
  const {DevicePair} = load('screens/DevicePair');
  const comparison = '001289';
  const client = {pairDevice:async()=>({company:'Demo',comparison,check:async()=>null})};
  function render() {
    index=0;
    const tree=DevicePair({initial:'fixture',client,close(){},connected(){assert.fail('承認前');}});
    assert.equal(tree.type,'ScrollView');
    function walk(node) {
      if (Array.isArray(node)) return node.flatMap(walk);
      if (!node?.props) return [];
      if (node.type===imports['../ui'].T) return walk(node.type(node.props));
      return [node.props,...walk(node.props.children)];
    }
    return walk(tree);
  }
  t.mock.timers.enable({apis:['setTimeout']});
  await render().find(p=>p.label==='番号を表示する').onPress();
  const nodes=render();
  for(const text of [comparison,'パソコンで確認']) {
    const p=nodes.find(p=>p.children===text || (Array.isArray(p.children)&&p.children[0]===text));
    assert.ok(p,text);
    const style=Object.assign({},...[p.style].flat(Infinity));
    assert.ok(style.lineHeight==null || style.lineHeight>=style.fontSize*1.3,
      text+' fontSize='+style.fontSize+' lineHeight='+style.lineHeight);
    if(text===comparison){
      assert.equal(p.numberOfLines,1);
      assert.equal(p.adjustsFontSizeToFit,true);
      assert.equal(p.allowFontScaling===false,false);
    }
  }
});
