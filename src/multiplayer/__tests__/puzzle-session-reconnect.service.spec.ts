import { ConflictException } from '@nestjs/common';
import { PuzzleSessionService } from '../services/puzzle-session.service';
import { PuzzleSessionPlayerService } from '../services/puzzle-session-player.service';
import { PuzzleSessionsGateway } from '../gateways/puzzle-sessions.gateway';
import { PuzzleSessionTimeoutProcessor } from '../processors/puzzle-session-timeout.processor';
import {
  EXPIRE_SESSION_JOB,
  PuzzleSessionTimeoutService,
  RELEASE_SEAT_JOB,
} from '../services/puzzle-session-timeout.service';
import { PuzzleSessionStatus } from '../enums/puzzle-session-status.enum';
import { PuzzleSessionEventType } from '../enums/puzzle-session-event.enum';
import { PuzzlePlayerRole } from '../enums/puzzle-player-role.enum';
import { PuzzlePlayerStatus } from '../enums/puzzle-player-status.enum';
import { PuzzleSessionState } from '../interfaces/puzzle-session-state.interface';
import {
  DEFAULT_RECONNECT_GRACE_SECONDS,
  defaultReconnectGraceSeconds,
  isSeatHeld,
  reconnectGraceMs,
} from '../utils/reconnect-grace';

const SESSION_ID = 'session-1';
const GRACE_SECONDS = 30;

function makeState(): PuzzleSessionState {
  return {
    sessionId: SESSION_ID,
    puzzleId: 'puzzle-1',
    version: 0,
    status: PuzzleSessionStatus.WAITING,
    players: {},
    sharedProgress: {
      completedSteps: [],
      discoveredHints: [],
      solvedSteps: [],
      stepContributors: {},
    },
    partialSolutions: {},
    updatedAt: new Date().toISOString(),
  };
}

/**
 * In-memory stand-in for the player table so the real player service runs
 * against it, the way it would against Postgres.
 */
function makePlayerRepository() {
  const rows: any[] = [];
  const matches = (row: any, where: any) =>
    Object.entries(where).every(([key, value]) => row[key] === value);
  const anyMatch = (row: any, where: any) =>
    (Array.isArray(where) ? where : [where]).some((w) => matches(row, w));

  return {
    rows,
    findOne: jest.fn(
      async ({ where }) => rows.find((row) => anyMatch(row, where)) ?? null,
    ),
    find: jest.fn(async ({ where }) =>
      rows
        .filter((row) => anyMatch(row, where))
        .sort((a, b) => a.joinedAt.getTime() - b.joinedAt.getTime()),
    ),
    count: jest.fn(
      async ({ where }) => rows.filter((row) => anyMatch(row, where)).length,
    ),
    create: jest.fn((value) => ({ ...value })),
    save: jest.fn(async (value) => {
      const index = rows.indexOf(value);
      if (index === -1) rows.push(value);
      return value;
    }),
  };
}

describe('Puzzle session reconnect grace period', () => {
  let session: any;
  let players: ReturnType<typeof makePlayerRepository>;
  let playerService: PuzzleSessionPlayerService;
  let timeoutService: any;
  let persistence: any;
  let stateService: any;
  let service: PuzzleSessionService;
  let joinOrder: number;

  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-22T12:00:00.000Z'));
    joinOrder = 0;

    session = {
      id: SESSION_ID,
      puzzleId: 'puzzle-1',
      status: PuzzleSessionStatus.WAITING,
      maxPlayers: 2,
      requiredSolvedSteps: [],
      minContributors: 1,
      requireAllPlayers: false,
      reconnectGraceSeconds: GRACE_SECONDS,
      expiresAt: new Date(Date.now() + 3_600_000),
    };
    const sessionRepo = {
      findOne: jest.fn(async () => session),
      create: jest.fn((value) => value),
      save: jest.fn(async (value) => value),
    };

    players = makePlayerRepository();
    // Give each joiner a distinct join time so leader succession is stable.
    const originalCreate = players.create;
    players.create = jest.fn((value) => {
      const row = originalCreate(value);
      row.joinedAt = new Date(Date.now() + joinOrder++);
      return row;
    });
    playerService = new PuzzleSessionPlayerService(players as any);

    let current = makeState();
    stateService = {
      get: jest.fn(async () => JSON.parse(JSON.stringify(current))),
      create: jest.fn(async () => current),
      mutate: jest.fn(async (_id: string, _v: number, mutation: any) => {
        const next = JSON.parse(JSON.stringify(current));
        mutation(next);
        next.version += 1;
        current = next;
        return JSON.parse(JSON.stringify(next));
      }),
    };

    persistence = { recordEvent: jest.fn().mockResolvedValue({}) };
    timeoutService = {
      schedule: jest.fn().mockResolvedValue(undefined),
      cancel: jest.fn().mockResolvedValue(undefined),
      scheduleSeatRelease: jest.fn().mockResolvedValue(undefined),
      cancelSeatRelease: jest.fn().mockResolvedValue(undefined),
    };

    service = new PuzzleSessionService(
      sessionRepo as any,
      {} as any,
      {} as any,
      playerService,
      stateService,
      persistence,
      timeoutService,
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const row = (userId: string) =>
    players.rows.find((candidate) => candidate.userId === userId);

  async function seatTwoPlayers() {
    await service.join(SESSION_ID, 'alice');
    await service.join(SESSION_ID, 'bob');
    // Alice has made progress that must survive a drop.
    Object.assign(row('alice'), {
      score: 120,
      progress: 0.4,
      contributions: 3,
      contributionPoints: 30,
    });
  }

  describe('holding the seat', () => {
    it('holds the seat for the session grace period on disconnect', async () => {
      await seatTwoPlayers();

      const state = await service.disconnect(SESSION_ID, 'alice');

      const heldUntil = new Date(Date.now() + GRACE_SECONDS * 1000);
      expect(row('alice').status).toBe(PuzzlePlayerStatus.DISCONNECTED);
      expect(row('alice').seatHeldUntil).toEqual(heldUntil);
      expect(state.players.alice.connected).toBe(false);
      expect(state.players.alice.seatHeldUntil).toBe(heldUntil.toISOString());
      expect(timeoutService.scheduleSeatRelease).toHaveBeenCalledWith(
        SESSION_ID,
        'alice',
        GRACE_SECONDS * 1000,
      );
      expect(persistence.recordEvent).toHaveBeenCalledWith(
        SESSION_ID,
        PuzzleSessionEventType.PLAYER_DISCONNECTED,
        'alice',
        {
          seatHeldUntil: heldUntil.toISOString(),
          graceMs: GRACE_SECONDS * 1000,
        },
      );
    });

    it('keeps the held seat counted so a newcomer cannot take it', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');

      await expect(service.join(SESSION_ID, 'carol')).rejects.toThrow(
        'Puzzle session is full',
      );
    });

    it('uses the configured default when the session has no grace period', () => {
      expect(reconnectGraceMs({ reconnectGraceSeconds: null })).toBe(
        DEFAULT_RECONNECT_GRACE_SECONDS * 1000,
      );
      expect(reconnectGraceMs({ reconnectGraceSeconds: 5 })).toBe(5000);
    });
  });

  describe('rejoining within the window', () => {
    it('restores the player with their progress intact', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime((GRACE_SECONDS - 1) * 1000);

      const state = await service.reconnect(SESSION_ID, 'alice');

      expect(state.players.alice).toMatchObject({
        status: PuzzlePlayerStatus.CONNECTED,
        connected: true,
        score: 120,
        progress: 0.4,
        contributions: 3,
        contributionPoints: 30,
        role: PuzzlePlayerRole.LEADER,
        seatHeldUntil: null,
      });
      expect(row('alice').seatHeldUntil).toBeNull();
      expect(row('alice').disconnectedAt).toBeNull();
      expect(timeoutService.cancelSeatRelease).toHaveBeenCalledWith(
        SESSION_ID,
        'alice',
      );
      expect(persistence.recordEvent).toHaveBeenCalledWith(
        SESSION_ID,
        PuzzleSessionEventType.PLAYER_RECONNECTED,
        'alice',
        { offlineMs: (GRACE_SECONDS - 1) * 1000 },
      );
    });

    it('treats session:join during the window as a rejoin, even when full', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');

      const result = await service.connect(SESSION_ID, 'alice');

      expect(result.rejoined).toBe(true);
      expect(result.state.players.alice.score).toBe(120);
      expect(result.state.players.alice.connected).toBe(true);
    });

    it('lets a player who reconnects ignore a late release job', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      await service.reconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(GRACE_SECONDS * 1000 + 1);

      await expect(
        service.releaseSeat(SESSION_ID, 'alice'),
      ).resolves.toBeNull();
      expect(row('alice').status).toBe(PuzzlePlayerStatus.CONNECTED);
    });

    it('restarts the window when the player drops again', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(20_000);
      await service.reconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(5_000);

      await service.disconnect(SESSION_ID, 'alice');

      expect(row('alice').seatHeldUntil).toEqual(
        new Date(Date.now() + GRACE_SECONDS * 1000),
      );
    });
  });

  describe('when the window expires', () => {
    it('does not release a seat before the window ends', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(GRACE_SECONDS * 1000 - 1);

      await expect(
        service.releaseSeat(SESSION_ID, 'alice'),
      ).resolves.toBeNull();
      expect(row('alice').status).toBe(PuzzlePlayerStatus.DISCONNECTED);
    });

    it('releases the seat, frees the slot and keeps the player data', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(GRACE_SECONDS * 1000);

      const result = await service.releaseSeat(SESSION_ID, 'alice');

      expect(result).not.toBeNull();
      expect(row('alice')).toMatchObject({
        status: PuzzlePlayerStatus.LEFT,
        seatHeldUntil: null,
        score: 120,
        contributions: 3,
      });
      expect(result!.state.players.alice.status).toBe(PuzzlePlayerStatus.LEFT);
      expect(persistence.recordEvent).toHaveBeenCalledWith(
        SESSION_ID,
        PuzzleSessionEventType.PLAYER_SEAT_RELEASED,
        'alice',
        { promotedLeader: 'bob' },
      );

      // The freed slot goes to someone else.
      const state = await service.join(SESSION_ID, 'carol');
      expect(state.players.carol.connected).toBe(true);
    });

    it('reassigns leadership to a connected player', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(GRACE_SECONDS * 1000);

      const result = await service.releaseSeat(SESSION_ID, 'alice');

      expect(result!.promotedLeader).toBe('bob');
      expect(row('bob').role).toBe(PuzzlePlayerRole.LEADER);
      expect(row('alice').role).toBe(PuzzlePlayerRole.CONTRIBUTOR);
      expect(result!.state.players.bob.role).toBe(PuzzlePlayerRole.LEADER);
      expect(result!.state.players.alice.role).toBe(
        PuzzlePlayerRole.CONTRIBUTOR,
      );
    });

    it('rejects a rejoin after the window and releases the seat', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(GRACE_SECONDS * 1000 + 1);

      const attempt = service.reconnect(SESSION_ID, 'alice');

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toMatchObject({
        response: { code: 'RECONNECT_WINDOW_EXPIRED' },
      });
      expect(row('alice').status).toBe(PuzzlePlayerStatus.LEFT);
    });

    it('makes a late session:join compete for a seat like a newcomer', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      jest.advanceTimersByTime(GRACE_SECONDS * 1000 + 1);
      // The release job has not run yet; carol cannot get in until it does.
      await service.releaseSeat(SESSION_ID, 'alice');
      await service.join(SESSION_ID, 'carol');

      await expect(service.connect(SESSION_ID, 'alice')).rejects.toThrow(
        'Puzzle session is full',
      );
    });

    it('rejects a rejoin once the session has ended', async () => {
      await seatTwoPlayers();
      await service.disconnect(SESSION_ID, 'alice');
      session.status = PuzzleSessionStatus.EXPIRED;

      await expect(service.reconnect(SESSION_ID, 'alice')).rejects.toThrow(
        'Session is no longer accepting players',
      );
    });
  });

  it('cancels a pending release when the player leaves on purpose', async () => {
    await seatTwoPlayers();
    await service.disconnect(SESSION_ID, 'alice');

    await service.leave(SESSION_ID, 'alice');

    expect(timeoutService.cancelSeatRelease).toHaveBeenCalledWith(
      SESSION_ID,
      'alice',
    );
  });
});

describe('PuzzleSessionsGateway notifications', () => {
  let emit: jest.Mock;
  let to: jest.Mock;
  let sessionService: any;
  let gateway: PuzzleSessionsGateway;

  const client = (data: Record<string, any> = {}) =>
    ({ data: { userId: 'alice', ...data }, join: jest.fn() } as any);

  beforeEach(() => {
    emit = jest.fn();
    to = jest.fn(() => ({ emit }));
    sessionService = {
      disconnect: jest.fn(),
      connect: jest.fn(),
      reconnect: jest.fn(),
    };
    gateway = new PuzzleSessionsGateway(sessionService);
    gateway.server = { to } as any;
  });

  it('tells the room a player dropped and when their seat is released', async () => {
    const seatHeldUntil = '2026-12-22T12:00:30.000Z';
    const state = { players: { alice: { seatHeldUntil } } };
    sessionService.disconnect.mockResolvedValue(state);

    await gateway.handleDisconnect(client({ sessionId: SESSION_ID }));

    expect(to).toHaveBeenCalledWith(`puzzle-session:${SESSION_ID}`);
    expect(emit).toHaveBeenCalledWith('session:player-disconnected', {
      userId: 'alice',
      reason: 'disconnect',
      seatHeldUntil,
      state,
    });
  });

  it('announces a rejoin through session:join as a reconnect', async () => {
    const state = { players: {} };
    sessionService.connect.mockResolvedValue({ state, rejoined: true });

    const socket = client();
    await gateway.join(socket, { sessionId: SESSION_ID });

    expect(socket.data.sessionId).toBe(SESSION_ID);
    expect(emit).toHaveBeenCalledWith('session:player-reconnected', {
      userId: 'alice',
      state,
    });
  });

  it('announces a fresh join as a join', async () => {
    const state = { players: {} };
    sessionService.connect.mockResolvedValue({ state, rejoined: false });

    await gateway.join(client(), { sessionId: SESSION_ID });

    expect(emit).toHaveBeenCalledWith('session:player-joined', {
      userId: 'alice',
      state,
    });
  });

  it('announces session:rejoin as a reconnect', async () => {
    const state = { players: {} };
    sessionService.reconnect.mockResolvedValue(state);

    const socket = client();
    const reply = await gateway.rejoin(socket, { sessionId: SESSION_ID });

    expect(socket.join).toHaveBeenCalledWith(`puzzle-session:${SESSION_ID}`);
    expect(reply).toEqual({ event: 'session:state', data: state });
    expect(emit).toHaveBeenCalledWith('session:player-reconnected', {
      userId: 'alice',
      state,
    });
  });

  it('surfaces an expired window from session:rejoin', async () => {
    sessionService.reconnect.mockRejectedValue(
      new ConflictException({ code: 'RECONNECT_WINDOW_EXPIRED' }),
    );

    await expect(
      gateway.rejoin(client(), { sessionId: SESSION_ID }),
    ).rejects.toMatchObject({
      error: expect.objectContaining({ code: 'RECONNECT_WINDOW_EXPIRED' }),
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it('tells the room when a seat is released', () => {
    const state = { players: {} } as any;

    gateway.notifySeatReleased(SESSION_ID, {
      state,
      userId: 'alice',
      promotedLeader: 'bob',
    });

    expect(emit).toHaveBeenCalledWith('session:seat-released', {
      userId: 'alice',
      reason: 'reconnect-timeout',
      promotedLeader: 'bob',
      state,
    });
  });
});

describe('PuzzleSessionTimeoutProcessor', () => {
  let sessionService: any;
  let gateway: any;
  let processor: PuzzleSessionTimeoutProcessor;

  beforeEach(() => {
    sessionService = { expire: jest.fn(), releaseSeat: jest.fn() };
    gateway = { notifySeatReleased: jest.fn() };
    processor = new PuzzleSessionTimeoutProcessor(sessionService, gateway);
  });

  it('releases the seat and notifies the room', async () => {
    const result = { state: {}, userId: 'alice', promotedLeader: null };
    sessionService.releaseSeat.mockResolvedValue(result);

    await processor.process({
      name: RELEASE_SEAT_JOB,
      data: { sessionId: SESSION_ID, userId: 'alice' },
    } as any);

    expect(sessionService.releaseSeat).toHaveBeenCalledWith(
      SESSION_ID,
      'alice',
    );
    expect(gateway.notifySeatReleased).toHaveBeenCalledWith(SESSION_ID, result);
  });

  it('stays quiet when the player came back in time', async () => {
    sessionService.releaseSeat.mockResolvedValue(null);

    await processor.process({
      name: RELEASE_SEAT_JOB,
      data: { sessionId: SESSION_ID, userId: 'alice' },
    } as any);

    expect(gateway.notifySeatReleased).not.toHaveBeenCalled();
  });

  it('still expires sessions', async () => {
    await processor.process({
      name: EXPIRE_SESSION_JOB,
      data: { sessionId: SESSION_ID },
    } as any);

    expect(sessionService.expire).toHaveBeenCalledWith(SESSION_ID);
  });
});

describe('PuzzleSessionTimeoutService seat release jobs', () => {
  let queue: any;
  let service: PuzzleSessionTimeoutService;

  beforeEach(() => {
    queue = { add: jest.fn(), getJob: jest.fn().mockResolvedValue(null) };
    service = new PuzzleSessionTimeoutService(queue);
  });

  it('queues a delayed release with an id BullMQ accepts', async () => {
    await service.scheduleSeatRelease(SESSION_ID, 'alice', 30_000);

    const [name, data, opts] = queue.add.mock.calls[0];
    expect(name).toBe(RELEASE_SEAT_JOB);
    expect(data).toEqual({ sessionId: SESSION_ID, userId: 'alice' });
    expect(opts.delay).toBe(30_000);
    expect(opts.jobId).not.toContain(':');
  });

  it('replaces an earlier release job for the same player', async () => {
    const remove = jest.fn();
    queue.getJob.mockResolvedValue({ remove });

    await service.scheduleSeatRelease(SESSION_ID, 'alice', 30_000);

    expect(remove).toHaveBeenCalled();
  });

  it('cancels a pending release', async () => {
    const remove = jest.fn();
    queue.getJob.mockResolvedValue({ remove });

    await service.cancelSeatRelease(SESSION_ID, 'alice');

    expect(queue.getJob).toHaveBeenCalledWith(
      `puzzle-session-seat-${SESSION_ID}-alice`,
    );
    expect(remove).toHaveBeenCalled();
  });

  it('gives the session expiry job an id BullMQ accepts', async () => {
    await service.schedule(SESSION_ID, 1000);

    expect(queue.add.mock.calls[0][2].jobId).not.toContain(':');
  });
});

describe('reconnect grace helpers', () => {
  it('reads the default grace period from the environment', () => {
    expect(defaultReconnectGraceSeconds({})).toBe(60);
    expect(
      defaultReconnectGraceSeconds({
        PUZZLE_SESSION_RECONNECT_GRACE_SECONDS: '90',
      }),
    ).toBe(90);
    expect(
      defaultReconnectGraceSeconds({
        PUZZLE_SESSION_RECONNECT_GRACE_SECONDS: 'nope',
      }),
    ).toBe(60);
    expect(
      defaultReconnectGraceSeconds({
        PUZZLE_SESSION_RECONNECT_GRACE_SECONDS: '100000',
      }),
    ).toBe(600);
  });

  it('knows whether a seat is still held', () => {
    const now = new Date('2026-12-22T12:00:00.000Z');
    expect(isSeatHeld({ seatHeldUntil: null }, now)).toBe(false);
    expect(
      isSeatHeld({ seatHeldUntil: new Date(now.getTime() + 1) }, now),
    ).toBe(true);
    expect(isSeatHeld({ seatHeldUntil: now }, now)).toBe(false);
  });
});
