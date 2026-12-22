import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { PUZZLE_SESSION_TIMEOUT_QUEUE } from '../multiplayer.module';

export const EXPIRE_SESSION_JOB = 'expire-session';
export const RELEASE_SEAT_JOB = 'release-seat';

@Injectable()
export class PuzzleSessionTimeoutService {
  constructor(
    @InjectQueue(PUZZLE_SESSION_TIMEOUT_QUEUE)
    private readonly queue: Queue,
  ) {}

  async schedule(sessionId: string, delayMs: number) {
    return this.queue.add(
      EXPIRE_SESSION_JOB,
      { sessionId },
      {
        delay: Math.max(0, delayMs),
        jobId: this.expireJobId(sessionId),
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }

  async cancel(sessionId: string) {
    await this.removeJob(this.expireJobId(sessionId));
  }

  /**
   * Release a dropped player's seat once their grace period ends. Any earlier
   * release job for the same player is replaced so a second drop restarts the
   * window.
   */
  async scheduleSeatRelease(
    sessionId: string,
    userId: string,
    delayMs: number,
  ) {
    const jobId = this.seatJobId(sessionId, userId);
    await this.removeJob(jobId);
    return this.queue.add(
      RELEASE_SEAT_JOB,
      { sessionId, userId },
      {
        delay: Math.max(0, delayMs),
        jobId,
        removeOnComplete: true,
        removeOnFail: 100,
      },
    );
  }

  async cancelSeatRelease(sessionId: string, userId: string) {
    await this.removeJob(this.seatJobId(sessionId, userId));
  }

  private async removeJob(jobId: string) {
    const job = await this.queue.getJob(jobId);
    if (job) await job.remove();
  }

  // BullMQ rejects custom ids containing ':' (unless they have exactly three
  // segments), so these use '-' separators.
  private expireJobId(sessionId: string) {
    return `puzzle-session-timeout-${sessionId}`;
  }

  private seatJobId(sessionId: string, userId: string) {
    return `puzzle-session-seat-${sessionId}-${userId}`;
  }
}
