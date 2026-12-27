-- Boardle analytics examples. Print readable tables with:
--   npm run analytics:report
--   npm run analytics:report -- --local
--   npm run analytics:report -- --json
--
-- Note: `wrangler d1 execute --remote --file` imports the statements and only
-- prints a summary ("Total queries executed") on the remote API, so prefer the
-- report script above. You can also paste one query at a time into D1.
--
-- Events: session_start, round_start, guess_submitted, round_end, share_action.
-- A "round" is one puzzle attempt in daily, free, archive, or challenge mode.

-- 1. Per-player summary: rounds, wins, guesses, modes, first/last seen.
SELECT
  player_id,
  MIN(occurred_at) AS first_seen_utc,
  MAX(occurred_at) AS last_seen_utc,
  COUNT(*) AS rounds,
  SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) AS wins,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) / COUNT(*), 1) AS win_rate_pct,
  ROUND(AVG(CASE WHEN outcome = 'won' THEN guesses END), 2) AS avg_guesses_on_win,
  ROUND(AVG(CASE WHEN outcome = 'won' THEN duration_ms END) / 1000.0, 1) AS avg_win_seconds,
  SUM(CASE WHEN mode = 'daily' THEN 1 ELSE 0 END) AS daily_rounds,
  SUM(CASE WHEN mode = 'free' THEN 1 ELSE 0 END) AS free_rounds,
  SUM(CASE WHEN mode = 'archive' THEN 1 ELSE 0 END) AS archive_rounds,
  SUM(CASE WHEN mode = 'challenge' THEN 1 ELSE 0 END) AS challenge_rounds,
  SUM(CASE WHEN hints > 0 THEN 1 ELSE 0 END) AS rounds_with_hints
FROM events
WHERE event_type = 'round_end'
GROUP BY player_id
ORDER BY last_seen_utc DESC;

-- 2. Per-player split by mode (daily vs free play vs archive/challenge).
SELECT
  player_id,
  mode,
  COUNT(*) AS rounds,
  SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) AS wins,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) / COUNT(*), 1) AS win_rate_pct,
  ROUND(AVG(guesses), 2) AS avg_guesses,
  ROUND(AVG(CASE WHEN outcome = 'won' THEN guesses END), 2) AS avg_win_guesses,
  MIN(occurred_at) AS first_play_utc,
  MAX(occurred_at) AS last_play_utc
FROM events
WHERE event_type = 'round_end'
GROUP BY player_id, mode
ORDER BY player_id, mode;

-- 3. Overall results by mode.
SELECT
  mode,
  COUNT(*) AS rounds,
  SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) AS wins,
  SUM(CASE WHEN outcome = 'lost' THEN 1 ELSE 0 END) AS losses,
  SUM(CASE WHEN outcome = 'gave_up' THEN 1 ELSE 0 END) AS gave_up,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) / COUNT(*), 1) AS win_rate_pct,
  ROUND(AVG(guesses), 2) AS avg_guesses,
  ROUND(AVG(CASE WHEN outcome = 'won' THEN guesses END), 2) AS avg_win_guesses,
  ROUND(AVG(duration_ms) / 1000.0, 1) AS avg_seconds,
  SUM(CASE WHEN hints > 0 THEN 1 ELSE 0 END) AS rounds_with_hints
FROM events
WHERE event_type = 'round_end'
GROUP BY mode
ORDER BY mode;

-- 4. Winning guess distribution by mode.
SELECT
  mode,
  guesses,
  COUNT(*) AS wins
FROM events
WHERE event_type = 'round_end' AND outcome = 'won'
GROUP BY mode, guesses
ORDER BY mode, guesses;

-- 5. When people play, in their local time. weekday 0 = Sunday.
SELECT
  CAST(strftime('%w', occurred_at, printf('%+d minutes', -COALESCE(tz_offset_min, 0))) AS INTEGER) AS weekday_0_sunday,
  CAST(strftime('%H', occurred_at, printf('%+d minutes', -COALESCE(tz_offset_min, 0))) AS INTEGER) AS local_hour,
  COUNT(*) AS rounds,
  COUNT(DISTINCT player_id) AS players,
  SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) AS wins
FROM events
WHERE event_type = 'round_end'
GROUP BY weekday_0_sunday, local_hour
ORDER BY weekday_0_sunday, local_hour;

-- 6. Daily puzzle difficulty and hint usage by puzzle date.
SELECT
  puzzle_date,
  answer_game_id,
  COUNT(*) AS played,
  SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) AS wins,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) / COUNT(*), 1) AS win_rate_pct,
  ROUND(AVG(guesses), 2) AS avg_guesses,
  ROUND(AVG(CASE WHEN outcome = 'won' THEN guesses END), 2) AS avg_win_guesses,
  SUM(CASE WHEN hints > 0 THEN 1 ELSE 0 END) AS hint_rounds,
  ROUND(AVG(duration_ms) / 1000.0, 1) AS avg_seconds
FROM events
WHERE event_type = 'round_end' AND mode = 'daily'
GROUP BY puzzle_date, answer_game_id
ORDER BY puzzle_date DESC;

-- 7. Started vs finished/abandoned rounds. A round with no round_end was left
--    unfinished (for example the tab closed or the player switched modes).
WITH starts AS (
  SELECT
    round_id,
    MIN(occurred_at) AS started_at,
    MAX(mode) AS mode
  FROM events
  WHERE event_type = 'round_start'
  GROUP BY round_id
),
ends AS (
  SELECT round_id, MAX(outcome) AS outcome
  FROM events
  WHERE event_type = 'round_end'
  GROUP BY round_id
)
SELECT
  s.mode,
  COUNT(*) AS started_rounds,
  SUM(CASE WHEN e.round_id IS NOT NULL THEN 1 ELSE 0 END) AS finished_rounds,
  SUM(CASE WHEN e.round_id IS NULL THEN 1 ELSE 0 END) AS unfinished_rounds,
  ROUND(100.0 * SUM(CASE WHEN e.round_id IS NOT NULL THEN 1 ELSE 0 END) / COUNT(*), 1) AS finish_rate_pct,
  SUM(CASE WHEN e.outcome = 'won' THEN 1 ELSE 0 END) AS wins
FROM starts s
LEFT JOIN ends e ON e.round_id = s.round_id
GROUP BY s.mode
ORDER BY s.mode;

-- 8. Did using a hint help?
SELECT
  mode,
  CASE WHEN hints > 0 THEN 'with_hint' ELSE 'no_hint' END AS hint_used,
  COUNT(*) AS rounds,
  SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) AS wins,
  ROUND(100.0 * SUM(CASE WHEN outcome = 'won' THEN 1 ELSE 0 END) / COUNT(*), 1) AS win_rate_pct,
  ROUND(AVG(guesses), 2) AS avg_guesses
FROM events
WHERE event_type = 'round_end'
GROUP BY mode, hint_used
ORDER BY mode, hint_used;

-- 9. Sharing and challenge-link actions.
SELECT
  action_type,
  success,
  mode,
  COUNT(*) AS actions
FROM events
WHERE event_type = 'share_action'
GROUP BY action_type, success, mode
ORDER BY action_type, success, mode;

-- Daily activity follows Boardle's puzzle day (Brasília time, UTC-3), not each
-- player's local calendar date, so a player in Asia cannot create a "tomorrow"
-- row while it is still the same puzzle day in BRT.
-- 10. Daily active players, sessions, and finished rounds by BRT puzzle day.
SELECT
  date(occurred_at, '-3 hours') AS brt_date,
  COUNT(DISTINCT player_id) AS active_players,
  COUNT(DISTINCT session_id) AS sessions,
  COUNT(DISTINCT CASE WHEN event_type = 'round_end' THEN round_id END) AS finished_rounds
FROM events
GROUP BY brt_date
ORDER BY brt_date DESC;
