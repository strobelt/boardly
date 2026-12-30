-- Support cheap expired-session/token/throttle cleanup queries.
CREATE INDEX IF NOT EXISTS idx_sessions_expires
  ON sessions (expires_at);
CREATE INDEX IF NOT EXISTS idx_email_verifications_expires
  ON email_verifications (expires_at);
CREATE INDEX IF NOT EXISTS idx_password_resets_expires
  ON password_resets (expires_at);
CREATE INDEX IF NOT EXISTS idx_auth_throttle_updated
  ON auth_throttle (updated_at);
