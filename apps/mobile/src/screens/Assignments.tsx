import { useEffect, useState } from 'react';
import { Pressable, ScrollView, View, RefreshControl } from 'react-native';
import { T, Btn } from '../ui';
import { useColors } from '../theme';
import { Seg } from './Seg';
import { FChip } from './Board';
import type { AssignmentBoard, Assigned } from '../tasks/logic';

const labels: Record<string, string> = {
  todo: '未着手',
  backlog: '未着手',
  doing: '進行中',
  in_progress: '進行中',
  working: 'AI に依頼中',
  queued: '受付済み',
  review: '確認待ち',
  in_review: '確認待ち',
  waiting: '確認待ち',
  blocked: '保留',
  failed: '要確認',
  done: '完了',
};
export function Assignments({
  board, toggle, display,
  refresh,
  refreshing,
  add,
  advanced,
}: {
  board: AssignmentBoard;
  toggle: (row:Assigned)=>void;
  display: (row:Assigned)=>Assigned & {syncing:boolean};
  refresh: () => void;
  refreshing: boolean;
  add: () => void;
  advanced: () => void;
}) {
  const c = useColors();
  const [company, setCompany] = useState(board.current);
  const [scope, choose] = useState('company');
  const [filter, setFilter] = useState('list');
  const [clock, tick] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => tick(Date.now()), 10000);
    return () => clearInterval(id);
  }, []);
  const companies = board.companies.filter((x) => x.expires > clock);
  const here = companies.find((x) => x.id === company);
  const tag = (items: Assigned[], source: string) => items.map((item) => ({ ...display(item), source }));
  const personal = tag(board.personal, '個人');
  const all = [...companies.flatMap((x) => tag(x.items, x.name)), ...personal];
  const list = scope === 'personal' ? personal : scope === 'all' ? all : here ? tag(here.items, here.name) : [];
  const rows = list.filter((i) =>
    filter === 'list' || (filter === 'done' ? i.status === 'done' : i.status !== 'done' && (filter !== 'ai' || i.ai)),
  );
  const select = (s: string) => {
    choose(s);
    setFilter('list');
  };
  return (
    <ScrollView
      automaticallyAdjustKeyboardInsets
      contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 36, gap: 12 }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}
    >
      <ScrollView automaticallyAdjustKeyboardInsets horizontal contentContainerStyle={{ gap: 6 }}>
        {companies.map((x) => (
          <FChip
            key={x.id}
            label={x.name}
            on={scope === 'company' && company === x.id}
            onPress={() => {
              setCompany(x.id);
              select('company');
            }}
          />
        ))}
      </ScrollView>
      <Seg
        items={[
          ['company', 'この会社'],
          ['personal', '個人'],
          ['all', '自分のすべて'],
        ]}
        value={scope}
        onPick={select}
      />
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <T weight="bold" style={{ flex: 1, fontSize: 18 }}>
          {scope === 'company' ? here?.name || 'この会社' : scope === 'all' ? '自分のすべて' : '個人'}　{rows.length}件
        </T>
        <Btn small label="＋ 追加" onPress={add} />
      </View>
      <Seg
        items={[
          ['list', '一覧'],
          ['open', '未完了'],
          ['ai', 'AI に依頼中'],
          ['done', '完了'],
        ]}
        value={filter}
        onPick={setFilter}
      />
      {scope !== 'personal' && (board.incomplete || companies.length !== board.companies.length || !here) ? (
        <T style={{ color: c.urgent }}>同期を確認できない会社があります。下に引いて更新してください。</T>
      ) : null}
      {rows.map((i) => (
        <View key={i.id} style={{ flexDirection:"row", alignItems:"center", borderBottomWidth: 1, borderColor: c.line, paddingVertical: 9, gap: 4 }}>
          {i.canToggle ? (
            <Pressable accessibilityRole="checkbox" accessibilityState={{checked:i.status==='done',busy:i.syncing}}
              accessibilityLabel={i.source+' '+i.title} onPress={()=>toggle(i)}
              style={{width:48,minHeight:48,alignItems:'center',justifyContent:'center'}}>
              <View style={{width:24,height:24,borderRadius:12,borderWidth:2,borderColor:i.status==='done'?'#236948':c.sub,backgroundColor:i.status==='done'?'#236948':'transparent',alignItems:'center',justifyContent:'center'}}>
                {i.status==='done' && <T style={{color:'white',fontSize:14}}>✓</T>}
              </View>
              {i.syncing && <T style={{position:'absolute',top:36,fontSize:10,color:c.sub}}>同期中</T>}
            </Pressable>
          ) : <View style={{width:48}}><T style={{fontSize:12,color:c.sub}}>参照</T></View>}
          <View style={{flex:1,gap:4}}>
          <T weight="bold" style={{ fontSize: 16, textDecorationLine:i.status==='done'?'line-through':'none' }}>
            {i.title}
          </T>
          <View style={{flexDirection:'row',alignItems:'center',gap:6}}>
            <T style={{ flex:1,fontSize: 13, color: c.sub }}>
              {[i.source, i.ref || i.project, i.due].filter(Boolean).join(' ・ ')}
            </T>
            <T style={{ minWidth:56,textAlign:'right',fontSize:13,color:c.sub }}>{labels[i.status] || i.status}</T>
          </View>
          </View>
        </View>
      ))}
      {!rows.length && <T>表示できるタスクはありません</T>}
      <T style={{ fontSize: 12, color: c.sub }}>
        会社の担当課題は未完了のみ。変更と履歴は会社のタスクボードで確認できます。
      </T>
      <Btn label="予定・詳細・カレンダー" onPress={advanced} />
    </ScrollView>
  );
}
