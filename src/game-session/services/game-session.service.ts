// services/game-session.service.ts
import { EventEmitter2 } from '@nestjs/event-emitter';
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { GameSession } from '../entities/game-session.entity';
import { PlayerEventsService } from '../../player-events/player-events.service';
import { PuzzleVersionService } from '../../puzzles/services/puzzle-version.service';
import { WEBHOOK_INTERNAL_EVENTS } from '../../webhooks/webhook.constants';
import { CacheService } from '../../cache/services/cache.service';
import { PlaytimeLimitService } from './playtime-limit.service';

const SUSPENDED_KEY = (id: string) => `session:suspended:${id}`;
const graceWindowSecs = () =>
  parseInt(process.env.SESSION_GRACE_WINDOW_SECONDS ?? '300', 10);

@Injectable()
export class GameSessionService {
  constructor(
    @InjectRepository(GameSession)
    private readonly sessionRepo: Repository<GameSession>,
    private readonly playerEventsService: PlayerEventsService,
    private readonly puzzleVersionService: PuzzleVersionService,
    private readonly eventEmitter: EventEmitter2,
    private readonly cacheService: CacheService,
    private readonly playtimeLimitService: PlaytimeLimitService,
  ) {}

  async create(userId: string, puzzleId?: string) {
    await this.playtimeLimitService.assertCanStartSession(userId);

    // Resolve the current puzzle version id (if a puzzle is specified)
    let puzzleVersionId: string | undefined;
    if (puzzleId) {
      puzzleVersionId =
        (await this.puzzleVersionService.getCurrentVersionId(puzzleId)) ??
        undefined;
    }

    const session = this.sessionRepo.create({
      userId,
      puzzleId,
      puzzleVersionId,
      status: 'IN_PROGRESS',
      state: {},
      lastActiveAt: new Date(),
      lastHeartbeatAt: new Date(),
    });
    const savedSession = await this.sessionRepo.save(session);

    await this.playerEventsService.emitPlayerEvent({
      userId,
      sessionId: savedSession.id,
      eventType: 'puzzle.started',
      payload: {
        sessionId: savedSession.id,
        startedAt: savedSession.createdAt || new Date(),
      },
    });

    return savedSession;
  }

  async updateState(sessionId: string, partialState: Record<string, any>) {
    let session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) throw new NotFoundException('Session not found');

    if (
      Object.keys(partialState).length > 0 &&
      session.status === 'IN_PROGRESS'
    ) {
      session = await this.recordActivityOrThrow(
        session.id,
        session.userId,
        new Date(),
      );
    }

    session.state = { ...session.state, ...partialState };
    session.lastActiveAt = new Date();
    if (
      Object.keys(partialState).length > 0 &&
      session.status !== 'IN_PROGRESS'
    ) {
      session.lastHeartbeatAt = session.lastActiveAt;
    }

    return this.sessionRepo.save(session);
  }

  async heartbeat(sessionId: string) {
    const session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) throw new NotFoundException('Session not found');
    if (session.status !== 'IN_PROGRESS') {
      throw new ForbiddenException('Session is not active');
    }

    return this.recordActivityOrThrow(session.id, session.userId, new Date());
  }

  async resume(userId: string) {
    const session = await this.sessionRepo.findOne({
      where: { userId, status: 'IN_PROGRESS' },
    });
    if (session) await this.playtimeLimitService.assertCanStartSession(userId);
    return session;
  }

  async end(sessionId: string, status: 'COMPLETED' | 'ABANDONED') {
    let session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) throw new NotFoundException('Session not found');

    if (session.status === 'IN_PROGRESS') {
      session = await this.recordActivityOrThrow(
        session.id,
        session.userId,
        new Date(),
      );
    }
    session.status = status;
    session.lastActiveAt = new Date();
    session.closeReason =
      status === 'COMPLETED' ? 'COMPLETED' : 'USER_ABANDONED';

    const savedSession = await this.sessionRepo.save(session);

    await this.publishSessionEnded(savedSession);
    return savedSession;
  }

  async getActiveSessions() {
    return this.sessionRepo.find({ where: { status: 'IN_PROGRESS' } });
  }

  async getById(sessionId: string) {
    return this.sessionRepo.findOne({ where: { id: sessionId } });
  }

  async suspend(sessionId: string) {
    let session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) throw new NotFoundException('Session not found');

    if (session.status === 'IN_PROGRESS') {
      session = await this.recordActivityOrThrow(
        session.id,
        session.userId,
        new Date(),
      );
    }
    session.status = 'SUSPENDED';
    session.suspendedAt = new Date();
    session.lastActiveAt = new Date();
    session.lastHeartbeatAt = session.lastActiveAt;
    const saved = await this.sessionRepo.save(session);

    // Snapshot full state to Redis so reconnect can restore it exactly
    const ttl = graceWindowSecs() + 60; // small buffer beyond the grace window
    await this.cacheService.set(SUSPENDED_KEY(sessionId), saved.state, { ttl });

    return saved;
  }

  async resumeById(sessionId: string, userId: string) {
    const session = await this.sessionRepo.findOneBy({ id: sessionId });
    if (!session) throw new NotFoundException('Session not found');
    if (session.userId !== userId)
      throw new ForbiddenException('Session does not belong to this user');
    if (session.status !== 'SUSPENDED')
      throw new ForbiddenException('Session is not suspended');

    const cutoff = new Date(Date.now() - graceWindowSecs() * 1000);
    if (session.suspendedAt && session.suspendedAt < cutoff) {
      throw new ForbiddenException(
        'Grace window has expired — session cannot be resumed',
      );
    }

    await this.playtimeLimitService.assertCanStartSession(userId);

    // Restore state from Redis snapshot (falls back to DB state if cache miss)
    const snapshot = await this.cacheService.get<Record<string, any>>(
      SUSPENDED_KEY(sessionId),
    );
    if (snapshot) {
      session.state = snapshot;
      await this.cacheService.delete(SUSPENDED_KEY(sessionId));
    }

    session.status = 'IN_PROGRESS';
    session.suspendedAt = null;
    session.lastActiveAt = new Date();
    session.lastHeartbeatAt = session.lastActiveAt;
    return this.sessionRepo.save(session);
  }

  async getSuspendedSessions(userId: string) {
    return this.sessionRepo.find({ where: { userId, status: 'SUSPENDED' } });
  }

  private async recordActivityOrThrow(
    sessionId: string,
    userId: string,
    now: Date,
  ): Promise<GameSession> {
    const result = await this.playtimeLimitService.recordActivity(
      sessionId,
      userId,
      now,
    );
    if (result.limitReached) {
      await this.publishSessionEnded(result.session);
      throw new ForbiddenException('Daily playtime limit reached');
    }
    return result.session;
  }

  private async publishSessionEnded(session: GameSession): Promise<void> {
    if (session.status === 'ABANDONED') {
      await this.playerEventsService.emitPlayerEvent({
        userId: session.userId,
        sessionId: session.id,
        eventType: 'puzzle.abandoned',
        payload: {
          sessionId: session.id,
          reason:
            session.closeReason === 'PLAYTIME_LIMIT'
              ? 'daily playtime limit reached'
              : 'session ended as abandoned',
          endedAt: session.lastActiveAt,
        },
      });
    }

    this.eventEmitter.emit(WEBHOOK_INTERNAL_EVENTS.sessionEnded, {
      sessionId: session.id,
      userId: session.userId,
      puzzleId: session.puzzleId,
      status: session.status,
      endedAt: session.lastActiveAt.toISOString(),
    });
  }
}
