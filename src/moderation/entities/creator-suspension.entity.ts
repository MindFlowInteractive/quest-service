import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  Index,
} from 'typeorm';

export enum SuspensionStatus {
  ACTIVE = 'ACTIVE',
  EXPIRED = 'EXPIRED',
  LIFTED = 'LIFTED',
}

@Entity('creator_suspensions')
@Index(['userId', 'status'])
@Index(['status', 'expiresAt'])
export class CreatorSuspension {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({
    type: 'enum',
    enum: SuspensionStatus,
    default: SuspensionStatus.ACTIVE,
  })
  status: SuspensionStatus;

  @Column({ type: 'int' })
  strikeCount: number;

  @Column({ type: 'timestamp' })
  startsAt: Date;

  @Column({ type: 'timestamp' })
  expiresAt: Date;

  @Column({ type: 'timestamp', nullable: true })
  liftedAt: Date | null;

  @Column({ type: 'uuid', nullable: true })
  liftedById: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
