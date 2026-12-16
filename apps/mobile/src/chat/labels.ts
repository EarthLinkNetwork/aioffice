// 下のタブ（mock docs/mocks/app-chat-mock.html・2026-11-14 承認。3 つ目は docs/mocks/tasks-app.html・2026-12-17 の裁定で「ボード」から「予定とタスク」に替えた）。毎日使う 5 つ。設定はタブに置かず右上の ⚙️。
// 今のタスクボード（board）は無くさず、「会社」のタブの中の「会社のタスクボード」の行から開く（中身と動きは今のまま）。
// 「Daily Times」の名前はこのファイルにだけ置く（test/no-company-words.test.mjs が他のファイルを見張る）。
// 会社の plugin の画面は、会社のタブの中の行に出る（src/plugin-ui/tabs.ts）
export type MainTab = 'inbox' | 'secretary' | 'tasks' | 'board' | 'daily' | 'company';

export const DAILY_TITLE = 'Daily Times';

export const MAIN_TABS: { id: MainTab; icon: string; label: string }[] = [
  { id: 'inbox', icon: '📥', label: '受信箱' },
  { id: 'secretary', icon: '💬', label: '秘書' },
  { id: 'tasks', icon: '🗓️', label: '予定とタスク' },
  { id: 'daily', icon: '📰', label: DAILY_TITLE },
  { id: 'company', icon: '🏢', label: '会社' },
];

// ⑥ の下の一行（押すと Web の号を開く）
export const DAILY_NOTE = `今の Web の ${DAILY_TITLE} と同じ号をアプリで読む`;

export const tabLabel = (t: MainTab): string => MAIN_TABS.find(x => x.id === t)?.label ?? '';
// 上の帯の題（タブの名前と違う物だけ。mock: ボードのタブの題は「タスクボード」）
export const tabTitle = (t: MainTab): string => (t === 'board' ? 'タスクボード' : tabLabel(t));
// 会社のタブの中の、今のタスクボードの行の名前（mock docs/mocks/tasks-app.html の ②）
export const COMPANY_BOARD_LABEL = '会社のタスクボード';
