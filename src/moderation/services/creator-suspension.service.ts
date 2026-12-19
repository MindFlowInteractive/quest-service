import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { CreatorStrike } from '../entities/creator-strike.entity';
import {
  CreatorSuspension,
  SuspensionStatus,
} from '../entities/creator-suspension.entity';
import { CreatorSuspensionAppeal } from '../entities/creator-suspension-appeal.entity';
import { AppealStatus } from '../enums/moderation.enums';

@Injectable()
export class CreatorSuspensionService {
  private readonly logger = new Logger(CreatorSuspensionService.name);

  constructor(
    @InjectRepository(CreatorStrike)
    private readonly strikeRepository: Repository<CreatorStrike>,
    @InjectRepository(CreatorSuspension)
    private readonly suspensionRepository: Repository<CreatorSuspension>,
    @InjectRepository(CreatorSuspensionAppeal)
    private readonly appealRepository: Repository<CreatorSuspensionAppeal>,
    private readonly configService: ConfigService,
  ) {}

  getStrikeThreshold(): number {
    return this.configService.get<number>('CREATOR_STRIKE_THRESHOLD', 3);
  }

  getRollingWindowDays(): number {
    return this.configService.get<number>('CREATOR_STRIKE_WINDOW_DAYS', 30);
  }

  getSuspensionDurationDays(): number {
    return this.configService.get<number>(
      'CREATOR_SUSPENSION_DURATION_DAYS',
      7,
    );
  }

  async recordStrike(
    userId: string,
    reason: string,
    options: { flagId?: string; issuedById?: string } = {},
  ): Promise<{
    strike: CreatorStrike;
    activeStrikesInWindow: number;
    suspension: CreatorSuspension | null;
  }> {
    const strike = this.strikeRepository.create({
      userId,
      reason,
      flagId: options.flagId ?? null,
      issuedById: options.issuedById ?? null,
      reverted: false,
      revertedAt: null,
    });
    const savedStrike = await this.strikeRepository.save(strike);

    const activeStrikesInWindow = await this.countActiveStrikesInWindow(userId);
    const threshold = this.getStrikeThreshold();

    let suspension = await this.getActiveSuspension(userId);
    if (!suspension && activeStrikesInWindow >= threshold) {
      const now = new Date();
      const expiresAt = new Date(
        now.getTime() + this.getSuspensionDurationDays() * 24 * 60 * 60 * 1000,
      );

      suspension = this.suspensionRepository.create({
        userId,
        reason: `Reached ${activeStrikesInWindow} strikes within ${this.getRollingWindowDays()}-day window`,
        status: SuspensionStatus.ACTIVE,
        strikeCount: activeStrikesInWindow,
        startsAt: now,
        expiresAt,
        liftedAt: null,
        liftedById: null,
      });
      suspension = await this.suspensionRepository.save(suspension);
      this.logger.warn(
        `Creator ${userId} suspended until ${expiresAt.toISOString()} (${activeStrikesInWindow} strikes)`,
      );
    }

    return {
      strike: savedStrike,
      activeStrikesInWindow,
      suspension,
    };
  }

  async countActiveStrikesInWindow(
    userId: string,
    now: Date = new Date(),
  ): Promise<number> {
    const windowStart = new Date(
      now.getTime() - this.getRollingWindowDays() * 24 * 60 * 60 * 1000,
    );
    return this.strikeRepository.count({
      where: {
        userId,
        reverted: false,
        createdAt: MoreThanOrEqual(windowStart),
      },
    });
  }

  async getActiveSuspension(
    userId: string,
    now: Date = new Date(),
  ): Promise<CreatorSuspension | null> {
    const suspension = await this.suspensionRepository.findOne({
      where: { userId, status: SuspensionStatus.ACTIVE },
      order: { createdAt: 'DESC' },
    });

    if (!suspension) {
      return null;
    }

    if (suspension.expiresAt <= now) {
      suspension.status = SuspensionStatus.EXPIRED;
      await this.suspensionRepository.save(suspension);
      this.logger.log(
        `Automatically expired suspension ${suspension.id} for creator ${userId}`,
      );
      return null;
    }

    return suspension;
  }

  async isCreatorSuspended(
    userId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const active = await this.getActiveSuspension(userId, now);
    return active !== null;
  }

  async assertCanPublish(
    userId: string,
    now: Date = new Date(),
  ): Promise<void> {
    const active = await this.getActiveSuspension(userId, now);
    if (active) {
      throw new ForbiddenException(
        `Publishing is temporarily suspended until ${active.expiresAt.toISOString()}`,
      );
    }
  }

  async submitAppeal(
    suspensionId: string,
    userId: string,
    reason: string,
  ): Promise<CreatorSuspensionAppeal> {
    const suspension = await this.suspensionRepository.findOne({
      where: { id: suspensionId },
    });

    if (!suspension) {
      throw new NotFoundException('Suspension not found');
    }

    if (suspension.userId !== userId) {
      throw new ForbiddenException(
        'You can only appeal your own suspension',
      );
    }

    if (suspension.status !== SuspensionStatus.ACTIVE) {
      throw new BadRequestException(
        'Only active suspensions can be appealed',
      );
    }

    const existingPending = await this.appealRepository.findOne({
      where: { suspensionId, status: AppealStatus.PENDING },
    });

    if (existingPending) {
      throw new BadRequestException(
        'A pending appeal already exists for this suspension',
      );
    }

    const appeal = this.appealRepository.create({
      suspensionId,
      userId,
      reason,
      status: AppealStatus.PENDING,
    });

    return this.appealRepository.save(appeal);
  }

  async resolveAppeal(
    appealId: string,
    moderatorId: string,
    decision: AppealStatus.ACCEPTED | AppealStatus.REJECTED,
    notes?: string,
  ): Promise<{
    appeal: CreatorSuspensionAppeal;
    suspension: CreatorSuspension;
  }> {
    const appeal = await this.appealRepository.findOne({
      where: { id: appealId },
    });

    if (!appeal) {
      throw new NotFoundException('Appeal not found');
    }

    if (
      appeal.status !== AppealStatus.PENDING &&
      appeal.status !== AppealStatus.UNDER_REVIEW
    ) {
      throw new BadRequestException('Appeal has already been resolved');
    }

    const suspension = await this.suspensionRepository.findOne({
      where: { id: appeal.suspensionId },
    });

    if (!suspension) {
      throw new NotFoundException('Associated suspension not found');
    }

    const now = new Date();
    appeal.status = decision;
    appeal.reviewerId = moderatorId;
    appeal.reviewerNotes = notes ?? null;
    appeal.resolvedAt = now;
    const savedAppeal = await this.appealRepository.save(appeal);

    if (
      decision === AppealStatus.ACCEPTED &&
      suspension.status === SuspensionStatus.ACTIVE
    ) {
      suspension.status = SuspensionStatus.LIFTED;
      suspension.liftedAt = now;
      suspension.liftedById = moderatorId;
      await this.suspensionRepository.save(suspension);
      this.logger.log(
        `Suspension ${suspension.id} lifted by moderator ${moderatorId} via appeal ${appealId}`,
      );
    }

    return { appeal: savedAppeal, suspension };
  }

  @Cron(CronExpression.EVERY_HOUR)
  async expireSuspensions(now: Date = new Date()): Promise<number> {
    const expired = await this.suspensionRepository.find({
      where: {
        status: SuspensionStatus.ACTIVE,
        expiresAt: LessThanOrEqual(now),
      },
    });

    if (expired.length === 0) {
      return 0;
    }

    for (const suspension of expired) {
      suspension.status = SuspensionStatus.EXPIRED;
    }

    await this.suspensionRepository.save(expired);
    this.logger.log(`Expired ${expired.length} creator suspension(s)`);
    return expired.length;
  }
}
