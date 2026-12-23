import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { PUZZLE_SESSION_TIMEOUT_QUEUE } from '../multiplayer.module';
import { PuzzleSessionService } from '../services/puzzle-session.service';
import {
  EXPIRE_SESSION_JOB,
  RELEASE_SEAT_JOB,
} from '../services/puzzle-session-timeout.service';
import { PuzzleSessionsGateway } from '../gateways/puzzle-sessions.gateway';

@Processor(PUZZLE_SESSION_TIMEOUT_QUEUE)
export class PuzzleSessionTimeoutProcessor extends WorkerHost {
  constructor(
    private readonly sessionService: PuzzleSessionService,
    private readonly gateway: PuzzleSessionsGateway,
  ) {
    super();
  }

  async process(job: Job<{ sessionId: string; userId?: string }>) {
    if (job.name === EXPIRE_SESSION_JOB) {
      return this.sessionService.expire(job.data.sessionId);
    }

    if (job.name === RELEASE_SEAT_JOB && job.data.userId) {
      const result = await this.sessionService.releaseSeat(
        job.data.sessionId,
        job.data.userId,
      );
      if (result) this.gateway.notifySeatReleased(job.data.sessionId, result);
      return result;
    }
  }
}
