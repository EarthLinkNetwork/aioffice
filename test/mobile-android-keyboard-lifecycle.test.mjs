import {test} from 'node:test';
import assert from 'node:assert/strict';
import {coveredHeight} from '../apps/mobile/src/screens/coveredHeight.ts';

test('キーボードが回答画面に重なる分だけ避け、端末がすでに縮めた高さや下のタブを二度引かない',()=>{
 assert.equal(coveredHeight(90,600,480),210);
 assert.equal(coveredHeight(90,390,480),0);
 assert.equal(coveredHeight(90,340,480),0);
 assert.equal(coveredHeight(90,600,undefined),0);
 assert.equal(coveredHeight(90,600,0),0);
 assert.equal(coveredHeight(90,600,NaN),0);
});
