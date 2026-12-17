import { BadRequestException, Injectable, Logger } from '@nestjs/common';

export const DAILY_ATTEMPT_LIMITS: Record<string, number | null> = { free: 5, premium: null }; // #511: per tier, null = unlimited
@Injectable()
export class PuzzleProgressionService {
  private readonly logger = new Logger(PuzzleProgressionService.name);
  private attempts = new Map<string, number>(); // #511: playerId:localDate -> count
  private prereqs = new Map<string, Set<string>>(); // #512: puzzle -> required puzzles
  private unlockCache = new Map<string, Record<string, string[]>>();
  // #511: counter keyed by the player's local date, so it resets at local midnight
  recordAttempt(playerId: string, tier: string, tzOffsetMinutes = 0, now = new Date()): number {
    const key = `${playerId}:${new Date(now.getTime() + tzOffsetMinutes * 60000).toISOString().slice(0, 10)}`;
    const used = this.attempts.get(key) ?? 0;
    const limit = tier in DAILY_ATTEMPT_LIMITS ? DAILY_ATTEMPT_LIMITS[tier] : DAILY_ATTEMPT_LIMITS.free;
    if (limit !== null && used >= limit) throw new BadRequestException(`Daily limit of ${limit} attempts reached. Try again after midnight.`);
    this.attempts.set(key, used + 1);
    return used + 1;
  }
  // #512 + #514: store edge puzzle -> required puzzle, rejecting unknown puzzles and cycles (with the path)
  addPrerequisite(puzzleId: string, requiredId: string, exists: (id: string) => boolean): void {
    if (!exists(puzzleId) || !exists(requiredId)) throw new BadRequestException('Unknown puzzle in prerequisite');
    const cycle = this.findPath(requiredId, puzzleId);
    if (cycle) throw new BadRequestException(`Prerequisite creates a cycle: ${[puzzleId, ...cycle].join(' -> ')}`);
    this.prereqs.set(puzzleId, (this.prereqs.get(puzzleId) ?? new Set<string>()).add(requiredId));
    this.unlockCache.clear();
  }
  removePrerequisite(puzzleId: string, requiredId: string): void { this.prereqs.get(puzzleId)?.delete(requiredId); this.unlockCache.clear(); }
  getPrerequisites(puzzleId: string): string[] { return [...(this.prereqs.get(puzzleId) ?? [])]; }
  // #513: missing prerequisites per puzzle (empty = unlocked), cached per player until a completion
  getUnlockState(playerId: string, puzzleIds: string[], completed: string[]): Record<string, string[]> {
    const done = new Set(completed);
    const state = this.unlockCache.get(playerId) ?? Object.fromEntries(puzzleIds.map((id) => [id, this.getPrerequisites(id).filter((r) => !done.has(r))]));
    this.unlockCache.set(playerId, state);
    return state;
  }
  recordCompletion(playerId: string): void { this.unlockCache.delete(playerId); }
  // #514: integrity check over the whole graph (run nightly), alerts admins via a warning log
  checkIntegrity(): string[][] {
    const cycles = [...this.prereqs].flatMap(([p, reqs]) => [...reqs].map((r) => this.findPath(r, p)).filter(Boolean).map((c) => [p, ...c!]));
    if (cycles.length) this.logger.warn(`Prerequisite cycles found: ${JSON.stringify(cycles)}`);
    return cycles;
  }
  private findPath(from: string, to: string, seen = new Set<string>()): string[] | null {
    if (from === to) return [to];
    if (seen.has(from)) return null;
    seen.add(from);
    for (const next of this.prereqs.get(from) ?? []) { const rest = this.findPath(next, to, seen); if (rest) return [from, ...rest]; }
    return null;
  }
}
