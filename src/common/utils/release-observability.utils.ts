import { createHash } from 'crypto';

/**
 * Version helpers for the in-game changelog API (#521).
 * Only published entries newer than the player's last-seen version should be
 * returned, so comparison is numeric per dotted segment.
 */
export function compareVersions(left: string, right: string): number {
  const parts = (version: string): number[] =>
    version
      .replace(/^v/i, '')
      .split(/[.-]/)
      .map((part) => {
        const numeric = Number.parseInt(part, 10);
        return Number.isFinite(numeric) ? numeric : 0;
      });

  const leftParts = parts(left);
  const rightParts = parts(right);
  const length = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }

  return 0;
}

export function isNewerVersion(candidate: string, lastSeen: string): boolean {
  return compareVersions(candidate, lastSeen) > 0;
}

/**
 * Crash grouping helpers (#520).
 * Line numbers and addresses change between builds, so they are stripped before
 * hashing the stack into a stable signature.
 */
export function normalizeStackSignature(stack: string): string {
  return stack
    .split(/\r?\n/)
    .map((line) =>
      line
        .replace(/0x[0-9a-f]+/gi, '0xADDR')
        .replace(/\(:\d+:\d+\)/g, '(:LINE:COL)')
        .replace(/:\d+:\d+/g, ':LINE:COL')
        .trim(),
    )
    .filter(Boolean)
    .join('\n');
}

export function crashSignature(stack: string): string {
  return createHash('sha256')
    .update(normalizeStackSignature(stack))
    .digest('hex');
}
