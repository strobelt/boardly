-- Account data now lives in the dedicated boardle-auth database (AUTH_DB).
-- Remove the legacy account tables from the analytics database.
DROP TABLE IF EXISTS daily_progress;
DROP TABLE IF EXISTS sessions;
DROP TABLE IF EXISTS password_resets;
DROP TABLE IF EXISTS email_verifications;
DROP TABLE IF EXISTS auth_throttle;
DROP TABLE IF EXISTS users;
