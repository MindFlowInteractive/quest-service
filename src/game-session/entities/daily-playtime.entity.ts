import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('daily_playtime_records')
@Index(['userId', 'lastActivityAt'])
export class DailyPlaytime {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId: string;

  @PrimaryColumn({ name: 'calendar_date', type: 'date' })
  calendarDate: string;

  @Column({ name: 'active_seconds', type: 'int', default: 0 })
  activeSeconds: number;

  @Column({
    name: 'last_activity_at',
    type: 'timestamp with time zone',
  })
  lastActivityAt: Date;

  @Column({
    name: 'last_reminder_threshold_seconds',
    type: 'int',
    default: 0,
  })
  lastReminderThresholdSeconds: number;
}
