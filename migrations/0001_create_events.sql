-- Migration number: 0001
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY,
  event_type TEXT NOT NULL,
  player_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  round_id TEXT,
  occurred_at TEXT NOT NULL,
  received_at TEXT NOT NULL,
  tz_offset_min INTEGER,
  timezone TEXT,
  mode TEXT,
  puzzle_date TEXT,
  entry_source TEXT,
  resumed INTEGER,
  guess_number INTEGER,
  guess_game_id TEXT,
  is_correct INTEGER,
  elapsed_ms INTEGER,
  outcome TEXT,
  guesses INTEGER,
  hints INTEGER,
  duration_ms INTEGER,
  answer_game_id TEXT,
  action_type TEXT,
  success INTEGER
);

CREATE INDEX IF NOT EXISTS idx_events_time
  ON events (occurred_at, event_type);

CREATE INDEX IF NOT EXISTS idx_events_player
  ON events (player_id, occurred_at);
