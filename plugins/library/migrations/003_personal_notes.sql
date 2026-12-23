-- 会社の添え書きや集計に個人の記録を含めない。訂正は追記する。
CREATE TABLE IF NOT EXISTS plugin_library_e54f09c41a.personal_notes (
  company_id text NOT NULL CHECK (company_id <> ''),
  owner_user_id text NOT NULL CHECK (owner_user_id <> ''),
  note_id text NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  title text NOT NULL,
  body text NOT NULL,
  source text NOT NULL,
  client text NOT NULL,
  vec bytea,
  model_digest text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, owner_user_id, note_id, revision)
);
