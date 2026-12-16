// 試しの plugin の画面の文書（fake の notify と試験で使う見本）。本物は会社の plugin が notify に置く。
// 中身は備品の貸し出しの kanban（アプリの中核に無い画面を plugin で足せることの見本）。
export const SAMPLE_PLUGIN_KEY = 'sample.screen';
export type StockRow = { id: string; title: string; state: string; holder: string; tags: string[]; rowVersion: string };

export const SAMPLE_ROWS = (): StockRow[] => [
  { id: 's1', title: 'プロジェクター', state: 'free', holder: '', tags: ['会議室'], rowVersion: '1' },
  { id: 's2', title: 'ノート PC（予備）', state: 'lent', holder: '佐藤', tags: ['PC'], rowVersion: '1' },
  { id: 's3', title: 'カメラ', state: 'repair', holder: '', tags: ['撮影'], rowVersion: '1' },
  { id: 's4', title: 'マイク', state: 'free', holder: '', tags: ['撮影', '会議室'], rowVersion: '1' },
];

const STATES = [{ v: 'free', label: '空き' }, { v: 'lent', label: '貸し出し中' }, { v: 'repair', label: '修理中' }];

export const SAMPLE_SCREEN_DOC = (rows: StockRow[]) => ({
  minAppVersion: 1,
  tab: { label: '備品' },
  screens: [{ id: 'stock', title: '備品の貸し出し', components: [
    { type: 'kanban', groupBy: 'state', groupsFacet: 'st', rows, longPress: 'move',
      groups: STATES, card: { title: 'title', meta: ['holder'], tags: 'tags' },
      facets: [
        { id: 'st', label: '状態', mode: 'any', options: { kind: 'static', items: STATES.map(s => ({ ...s, pred: { op: 'eq', field: 'state', value: s.v } })) } },
        { id: 'tag', label: '置き場', mode: 'any', options: { kind: 'field', field: 'tags', op: 'includes' } },
      ] },
    { type: 'sheet', id: 'move', actionId: 'stock.move', risk: 'internal', field: 'state', title: '状態を変える（今は {current}）', currentNote: '今の状態', unchangedToast: '状態は変わっていません', options: STATES },
  ] }],
});
