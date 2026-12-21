import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity('creator_strikes')
@Index(['userId', 'createdAt'])
export class CreatorStrike {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @Column({ type: 'text' })
  reason: string;

  @Column({ type: 'uuid', nullable: true })
  flagId: string | null;

  @Column({ type: 'uuid', nullable: true })
  issuedById: string | null;

  @Column({ type: 'boolean', default: false })
  reverted: boolean;

  @Column({ type: 'timestamp', nullable: true })
  revertedAt: Date | null;

  @CreateDateColumn()
  createdAt: Date;
}
