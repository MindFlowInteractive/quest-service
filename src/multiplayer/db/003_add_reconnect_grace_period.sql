-- Reconnect grace period (#480)
-- Hold a dropped player's seat for a configurable window so they can rejoin
-- the same session with their progress intact.

ALTER TABLE puzzle_sessions
  ADD COLUMN IF NOT EXISTS reconnect_grace_seconds INTEGER NOT NULL DEFAULT 60;

ALTER TABLE puzzle_session_players
  ADD COLUMN IF NOT EXISTS disconnected_at TIMESTAMPTZ;

ALTER TABLE puzzle_session_players
  ADD COLUMN IF NOT EXISTS seat_held_until TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_puzzle_session_players_seat_held_until
  ON puzzle_session_players (seat_held_until)
  WHERE status = 'DISCONNECTED';
