import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { NotificationsService } from '../../notifications/services/notifications.service';
import { Notification } from '../../notifications/entities/notification.entity';
import { CreateNotificationInput } from '../../notifications/interfaces/create-notification.interface';
import { GameSession } from '../entities/game-session.entity';
import { DailyPlaytime } from '../entities/daily-playtime.entity';
import {
  getLocalCalendarDate,
  PlaytimeLimitService,
} from './playtime-limit.service';

const USER_ID = 'user-1';
const SESSION_ID = 'session-1';

function makeSession(overrides: Partial<GameSession> = {}): GameSession {
  return {
    id: SESSION_ID,
    userId: USER_ID,
    status: 'IN_PROGRESS',
    state: {},
    lastActiveAt: new Date('2026-01-01T10:00:00Z'),
    lastHeartbeatAt: new Date('2026-01-01T10:00:00Z'),
    closeReason: null,
    suspendedAt: null,
    totalMoves: 0,
    hintsUsed: 0,
    duration: 0,
    replayLog: [],
    shareCode: null,
    isSpectatorAllowed: false,
    createdAt: new Date('2026-01-01T10:00:00Z'),
    updatedAt: new Date('2026-01-01T10:00:00Z'),
    ...overrides,
  };
}

function makeHarness(options?: {
  timezone?: string;
  limitMinutes?: number | null;
  reminderIntervalMinutes?: number;
  session?: GameSession;
  records?: DailyPlaytime[];
}) {
  const user = {
    id: USER_ID,
    timezone: options?.timezone ?? 'UTC',
    dailyPlaytimeLimitMinutes: options?.limitMinutes ?? null,
  } as User;
  let session = options?.session ?? makeSession();
  const records = options?.records ?? [];
  const userRepository = {
    findOne: jest.fn().mockResolvedValue(user),
  };
  const sessionRepository = {
    findOne: jest.fn(() => Promise.resolve(session)),
    save: jest.fn((saved: GameSession) => Promise.resolve(saved)),
  };
  const dailyPlaytimeRepository = {
    findOne: jest
      .fn()
      .mockImplementation(
        (options: { where: { userId: string; calendarDate?: string } }) => {
          if (options.where.calendarDate) {
            return Promise.resolve(
              records.find(
                (record) =>
                  record.userId === options.where.userId &&
                  record.calendarDate === options.where.calendarDate,
              ) ?? null,
            );
          }
          return Promise.resolve(
            [...records].sort(
              (left, right) =>
                right.lastActivityAt.getTime() - left.lastActivityAt.getTime(),
            )[0] ?? null,
          );
        },
      ),
    create: jest.fn((record: Partial<DailyPlaytime>) =>
      Object.assign(new DailyPlaytime(), record),
    ),
    save: jest.fn((record: DailyPlaytime) => {
      const index = records.findIndex(
        (existing) =>
          existing.userId === record.userId &&
          existing.calendarDate === record.calendarDate,
      );
      if (index === -1) records.push(record);
      else records[index] = record;
      return Promise.resolve(record);
    }),
  };
  const repositories = new Map<unknown, object>([
    [User, userRepository],
    [GameSession, sessionRepository],
    [DailyPlaytime, dailyPlaytimeRepository],
  ]);
  const manager = {
    getRepository: jest.fn((entity: unknown) => repositories.get(entity)),
  };
  const dataSource = {
    getRepository: manager.getRepository,
    transaction: jest.fn(
      <T>(callback: (transactionManager: EntityManager) => Promise<T>) =>
        callback(manager as unknown as EntityManager),
    ),
  } as unknown as DataSource;
  const createNotification = jest
    .fn<Promise<Notification | null>, [CreateNotificationInput]>()
    .mockResolvedValue(null);
  const notificationsService = {
    create: createNotification,
  } as unknown as NotificationsService;
  const service = (() => {
    const envName = 'PLAYTIME_BREAK_REMINDER_INTERVAL_MINUTES';
    const previousValue = process.env[envName];
    try {
      if (options?.reminderIntervalMinutes === undefined) {
        delete process.env[envName];
      } else {
        process.env[envName] = String(options.reminderIntervalMinutes);
      }
      return new PlaytimeLimitService(dataSource, notificationsService);
    } finally {
      if (previousValue === undefined) delete process.env[envName];
      else process.env[envName] = previousValue;
    }
  })();

  return {
    service,
    records,
    userRepository,
    sessionRepository,
    dailyPlaytimeRepository,
    createNotification,
    setSession(next: GameSession) {
      session = next;
    },
  };
}

describe('PlaytimeLimitService', () => {
  it('resolves local dates in the account timezone', () => {
    expect(
      getLocalCalendarDate(
        new Date('2026-01-02T07:30:00Z'),
        'America/Los_Angeles',
      ),
    ).toBe('2026-01-01');
  });

  it('rejects invalid account timezones rather than silently using UTC', () => {
    expect(() =>
      getLocalCalendarDate(new Date('2026-01-02T07:30:00Z'), 'Bad/Zone'),
    ).toThrow(BadRequestException);
  });

  it('splits heartbeat time across the account-local midnight', async () => {
    const harness = makeHarness({
      timezone: 'America/Los_Angeles',
      session: makeSession({
        lastHeartbeatAt: new Date('2026-01-02T07:59:30Z'),
      }),
    });

    await harness.service.recordActivity(
      SESSION_ID,
      USER_ID,
      new Date('2026-01-02T08:00:30Z'),
    );

    expect(
      harness.records.map(({ calendarDate, activeSeconds }) => ({
        calendarDate,
        activeSeconds,
      })),
    ).toEqual([
      { calendarDate: '2026-01-01', activeSeconds: 30 },
      { calendarDate: '2026-01-02', activeSeconds: 30 },
    ]);
  });

  it('counts account activity once when sessions overlap', async () => {
    const harness = makeHarness({
      session: makeSession({
        lastHeartbeatAt: new Date('2026-01-01T10:00:00Z'),
      }),
    });

    await harness.service.recordActivity(
      SESSION_ID,
      USER_ID,
      new Date('2026-01-01T10:00:30Z'),
    );
    harness.setSession(
      makeSession({
        id: 'session-2',
        lastHeartbeatAt: new Date('2026-01-01T10:00:10Z'),
      }),
    );
    await harness.service.recordActivity(
      'session-2',
      USER_ID,
      new Date('2026-01-01T10:00:40Z'),
    );

    expect(harness.records[0].activeSeconds).toBe(40);
  });

  it('bounds time credited after a stale heartbeat', async () => {
    const harness = makeHarness({
      session: makeSession({
        lastHeartbeatAt: new Date('2026-01-01T10:00:00Z'),
      }),
    });

    await harness.service.recordActivity(
      SESSION_ID,
      USER_ID,
      new Date('2026-01-01T10:05:00Z'),
    );

    expect(harness.records[0].activeSeconds).toBe(60);
  });

  it('stops the session at the configured daily cap', async () => {
    const harness = makeHarness({
      limitMinutes: 1,
      session: makeSession({
        lastHeartbeatAt: new Date('2026-01-01T10:00:00Z'),
      }),
    });

    const result = await harness.service.recordActivity(
      SESSION_ID,
      USER_ID,
      new Date('2026-01-01T10:01:00Z'),
    );

    expect(harness.records[0].activeSeconds).toBe(60);
    expect(result.limitReached).toBe(true);
    expect(result.session).toEqual(
      expect.objectContaining({
        status: 'ABANDONED',
        closeReason: 'PLAYTIME_LIMIT',
      }),
    );
  });

  it('blocks starting a session after the account reaches its daily cap', async () => {
    const date = '2026-01-01';
    const record = {
      userId: USER_ID,
      calendarDate: date,
      activeSeconds: 60,
      lastActivityAt: new Date('2026-01-01T10:01:00Z'),
      lastReminderThresholdSeconds: 0,
    };
    const harness = makeHarness({
      limitMinutes: 1,
      records: [record],
    });

    await expect(
      harness.service.assertCanStartSession(
        USER_ID,
        new Date('2026-01-01T10:02:00Z'),
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('starts a new allowance at the next account-local calendar day', async () => {
    const record = {
      userId: USER_ID,
      calendarDate: '2026-01-01',
      activeSeconds: 60,
      lastActivityAt: new Date('2026-01-02T07:59:00Z'),
      lastReminderThresholdSeconds: 0,
    };
    const harness = makeHarness({
      timezone: 'America/Los_Angeles',
      limitMinutes: 1,
      records: [record],
    });

    await expect(
      harness.service.assertCanStartSession(
        USER_ID,
        new Date('2026-01-02T08:01:00Z'),
      ),
    ).resolves.toBeUndefined();
  });

  it('sends an idempotent break reminder when an active-time interval is crossed', async () => {
    const now = new Date('2026-01-01T11:00:00Z');
    const record = {
      userId: USER_ID,
      calendarDate: '2026-01-01',
      activeSeconds: 3590,
      lastActivityAt: new Date(now.getTime() - 60_000),
      lastReminderThresholdSeconds: 0,
    };
    const harness = makeHarness({
      reminderIntervalMinutes: 60,
      records: [record],
      session: makeSession({
        lastHeartbeatAt: new Date(now.getTime() - 60_000),
      }),
    });

    await harness.service.recordActivity(SESSION_ID, USER_ID, now);
    await harness.service.recordActivity(
      SESSION_ID,
      USER_ID,
      new Date(now.getTime() + 30_000),
    );

    expect(harness.createNotification).toHaveBeenCalledTimes(1);
    expect(harness.createNotification.mock.calls[0]?.[0].deduplicationKey).toBe(
      'playtime-break:user-1:2026-01-01:3600',
    );
    expect(harness.createNotification.mock.calls[0]?.[0].data).toEqual({
      kind: 'playtime_break_reminder',
      calendarDate: '2026-01-01',
      activeMinutes: 60,
    });
    expect(harness.records[0].lastReminderThresholdSeconds).toBe(3600);
  });

  it('does not send break reminders until an interval is configured', async () => {
    const now = new Date('2026-01-01T11:00:00Z');
    const record = {
      userId: USER_ID,
      calendarDate: '2026-01-01',
      activeSeconds: 3590,
      lastActivityAt: new Date(now.getTime() - 60_000),
      lastReminderThresholdSeconds: 0,
    };
    const harness = makeHarness({
      records: [record],
      session: makeSession({
        lastHeartbeatAt: new Date(now.getTime() - 60_000),
      }),
    });

    await harness.service.recordActivity(SESSION_ID, USER_ID, now);

    expect(harness.createNotification).not.toHaveBeenCalled();
    expect(harness.records[0].lastReminderThresholdSeconds).toBe(0);
  });
});
