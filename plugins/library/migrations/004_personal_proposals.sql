-- 本人が判断するまで個人メモや埋め込みには入れない。
CREATE TABLE IF NOT EXISTS plugin_library_e54f09c41a.personal_proposals (
  company_id text NOT NULL,
  owner_user_id text NOT NULL,
  proposal_id text NOT NULL,
  note_id text NOT NULL,
  base_revision integer NOT NULL CHECK (base_revision >= 0),
  title text NOT NULL,
  body text NOT NULL,
  source text NOT NULL,
  client text NOT NULL,
  category text NOT NULL,
  choice text CHECK (choice IN ('accept','reject')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  PRIMARY KEY (company_id, owner_user_id, proposal_id)
);
CREATE INDEX IF NOT EXISTS personal_pending ON plugin_library_e54f09c41a.personal_proposals
  (company_id, owner_user_id, created_at);
