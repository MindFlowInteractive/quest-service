import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum GuestAccountAction {
  GUEST_CREATED = 'guest_created',
  GUEST_UPGRADED = 'guest_upgraded',
  GUEST_MERGE_PREVIEW = 'guest_merge_preview',
  GUEST_MERGED = 'guest_merged',
  GUEST_EXPIRED = 'guest_expired',
}

@Entity('guest_account_audits')
export class GuestAccountAudit {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  guestUserId?: string | null;

  @Column({ type: 'uuid', nullable: true })
  @Index()
  targetUserId?: string | null;

  @Column({ type: 'enum', enum: GuestAccountAction })
  @Index()
  action: GuestAccountAction;

  @Column({ type: 'jsonb', default: {} })
  metadata: Record<string, unknown>;

  @CreateDateColumn()
  createdAt: Date;
}
