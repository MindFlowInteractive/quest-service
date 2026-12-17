import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { NotificationType } from '../../notifications/enums/notification-type.enum';
import { NotificationsService } from '../../notifications/services/notifications.service';
import { GameSession } from '../entities/game-session.entity';
import { DailyPlaytime } from '../entities/daily-playtime.entity';

const DEFAULT_MAX_HEARTBEAT_GAP_SECONDS = 60;

interface ActivitySegment {
  calendarDate: string;
  startAt: Date;
  endAt: Date;
  seconds: number;
}

interface BreakReminder {
  calendarDate: string;
  thresholdSeconds: number;
}

export interface PlaytimeActivityResult {
  session: GameSession;
  limitReached: boolean;
}

export function getLocalCalendarDate(date: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date);
    const value = (type: 'year' | 'month' | 'day') =>
      parts.find((part) => part.type === type)?.value;
    const year = value('year');
    const month = value('month');
    const day = value('day');

    if (!year || !month || !day) {
      throw new Error('Unable to resolve local calendar date');
    }

    return `${year}-${month}-${day}`;
  } catch {
    throw new BadRequestException(
      'Account timezone must be a valid IANA timezone',
    );
  }
}

function splitActivityInterval(
  startAt: Date,
  endAt: Date,
  timezone: string,
): ActivitySegment[] {
  const startMs = startAt.getTime();
  const endMs = endAt.getTime();
  if (endMs <= startMs) return [];

  const startDate = getLocalCalendarDate(startAt, timezone);
  const endDate = getLocalCalendarDate(endAt, timezone);
  if (startDate === endDate) {
    return [
      {
        calendarDate: startDate,
        startAt,
        endAt,
        seconds: Math.floor((endMs - startMs) / 1000),
      },
    ];
  }

  let low = startMs;
  let high = endMs;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (getLocalCalendarDate(new Date(middle), timezone) === startDate) {
      low = middle;
    } else {
      high = middle;
    }
  }

  const boundary = new Date(high);
  return [
    {
      calendarDate: startDate,
      startAt,
      endAt: boundary,
      seconds: Math.floor((high - startMs) / 1000),
    },
    {
      calendarDate: endDate,
      startAt: boundary,
      endAt,
      seconds: Math.floor((endMs - high) / 1000),
    },
  ];
}

function positiveIntegerFromEnv(
  name: string,
  fallback: number | null,
): number | null {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;

  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

@Injectable()
export class PlaytimeLimitService {
  private readonly reminderIntervalMinutes = positiveIntegerFromEnv(
    'PLAYTIME_BREAK_REMINDER_INTERVAL_MINUTES',
    null,
  );
  private readonly maxHeartbeatGapSeconds = positiveIntegerFromEnv(
    'PLAYTIME_MAX_HEARTBEAT_GAP_SECONDS',
    DEFAULT_MAX_HEARTBEAT_GAP_SECONDS,
  );

  constructor(
    private readonly dataSource: DataSource,
    private readonly notificationsService: NotificationsService,
  ) {}

  async assertCanStartSession(userId: string, now = new Date()): Promise<void> {
    const user = await this.dataSource
      .getRepository(User)
      .findOne({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const limitSeconds = this.getLimitSeconds(user);
    if (limitSeconds === null) return;

    const calendarDate = getLocalCalendarDate(now, user.timezone || 'UTC');
    const dailyPlaytime = await this.dataSource
      .getRepository(DailyPlaytime)
      .findOne({ where: { userId, calendarDate } });

    if ((dailyPlaytime?.activeSeconds ?? 0) >= limitSeconds) {
      throw new ForbiddenException('Daily playtime limit reached');
    }
  }

  async recordActivity(
    sessionId: string,
    userId: string,
    now = new Date(),
  ): Promise<PlaytimeActivityResult> {
    const result = await this.dataSource.transaction(async (manager) => {
      const user = await manager.getRepository(User).findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('User not found');

      const session = await manager.getRepository(GameSession).findOne({
        where: { id: sessionId, userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) throw new NotFoundException('Session not found');
      if (session.status !== 'IN_PROGRESS') {
        throw new ForbiddenException('Session is not active');
      }

      const timezone = user.timezone || 'UTC';
      const limitSeconds = this.getLimitSeconds(user);
      const playtimeRepository = manager.getRepository(DailyPlaytime);
      const latestRecord = await playtimeRepository.findOne({
        where: { userId },
        order: { lastActivityAt: 'DESC' },
      });
      const maxGapStart = now.getTime() - this.maxHeartbeatGapSeconds * 1000;
      const intervalStart = Math.max(
        session.lastHeartbeatAt?.getTime() ?? now.getTime(),
        latestRecord?.lastActivityAt.getTime() ?? 0,
        maxGapStart,
      );
      const segments = splitActivityInterval(
        new Date(intervalStart),
        now,
        timezone,
      );
      const reminders: BreakReminder[] = [];
      let limitReached = false;

      for (const segment of segments) {
        let dailyRecord = await playtimeRepository.findOne({
          where: { userId, calendarDate: segment.calendarDate },
        });
        if (!dailyRecord) {
          dailyRecord = playtimeRepository.create({
            userId,
            calendarDate: segment.calendarDate,
            activeSeconds: 0,
            lastActivityAt: segment.startAt,
            lastReminderThresholdSeconds: 0,
          });
        }

        const previousSeconds = dailyRecord.activeSeconds;
        const remainingSeconds =
          limitSeconds === null
            ? segment.seconds
            : Math.max(0, limitSeconds - previousSeconds);
        const creditedSeconds = Math.min(segment.seconds, remainingSeconds);
        dailyRecord.activeSeconds += creditedSeconds;
        dailyRecord.lastActivityAt = new Date(
          Math.max(
            dailyRecord.lastActivityAt.getTime(),
            segment.startAt.getTime() + creditedSeconds * 1000,
          ),
        );

        if (this.reminderIntervalMinutes !== null) {
          const reminderIntervalSeconds = this.reminderIntervalMinutes * 60;
          const reminderThresholdSeconds =
            Math.floor(dailyRecord.activeSeconds / reminderIntervalSeconds) *
            reminderIntervalSeconds;
          if (
            reminderThresholdSeconds > dailyRecord.lastReminderThresholdSeconds
          ) {
            reminders.push({
              calendarDate: segment.calendarDate,
              thresholdSeconds: reminderThresholdSeconds,
            });
          }
        }

        await playtimeRepository.save(dailyRecord);

        if (
          limitSeconds !== null &&
          dailyRecord.activeSeconds >= limitSeconds
        ) {
          limitReached = true;
          break;
        }
      }

      const currentDate = getLocalCalendarDate(now, timezone);
      const currentDay = await playtimeRepository.findOne({
        where: { userId, calendarDate: currentDate },
      });
      if (
        limitSeconds !== null &&
        (currentDay?.activeSeconds ?? 0) >= limitSeconds
      ) {
        limitReached = true;
      }

      session.lastActiveAt = now;
      session.lastHeartbeatAt = now;
      if (limitReached) {
        session.status = 'ABANDONED';
        session.closeReason = 'PLAYTIME_LIMIT';
      }
      const savedSession = await manager
        .getRepository(GameSession)
        .save(session);

      return { session: savedSession, limitReached, reminders };
    });

    for (const reminder of result.reminders) {
      await this.notificationsService.create({
        userId,
        type: NotificationType.SYSTEM,
        title: 'Time for a break',
        message: `You have played for ${Math.floor(
          reminder.thresholdSeconds / 60,
        )} minutes today. Consider taking a short break.`,
        data: {
          kind: 'playtime_break_reminder',
          calendarDate: reminder.calendarDate,
          activeMinutes: Math.floor(reminder.thresholdSeconds / 60),
        },
        deduplicationKey: `playtime-break:${userId}:${reminder.calendarDate}:${reminder.thresholdSeconds}`,
      });
      await this.advanceReminderThreshold(userId, reminder);
    }

    return {
      session: result.session,
      limitReached: result.limitReached,
    };
  }

  private getLimitSeconds(user: User): number | null {
    if (
      user.dailyPlaytimeLimitMinutes === null ||
      user.dailyPlaytimeLimitMinutes === undefined
    ) {
      return null;
    }
    return user.dailyPlaytimeLimitMinutes * 60;
  }

  private async advanceReminderThreshold(
    userId: string,
    reminder: BreakReminder,
  ): Promise<void> {
    await this.dataSource.transaction(async (manager: EntityManager) => {
      const user = await manager.getRepository(User).findOne({
        where: { id: userId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!user) throw new NotFoundException('User not found');
      const repository = manager.getRepository(DailyPlaytime);
      const record = await repository.findOne({
        where: { userId, calendarDate: reminder.calendarDate },
      });
      if (
        record &&
        record.lastReminderThresholdSeconds < reminder.thresholdSeconds
      ) {
        record.lastReminderThresholdSeconds = reminder.thresholdSeconds;
        await repository.save(record);
      }
    });
  }
}
