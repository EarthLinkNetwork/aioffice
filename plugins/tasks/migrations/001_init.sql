-- 予定とタスクの plugin の表。schema は本体が作る plugin_tasks_<sha256(plugin の id) の先頭 10 字>
-- 表は instance に 1 つで、本体は会社の絞りを掛けない。見える・見えないは、どの読み書きも projects の持ち主と project_shares から引く（worker の lib/guard.mjs の 1 つの条件）
-- 人の id（userId）: 空でない・決まった文字と長さ・本体が userId の無い呼び出しに付ける 2 つの文字（board と local-board）でない。名簿に在る人かは表では確かめない（設定に在り、書く口が毎回確かめる）
-- 削除はしない（しまう = archived_at）。migration は足すだけ

-- プロジェクト。会社の欄は持たない（中身は人で決まる）。is_inbox = その人の受け皿（人ごとに 1 つ・公開できない・しまえない）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.projects (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  owner_user_id text NOT NULL CHECK (owner_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND owner_user_id NOT IN ('board', 'local-board')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  color text NOT NULL DEFAULT '' CHECK (color = '' OR color ~ '^#[0-9a-fA-F]{6}$'),
  is_inbox boolean NOT NULL DEFAULT false,
  is_template boolean NOT NULL DEFAULT false,
  sort_key double precision NOT NULL DEFAULT 0,
  archived_at timestamptz,
  op_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (NOT (is_inbox AND is_template)),
  CHECK (NOT (is_inbox AND archived_at IS NOT NULL)),
  UNIQUE (id, owner_user_id, is_inbox)
);
CREATE UNIQUE INDEX IF NOT EXISTS projects_one_inbox ON plugin_tasks_9a7edb71ce.projects (owner_user_id) WHERE is_inbox;
CREATE UNIQUE INDEX IF NOT EXISTS projects_op ON plugin_tasks_9a7edb71ce.projects (owner_user_id, op_id) WHERE op_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS projects_owner ON plugin_tasks_9a7edb71ce.projects (owner_user_id, sort_key);

-- 公開（プロジェクト単位・相手ごとに 見るだけ view / 編集もできる edit）
-- 持ち主の id と受け皿の印を写しで持ち、projects と 3 列で結ぶ: 自分自身への公開と、受け皿の公開を表が断る
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.project_shares (
  project_id text NOT NULL,
  owner_user_id text NOT NULL CHECK (owner_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND owner_user_id NOT IN ('board', 'local-board')),
  is_inbox boolean NOT NULL DEFAULT false CHECK (is_inbox = false),
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  role text NOT NULL DEFAULT 'view' CHECK (role IN ('view', 'edit')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id),
  CHECK (user_id <> owner_user_id),
  FOREIGN KEY (project_id, owner_user_id, is_inbox) REFERENCES plugin_tasks_9a7edb71ce.projects (id, owner_user_id, is_inbox)
);
CREATE INDEX IF NOT EXISTS project_shares_user ON plugin_tasks_9a7edb71ce.project_shares (user_id);

-- タスクと予定（kind で分ける）。子は親と同じプロジェクト（親の id とプロジェクトの 2 列で結ぶので、表が断る）
-- 木ごと別のプロジェクトへ移す時は、木の全部の行を 1 つの文で書き換える（結びの確かめは文の終わりに効く）
-- 日付は日本時間の YYYY-MM-DD の文字、時刻は HH:MM の文字。予定の始まりと終わりは時刻つきの値
-- 予定は状態を持たない（todo のまま。取りやめだけできる）。段数の上限（12）と「予定は子を持たない」は書く口が確かめる
-- 繰り返しでできた次の回・切り出した 1 回は、元の id と回の日付を持つ（同じ回を 2 つ作らない）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.items (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  project_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.projects (id),
  parent_id text,
  kind text NOT NULL DEFAULT 'task' CHECK (kind IN ('task', 'event')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 300),
  note text NOT NULL DEFAULT '' CHECK (char_length(note) <= 20000),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'doing', 'waiting', 'done', 'cancelled')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high', 'medium', 'low')),
  start_date text CHECK (start_date IS NULL OR start_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  due_date text CHECK (due_date IS NULL OR due_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  due_time text CHECK (due_time IS NULL OR due_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  starts_at timestamptz,
  ends_at timestamptz,
  all_day boolean NOT NULL DEFAULT false,
  location text NOT NULL DEFAULT '' CHECK (char_length(location) <= 300),
  assignee_user_id text CHECK (assignee_user_id IS NULL OR (assignee_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND assignee_user_id NOT IN ('board', 'local-board'))),
  recur_freq text CHECK (recur_freq IS NULL OR recur_freq IN ('daily', 'weekly', 'monthly')),
  recur_every integer NOT NULL DEFAULT 1 CHECK (recur_every BETWEEN 1 AND 99),
  recur_until text CHECK (recur_until IS NULL OR recur_until ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  recur_origin_id text,
  recur_date text CHECK (recur_date IS NULL OR recur_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  ai_hint text NOT NULL DEFAULT '' CHECK (char_length(ai_hint) <= 500),
  suggest_state text NOT NULL DEFAULT 'none' CHECK (suggest_state IN ('none', 'waiting', 'written')),
  sort_key double precision NOT NULL DEFAULT 0,
  archived_at timestamptz,
  completed_at timestamptz,
  created_by text NOT NULL CHECK (created_by ~ '^[A-Za-z0-9_.:-]{1,128}$' AND created_by NOT IN ('board', 'local-board')),
  created_via text NOT NULL DEFAULT 'screen' CHECK (created_via IN ('screen', 'secretary', 'bridge', 'system')),
  updated_by text CHECK (updated_by IS NULL OR (updated_by ~ '^[A-Za-z0-9_.:-]{1,128}$' AND updated_by NOT IN ('board', 'local-board'))),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, project_id),
  FOREIGN KEY (parent_id, project_id) REFERENCES plugin_tasks_9a7edb71ce.items (id, project_id),
  CHECK (parent_id IS NULL OR parent_id <> id),
  CHECK (kind <> 'event' OR (starts_at IS NOT NULL AND status IN ('todo', 'cancelled') AND assignee_user_id IS NULL AND due_date IS NULL)),
  CHECK (kind = 'event' OR (starts_at IS NULL AND ends_at IS NULL AND all_day = false)),
  CHECK (ends_at IS NULL OR ends_at >= starts_at),
  CHECK (due_time IS NULL OR due_date IS NOT NULL),
  CHECK ((recur_origin_id IS NULL) = (recur_date IS NULL)),
  CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS items_recur_once ON plugin_tasks_9a7edb71ce.items (recur_origin_id, recur_date) WHERE recur_origin_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_project_tree ON plugin_tasks_9a7edb71ce.items (project_id, parent_id, sort_key);
CREATE INDEX IF NOT EXISTS items_assignee ON plugin_tasks_9a7edb71ce.items (assignee_user_id) WHERE assignee_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_due ON plugin_tasks_9a7edb71ce.items (due_date) WHERE due_date IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_starts ON plugin_tasks_9a7edb71ce.items (starts_at) WHERE starts_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_suggest ON plugin_tasks_9a7edb71ce.items (suggest_state) WHERE suggest_state = 'waiting';

-- ラベル（持ち主ごとの集まり。本体の課題のラベルとは別の物）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.labels (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  owner_user_id text NOT NULL CHECK (owner_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND owner_user_id NOT IN ('board', 'local-board')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  color text NOT NULL DEFAULT '' CHECK (color = '' OR color ~ '^#[0-9a-fA-F]{6}$'),
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_user_id, name)
);
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.item_labels (
  item_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.items (id),
  label_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.labels (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (item_id, label_id)
);
CREATE INDEX IF NOT EXISTS item_labels_label ON plugin_tasks_9a7edb71ce.item_labels (label_id);

-- コメント。author_user_id は書いた人（秘書が書いた時は頼んだ人）。mentions は名指しした人の id の並び
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.item_comments (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  item_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.items (id),
  author_user_id text NOT NULL CHECK (author_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND author_user_id NOT IN ('board', 'local-board')),
  via text NOT NULL DEFAULT 'screen' CHECK (via IN ('screen', 'secretary', 'bridge')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 10000),
  mentions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS item_comments_item ON plugin_tasks_9a7edb71ce.item_comments (item_id, created_at);

-- 添付（ファイルと URL）。ファイルは 1 つ 10MB まで。中身は file_chunks に 70 万 byte ずつ、文字（base64）で置く
-- complete_at が入るまで（全部の切れが届くまで）一覧に出さない。途中で止まった物は見張りが 1 日後に片付ける
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.item_files (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  item_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.items (id),
  kind text NOT NULL CHECK (kind IN ('file', 'url')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 255),
  url text CHECK (url IS NULL OR char_length(url) BETWEEN 1 AND 2000),
  mime text NOT NULL DEFAULT '' CHECK (char_length(mime) <= 200),
  size_bytes bigint NOT NULL DEFAULT 0 CHECK (size_bytes BETWEEN 0 AND 10485760),
  chunk_total integer NOT NULL DEFAULT 0 CHECK (chunk_total BETWEEN 0 AND 15),
  added_by text NOT NULL CHECK (added_by ~ '^[A-Za-z0-9_.:-]{1,128}$' AND added_by NOT IN ('board', 'local-board')),
  complete_at timestamptz,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'url') = (url IS NOT NULL)),
  CHECK (kind = 'file' OR (size_bytes = 0 AND chunk_total = 0)),
  CHECK (kind = 'url' OR (size_bytes >= 1 AND chunk_total >= 1))
);
CREATE INDEX IF NOT EXISTS item_files_item ON plugin_tasks_9a7edb71ce.item_files (item_id);
CREATE INDEX IF NOT EXISTS item_files_added_by ON plugin_tasks_9a7edb71ce.item_files (added_by) WHERE removed_at IS NULL;
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.file_chunks (
  file_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.item_files (id),
  seq integer NOT NULL CHECK (seq BETWEEN 0 AND 14),
  bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 700000),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 933336),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (file_id, seq)
);

-- 履歴（誰が・いつ・何を）。取り消しと、人と人の間の知らせの元。まとめて変えた 1 回は同じ op_id を持つ
-- actor_user_id は人（秘書が変えた時は頼んだ人。via が secretary）。target_user_id は相手（振られた人・公開の相手）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.item_events (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  seq bigserial NOT NULL,
  op_id text NOT NULL,
  project_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.projects (id),
  item_id text REFERENCES plugin_tasks_9a7edb71ce.items (id),
  actor_user_id text NOT NULL CHECK (actor_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND actor_user_id NOT IN ('board', 'local-board')),
  via text NOT NULL DEFAULT 'screen' CHECK (via IN ('screen', 'secretary', 'bridge', 'system')),
  action text NOT NULL CHECK (action ~ '^[a-z][a-z_]{1,39}$'),
  old_value jsonb,
  new_value jsonb,
  target_user_id text CHECK (target_user_id IS NULL OR (target_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND target_user_id NOT IN ('board', 'local-board'))),
  undone_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS item_events_item ON plugin_tasks_9a7edb71ce.item_events (item_id, seq);
CREATE INDEX IF NOT EXISTS item_events_project ON plugin_tasks_9a7edb71ce.item_events (project_id, seq);
CREATE INDEX IF NOT EXISTS item_events_actor ON plugin_tasks_9a7edb71ce.item_events (actor_user_id, seq);
CREATE INDEX IF NOT EXISTS item_events_op ON plugin_tasks_9a7edb71ce.item_events (op_id);

-- AI の答え・提案・印・担当が終えた結果（kind: answer / suggestion / ai_hint / result）
-- 提案は 1 つずつ 取り入れる accepted / いらない dismissed。payload は取り入れた時に反映する中身
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.item_notes (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  item_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.items (id),
  kind text NOT NULL CHECK (kind IN ('answer', 'suggestion', 'ai_hint', 'result')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  payload jsonb,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'accepted', 'dismissed')),
  source_issue_id text,
  author_user_id text CHECK (author_user_id IS NULL OR (author_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND author_user_id NOT IN ('board', 'local-board'))),
  decided_by text CHECK (decided_by IS NULL OR (decided_by ~ '^[A-Za-z0-9_.:-]{1,128}$' AND decided_by NOT IN ('board', 'local-board'))),
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS item_notes_item ON plugin_tasks_9a7edb71ce.item_notes (item_id, created_at);

-- 時刻を決めたお知らせ。remind_at（この日時）か minutes_before（予定の始まりの n 分前）のどちらか 1 つ
-- 知らせた回は reminder_fires に 1 行（同じ回を 2 回知らせない。繰り返しの予定は回の日付ごと）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.reminders (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  item_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.items (id),
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  remind_at timestamptz,
  minutes_before integer CHECK (minutes_before IS NULL OR minutes_before BETWEEN 0 AND 10080),
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((remind_at IS NULL) <> (minutes_before IS NULL))
);
CREATE INDEX IF NOT EXISTS reminders_item ON plugin_tasks_9a7edb71ce.reminders (item_id);
CREATE INDEX IF NOT EXISTS reminders_user ON plugin_tasks_9a7edb71ce.reminders (user_id) WHERE removed_at IS NULL;
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.reminder_fires (
  reminder_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.reminders (id),
  occurrence text NOT NULL DEFAULT '',
  fired_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (reminder_id, occurrence)
);

-- 人ごとに保存した絞り込み
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.saved_filters (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  filter jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);

-- AI の担当に渡した記録。同じタスクから開いている課題は 1 つまで（先に行を取り、取れた回だけが課題を作る）
-- state: claimed（行を取った・課題はまだ）・open（課題がある）・finished（課題が終わった）・cancelled（課題が取りやめ）・failed（課題を作れなかった）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.handoffs (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  item_id text NOT NULL REFERENCES plugin_tasks_9a7edb71ce.items (id),
  company_id text NOT NULL,
  agent_id text NOT NULL,
  issue_id text,
  by_user_id text NOT NULL CHECK (by_user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND by_user_id NOT IN ('board', 'local-board')),
  via text NOT NULL DEFAULT 'screen' CHECK (via IN ('screen', 'secretary')),
  state text NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed', 'open', 'finished', 'cancelled', 'failed')),
  result text NOT NULL DEFAULT '',
  seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS handoffs_one_open ON plugin_tasks_9a7edb71ce.handoffs (item_id) WHERE state IN ('claimed', 'open');
CREATE INDEX IF NOT EXISTS handoffs_item ON plugin_tasks_9a7edb71ce.handoffs (item_id, created_at);
CREATE INDEX IF NOT EXISTS handoffs_issue ON plugin_tasks_9a7edb71ce.handoffs (issue_id) WHERE issue_id IS NOT NULL;

-- 操作の id（画面・スマホアプリ・秘書の操作は 1 回ずつ id を持つ。同じ id をもう 1 回送っても二重にならない）
-- state: started（書き始めた）・finished（書き終えた。result に返した答え）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.ops (
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  op_id text NOT NULL CHECK (op_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z_-]{1,39}$'),
  via text NOT NULL DEFAULT 'screen' CHECK (via IN ('screen', 'secretary', 'bridge', 'system')),
  state text NOT NULL DEFAULT 'started' CHECK (state IN ('started', 'finished')),
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, op_id)
);
CREATE INDEX IF NOT EXISTS ops_user_recent ON plugin_tasks_9a7edb71ce.ops (user_id, created_at);

-- 秘書の口の確かめ待ち（見える人が増える操作・まとめて変える操作は、確かめの返事が来るまで変えない）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.confirms (
  id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  issue_id text NOT NULL,
  kind text NOT NULL CHECK (kind ~ '^[a-z][a-z_-]{1,39}$'),
  payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'yes', 'no', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  decided_at timestamptz
);
CREATE INDEX IF NOT EXISTS confirms_issue ON plugin_tasks_9a7edb71ce.confirms (issue_id, state);

-- 語りかけの課題 → 宛先の人（worker が課題に材料を書いた時に記録する）。会社・人・日ごとに 1 つ
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.talk_owners (
  issue_id text PRIMARY KEY,
  company_id text NOT NULL,
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  day text NOT NULL CHECK (day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, user_id, day)
);

-- 見張りが人ごとに覚える物（指紋・その日の回数・前の語りかけの時刻など）
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.tick_state (
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_.:-]{0,79}$'),
  value jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, key)
);
