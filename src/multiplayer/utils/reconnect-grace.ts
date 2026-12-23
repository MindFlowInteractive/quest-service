export const DEFAULT_RECONNECT_GRACE_SECONDS = 60;
export const MAX_RECONNECT_GRACE_SECONDS = 600;

/**
 * Grace period applied to sessions that do not set their own. Read from
 * PUZZLE_SESSION_RECONNECT_GRACE_SECONDS, falling back to 60 seconds when the
 * variable is unset or not a valid number.
 */
export function defaultReconnectGraceSeconds(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.PUZZLE_SESSION_RECONNECT_GRACE_SECONDS;
  if (raw === undefined || raw.trim() === '') {
    return DEFAULT_RECONNECT_GRACE_SECONDS;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return DEFAULT_RECONNECT_GRACE_SECONDS;
  }
  return Math.min(Math.floor(parsed), MAX_RECONNECT_GRACE_SECONDS);
}

export function reconnectGraceMs(session: {
  reconnectGraceSeconds?: number | null;
}): number {
  const seconds =
    session.reconnectGraceSeconds ?? defaultReconnectGraceSeconds();
  return Math.max(0, seconds) * 1000;
}

/** True while a dropped player's seat is still reserved for them. */
export function isSeatHeld(
  player: { seatHeldUntil?: Date | string | null },
  now: Date = new Date(),
): boolean {
  if (!player.seatHeldUntil) return false;
  return new Date(player.seatHeldUntil).getTime() > now.getTime();
}
