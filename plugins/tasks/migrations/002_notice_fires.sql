-- 決まった時刻のお知らせ（fixedNotices）を 1 回だけ出す記録。schema は 001 と同じ。足すだけ（既存の表は変えない）
-- 鍵: 会社・人・お知らせの id・対象日・出した日（slot_day = その窓が始まった日本時間の日付）。取れた回だけが書く（INSERT ... ON CONFLICT DO NOTHING）
-- state: claimed = 取った（書いたか分からない）・commented = 材料は書いた（起こしはまだ）・written = 起こしまで終えた。
--   止まった行（claimed / commented）は、次の回が課題を読んで印（comment_marker）があるかで決める。印があれば書き直さず、同じ key で起こし直してから written にする
CREATE TABLE IF NOT EXISTS plugin_tasks_9a7edb71ce.notice_fires (
  company_id text NOT NULL,
  user_id text NOT NULL CHECK (user_id ~ '^[A-Za-z0-9_.:-]{1,128}$' AND user_id NOT IN ('board', 'local-board')),
  notice_id text NOT NULL CHECK (notice_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  target_day text NOT NULL CHECK (target_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  slot_day text NOT NULL CHECK (slot_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  state text NOT NULL DEFAULT 'claimed' CHECK (state IN ('claimed', 'commented', 'written')),
  issue_id text,
  comment_marker text NOT NULL,
  claimed_at timestamptz NOT NULL,
  written_at timestamptz,
  PRIMARY KEY (company_id, user_id, notice_id, target_day, slot_day),
  CHECK ((state = 'written') = (written_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS notice_fires_target ON plugin_tasks_9a7edb71ce.notice_fires (company_id, user_id, target_day, written_at);
