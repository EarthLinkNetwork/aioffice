import {test} from 'node:test';
import assert from 'node:assert/strict';
import {judgeCard} from '../plugins/card-judge.mjs';
import {viewOf} from '../plugins/mobile/src/judge-view.mjs';

const title='今回の個別契約をどの方針で進めますか？';
const options=[
 {id:'proceed',label:'今回の条件で合意する方針（推奨）',description:'担当が今回の本文への実行承認を提示します。承認後に合意します。'},
 {id:'change',label:'条件を変更する',description:'修正案を作ります。'}
];
const card={title,question:{},options,actions:options,summary:'今回の契約書と前回の契約書を比較しました。金額と期間は同じです。'};
const blocked=(card,kind='interaction')=>judgeCard(viewOf({kind,card,ask:card.title})).fails.some(f=>f.detail.includes('合意方針'));
test('契約の合意方針を先に聞き実行承認を後出しする単問を差し戻す',()=>assert.equal(blocked(card),true));
test('連問の途中でも同じ合意を二度聞かない',()=>assert.equal(blocked({title:'手続き',questions:[{text:'受取方法',options:[]},{text:title,options}]}),true));
test('正式承認、条件交渉、閲覧だけの別判断は妨げない',()=>{
 assert.equal(blocked(card,'approval'),false);
 assert.equal(blocked({...card,options:[options[1]]}),false);
 assert.equal(blocked({...card,options:[{id:'proceed',label:'契約書を取得する'}]}),false);
});

import {interactionToCard} from '../plugins/mobile/src/cards.mjs';
const actual=(kind,payload)=>{
 const i={id:'test',title,kind,payload};
 return blocked(interactionToCard(i));
};
const helpText=options[0].description;
test('実際の単問の補足に後続の実行承認を書いた時も差し戻す',()=>{
 const q={selectionMode:'single',id:'policy',prompt:title,helpText,options:[{...options[0],description:'この本文のまま締結の準備を進めます。'},options[1]]};
 assert.equal(actual('ask_user_questions',{questions:[q]}),true);
});
test('確認形式で同じ合意を二度求めない',()=>{
 assert.equal(actual('request_confirmation',{prompt:title,acceptLabel:'今回の条件で合意する',detailsMarkdown:helpText}),true);
});
test('価格交渉への同意と交渉文の送信承認は異なる',()=>{
 const q={selectionMode:'single',id:'price',prompt:title,helpText:'契約金額は未確定です。交渉の希望を伺います。',options:[{id:'open',label:'価格交渉の開始に同意する',description:'先方に送る交渉文を作成し、送信は別途承認を取ります。'},options[1]]};
 assert.equal(actual('ask_user_questions',{questions:[q]}),false);
});
test('問いに合意、選択肢には「はい」とだけ書いた場合も対象',()=>{
 const q={selectionMode:'single',id:'choice',prompt:'確定本文に合意する方針で進めますか？',helpText,options:[{id:'go',label:'はい、進める'},options[1]]};
 const i={kind:'ask_user_questions',id:'one',title,payload:{questions:[q]}};
 const view=viewOf({kind:'interaction',card:interactionToCard(i),ask:q.prompt});
 assert.equal(judgeCard(view).fails.some(f=>f.detail.includes('合意方針')),true);
});
test('閲覧規約と個別契約の合意は別',()=>{
 const prompt='契約書の閲覧規約に同意することを許可しますか？';
 const i={id:'view',kind:'request_confirmation',payload:{prompt,acceptLabel:'閲覧に同意する',rejectLabel:'見送る',detailsMarkdown:'契約への合意は別途正式承認を取ります。'}};
 assert.equal(blocked(interactionToCard(i)),false);
});
test('連問の共通補足と合意の選択肢を照合する',()=>{
 const opts=[{id:'yes',label:'今回の条件で合意する方針'},options[1]];
 assert.equal(blocked({title,questions:[{text:'手順',help:helpText,options:[]},{text:title,options:opts}]}),true);
});
test('質問文の別案に再交渉とあっても、合意の選択肢を検査する',()=>{
 assert.equal(blocked({...card,title:'今回の個別契約はこのまま合意する方針ですか、それとも再交渉を希望しますか？'}),true);
});
