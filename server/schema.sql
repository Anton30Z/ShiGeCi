CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS word_unlocks (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  word_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, word_id)
);
CREATE TABLE IF NOT EXISTS learning_state (
  user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  progress JSONB NOT NULL DEFAULT '{}'::jsonb,
  daily_stats JSONB NOT NULL DEFAULT '{}'::jsonb,
  custom_words JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS social_config (
  platform TEXT PRIMARY KEY CHECK (platform IN ('telegram', 'instagram', 'tiktok')),
  profile_url TEXT NOT NULL DEFAULT '',
  post_url TEXT NOT NULL DEFAULT '',
  external_id TEXT NOT NULL DEFAULT ''
);
INSERT INTO social_config(platform) VALUES ('telegram'), ('instagram'), ('tiktok') ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS social_requests (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('telegram', 'instagram', 'tiktok')),
  handle TEXT NOT NULL DEFAULT '',
  comment_url TEXT NOT NULL DEFAULT '',
  code TEXT NOT NULL UNIQUE,
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at TIMESTAMPTZ,
  decided_by UUID REFERENCES users(id),
  decision_note TEXT NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_social_per_user ON social_requests(user_id, platform) WHERE status IN ('pending','approved');
CREATE UNIQUE INDEX IF NOT EXISTS one_approved_social_owner ON social_requests(platform, lower(handle)) WHERE status = 'approved' AND handle <> '';
CREATE UNIQUE INDEX IF NOT EXISTS one_approved_external_id ON social_requests(platform, external_id) WHERE status = 'approved' AND external_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS verification_checks (
  id UUID PRIMARY KEY,
  request_id UUID NOT NULL REFERENCES social_requests(id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  method TEXT NOT NULL CHECK (method IN ('manual','api')),
  result TEXT NOT NULL CHECK (result IN ('verified','failed','unavailable','error')),
  detail TEXT NOT NULL DEFAULT '',
  checked_by UUID REFERENCES users(id),
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS verification_checks_request ON verification_checks(request_id, checked_at DESC);
