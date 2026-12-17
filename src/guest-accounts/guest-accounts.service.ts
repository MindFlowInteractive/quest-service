import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, LessThan, Repository } from 'typeorm';
import * as bcrypt from 'bcrypt';
import { v4 as uuidv4 } from 'uuid';
import { User } from '../auth/entities/user.entity';
import { Role } from '../auth/entities/role.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { BCRYPT_SALT_ROUNDS, UserRole } from '../auth/constants';
import { AuthService } from '../auth/auth.service';
import { AgeBand, CreateGuestSessionDto } from './dto/create-guest-session.dto';
import { ConfirmGuestUpgradeDto, RequestGuestUpgradeDto } from './dto/guest-upgrade.dto';
import {
  GuestAccountAction,
  GuestAccountAudit,
} from './entities/guest-account-audit.entity';
import { UserProgress } from '../user-progress/entities/user-progress.entity';
import { UserPuzzleCompletion } from '../users/entities/user-puzzle-completion.entity';
import { PlayerLoginStreak } from '../daily-login-rewards/entities/player-login-streak.entity';
import { PlayerLoginRewardClaim } from '../daily-login-rewards/entities/player-login-reward-claim.entity';
import { DailyChallengeCompletion } from '../daily-challenges/entities/daily-challenge-completion.entity';
import { WalletBalanceHistory } from '../wallet/entities/wallet-balance-history.entity';

const GUEST_TTL_DAYS = 30;

type MergeCounts = {
  userProgress: { kept: number; moved: number };
  puzzleCompletions: { moved: number; skippedDuplicates: number };
  loginStreaks: { merged: number; moved: number };
  loginRewardClaims: { moved: number; skippedDuplicates: number };
  dailyChallengeCompletions: { moved: number; skippedDuplicates: number };
  walletBalanceHistory: { moved: number };
};

@Injectable()
export class GuestAccountsService {
  private readonly logger = new Logger(GuestAccountsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly authService: AuthService,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    @InjectRepository(Role)
    private readonly rolesRepository: Repository<Role>,
    @InjectRepository(RefreshToken)
    private readonly refreshTokensRepository: Repository<RefreshToken>,
    @InjectRepository(GuestAccountAudit)
    private readonly auditRepository: Repository<GuestAccountAudit>,
  ) {}

  async createGuestSession(dto: CreateGuestSessionDto) {
    const guestRole = await this.ensureRole(UserRole.GUEST);
    const guestId = uuidv4();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + GUEST_TTL_DAYS * 24 * 60 * 60 * 1000);

    const guest = this.usersRepository.create({
      email: null,
      password: null,
      isVerified: false,
      isGuest: true,
      guestExpiresAt: expiresAt,
      role: guestRole,
      ageBand: dto.ageBand ?? AgeBand.AGE_18_PLUS,
      metadata: {
        guest: true,
        displayName: dto.displayName ?? `Guest-${guestId.slice(0, 8)}`,
        createdBy: 'guest-session',
      },
    } as any);

    const saved = await this.usersRepository.save(guest);

    await this.auditRepository.save(
      this.auditRepository.create({
        guestUserId: saved.id,
        action: GuestAccountAction.GUEST_CREATED,
        metadata: {
          guestExpiresAt: expiresAt.toISOString(),
          ageBand: saved.ageBand,
        },
      }),
    );

    const tokens = await this.authService.generateTokens(saved);
    return {
      guestId: saved.id,
      expiresAt: expiresAt.toISOString(),
      ...tokens,
      user: { id: saved.id, isGuest: true, ageBand: saved.ageBand },
    };
  }

  async requestUpgrade(userId: string, dto: RequestGuestUpgradeDto) {
    const guest = await this.getActiveGuest(userId);
    const email = dto.email.toLowerCase();

    const existing = await this.usersRepository.findOne({ where: { email } as any });
    if (existing) {
      return {
        requiresMerge: true,
        message:
          'This email is already associated with an account. Use the merge preview/confirm flow to merge guest progress.',
        email,
      };
    }

    const verificationToken = uuidv4();
    const hashedPassword = await bcrypt.hash(dto.password, BCRYPT_SALT_ROUNDS);
    guest.email = email;
    (guest as any).password = hashedPassword;
    guest.verificationToken = verificationToken;
    guest.isVerified = false;
    await this.usersRepository.save(guest);

    this.logger.log(`Guest upgrade verification token for ${email}: ${verificationToken}`);

    return {
      requiresMerge: false,
      message: 'Verification required. Confirm the emailed token to complete upgrade.',
      verificationToken,
    };
  }

  async confirmUpgrade(userId: string, dto: ConfirmGuestUpgradeDto) {
    const guest = await this.usersRepository.findOne({
      where: { id: userId } as any,
      relations: ['role'],
    });
    if (!guest || !(guest as any).isGuest) {
      throw new NotFoundException('Guest account not found');
    }
    if (!guest.verificationToken || guest.verificationToken !== dto.token) {
      throw new BadRequestException('Invalid or expired verification token.');
    }
    if (!guest.email || !guest.password) {
      throw new BadRequestException('No pending upgrade credential found.');
    }

    const existing = await this.usersRepository.findOne({ where: { email: guest.email } as any });
    if (existing && existing.id !== guest.id) {
      throw new ConflictException('Email is already linked to another account. Use merge flow instead.');
    }

    const userRole = await this.ensureRole(UserRole.USER);
    guest.role = userRole;
    (guest as any).roleId = (userRole as any).id;
    guest.isGuest = false;
    guest.isVerified = true;
    guest.verificationToken = undefined;
    guest.guestUpgradedAt = new Date();
    guest.guestExpiresAt = null as any;
    await this.usersRepository.save(guest);

    await this.revokeAllRefreshTokensForUser(guest.id);
    await this.auditRepository.save(
      this.auditRepository.create({
        guestUserId: guest.id,
        targetUserId: guest.id,
        action: GuestAccountAction.GUEST_UPGRADED,
        metadata: { email: guest.email },
      }),
    );

    const tokens = await this.authService.generateTokens(guest);
    return {
      message: 'Guest account upgraded successfully.',
      ...tokens,
      user: { id: guest.id, email: guest.email, isGuest: false },
    };
  }

  async previewMerge(userId: string, email: string, password: string) {
    const guest = await this.getActiveGuest(userId);
    const target = await this.authenticateTarget(email, password);
    if (target.id === guest.id) throw new BadRequestException('Cannot merge an account into itself.');

    const report = await this.buildMergeReport(guest.id, target.id);
    await this.auditRepository.save(
      this.auditRepository.create({
        guestUserId: guest.id,
        targetUserId: target.id,
        action: GuestAccountAction.GUEST_MERGE_PREVIEW,
        metadata: report as any,
      }),
    );

    return { dryRun: true, guestId: guest.id, targetUserId: target.id, ...report };
  }

  async mergeGuest(userId: string, email: string, password: string) {
    const guest = await this.getActiveGuest(userId);
    const target = await this.authenticateTarget(email, password);
    if (target.id === guest.id) throw new BadRequestException('Cannot merge an account into itself.');

    const report = await this.dataSource.transaction(async (manager) => {
      const counts = await this.applyMerge(manager, guest.id, target.id);

      await manager.getRepository(User).update(
        { id: guest.id } as any,
        {
          isGuest: false,
          email: guest.email ?? (`merged+${guest.id}@guest.local` as any),
          guestExpiresAt: new Date(),
          guestUpgradedAt: new Date(),
          verificationToken: null as any,
        } as any,
      );
      await manager
        .getRepository(RefreshToken)
        .update({ userId: guest.id, isRevoked: false } as any, { isRevoked: true } as any);

      await manager.getRepository(GuestAccountAudit).save(
        manager.getRepository(GuestAccountAudit).create({
          guestUserId: guest.id,
          targetUserId: target.id,
          action: GuestAccountAction.GUEST_MERGED,
          metadata: counts as any,
        }),
      );

      return counts;
    });

    return { merged: true, guestId: guest.id, targetUserId: target.id, report };
  }

  async getMergeReportForPlayer(userId: string) {
    const audit = await this.auditRepository.findOne({
      where: [
        { guestUserId: userId, action: GuestAccountAction.GUEST_MERGED },
        { targetUserId: userId, action: GuestAccountAction.GUEST_MERGED },
      ] as any,
      order: { createdAt: 'DESC' } as any,
    });
    if (!audit) throw new NotFoundException('No merge report found');
    return audit;
  }

  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanupExpiredGuests() {
    const now = new Date();
    const expired = await this.usersRepository.find({
      where: { isGuest: true, guestExpiresAt: LessThan(now) } as any,
      take: 200,
    });
    if (expired.length === 0) return { cleaned: 0 };

    let cleaned = 0;
    for (const guest of expired) {
      try {
        await this.dataSource.transaction(async (manager) => {
          await manager
            .getRepository(RefreshToken)
            .update({ userId: guest.id, isRevoked: false } as any, { isRevoked: true } as any);
          await manager.getRepository(GuestAccountAudit).save(
            manager.getRepository(GuestAccountAudit).create({
              guestUserId: guest.id,
              action: GuestAccountAction.GUEST_EXPIRED,
              metadata: { expiredAt: guest.guestExpiresAt },
            }),
          );
          await manager.getRepository(User).softDelete({ id: guest.id } as any);
        });
        cleaned++;
      } catch (err) {
        this.logger.error(`Failed to cleanup guest ${guest.id}: ${(err as Error).message}`);
      }
    }
    this.logger.log(`Cleaned up ${cleaned} expired guest accounts`);
    return { cleaned };
  }

  private async getActiveGuest(userId: string): Promise<User> {
    const guest = await this.usersRepository.findOne({ where: { id: userId } as any, relations: ['role'] });
    if (!guest || !(guest as any).isGuest) throw new ForbiddenException('Active guest account required');
    if (guest.guestExpiresAt && guest.guestExpiresAt < new Date()) throw new ForbiddenException('Guest account has expired');
    return guest;
  }

  private async authenticateTarget(email: string, password: string): Promise<User> {
    const target = await this.usersRepository.findOne({
      where: { email: email.toLowerCase() } as any,
      select: ['id', 'email', 'password', 'isGuest', 'isVerified'] as any,
      relations: ['role'],
    } as any);
    if (!target || (target as any).isGuest || !target.password) {
      throw new UnauthorizedException('Target account credentials are invalid');
    }
    const ok = await bcrypt.compare(password, target.password);
    if (!ok) throw new UnauthorizedException('Target account credentials are invalid');
    if (!target.isVerified) throw new ForbiddenException('Target account email is not verified');
    return target as User;
  }

  private async ensureRole(name: UserRole): Promise<Role> {
    let role = await this.rolesRepository.findOne({ where: { name } as any });
    if (!role) {
      role = this.rolesRepository.create({ name, description: `${name} role` } as any);
      role = await this.rolesRepository.save(role);
    }
    return role;
  }

  private async revokeAllRefreshTokensForUser(userId: string) {
    await this.refreshTokensRepository.update({ userId, isRevoked: false } as any, { isRevoked: true } as any);
  }

  private async buildMergeReport(guestId: string, targetId: string): Promise<{ rules: Record<string, string>; counts: MergeCounts }> {
    const manager = this.dataSource.manager;
    const guestProgress = await manager.getRepository(UserProgress).findOne({ where: { userId: guestId } as any });
    const targetProgress = await manager.getRepository(UserProgress).findOne({ where: { userId: targetId } as any });

    const guestCompletions = await manager.getRepository(UserPuzzleCompletion).find({ where: { user: { id: guestId } } as any, relations: ['puzzle'] });
    const targetCompletions = await manager.getRepository(UserPuzzleCompletion).find({ where: { user: { id: targetId } } as any, relations: ['puzzle'] });
    const targetCompletionKeys = new Set(targetCompletions.map((c: any) => `${c.puzzle?.id ?? 'unknown'}:${c.puzzleVersionId ?? 'none'}`));
    let completionDupes = 0;
    for (const c of guestCompletions as any[]) {
      const key = `${c.puzzle?.id ?? 'unknown'}:${c.puzzleVersionId ?? 'none'}`;
      if (targetCompletionKeys.has(key)) completionDupes++;
    }

    const guestStreaks = await manager.getRepository(PlayerLoginStreak).find({ where: { userId: guestId } as any });
    const targetStreaks = await manager.getRepository(PlayerLoginStreak).find({ where: { userId: targetId } as any });
    const targetStreakSet = new Set(targetStreaks.map((s: any) => s.calendarId));

    const guestClaims = await manager.getRepository(PlayerLoginRewardClaim).find({ where: { userId: guestId } as any });
    const targetClaims = await manager.getRepository(PlayerLoginRewardClaim).find({ where: { userId: targetId } as any });
    const targetClaimSet = new Set(targetClaims.map((c: any) => `${c.calendarId}:${c.calendarDate}`));

    const guestDaily = await manager.getRepository(DailyChallengeCompletion).find({ where: { user: { id: guestId } } as any, relations: ['dailyChallenge'] });
    const targetDaily = await manager.getRepository(DailyChallengeCompletion).find({ where: { user: { id: targetId } } as any, relations: ['dailyChallenge'] });
    const targetDailySet = new Set(targetDaily.map((c: any) => c.dailyChallenge?.id));

    const guestWalletHistory = await manager.getRepository(WalletBalanceHistory).count({ where: { publicKey: guestId } as any }).catch(() => 0);

    const counts: MergeCounts = {
      userProgress: { kept: 1, moved: guestProgress && !targetProgress ? 1 : 0 },
      puzzleCompletions: { moved: guestCompletions.length - completionDupes, skippedDuplicates: completionDupes },
      loginStreaks: {
        merged: guestStreaks.filter((s: any) => targetStreakSet.has(s.calendarId)).length,
        moved: guestStreaks.filter((s: any) => !targetStreakSet.has(s.calendarId)).length,
      },
      loginRewardClaims: {
        moved: guestClaims.filter((c: any) => !targetClaimSet.has(`${c.calendarId}:${c.calendarDate}`)).length,
        skippedDuplicates: guestClaims.filter((c: any) => targetClaimSet.has(`${c.calendarId}:${c.calendarDate}`)).length,
      },
      dailyChallengeCompletions: {
        moved: guestDaily.filter((c: any) => !targetDailySet.has(c.dailyChallenge?.id)).length,
        skippedDuplicates: guestDaily.filter((c: any) => targetDailySet.has(c.dailyChallenge?.id)).length,
      },
      walletBalanceHistory: { moved: Number(guestWalletHistory) || 0 },
    };

    return {
      rules: {
        completions: 'Keep higher-value completion records; skip duplicate puzzle completions.',
        currencyAndItems: 'Sum transferable numeric progress/counters and move unique claim records; wallet balance history rows are re-keyed to target owner.',
        conflicts: 'No existing account progress is overwritten; guest-only records are attached to target.',
      },
      counts,
    };
  }

  private async applyMerge(manager: any, guestId: string, targetId: string): Promise<MergeCounts> {
    const report = await this.buildMergeReport(guestId, targetId);

    const progressRepo = manager.getRepository(UserProgress);
    const guestProgress = await progressRepo.findOne({ where: { userId: guestId } as any });
    const targetProgress = await progressRepo.findOne({ where: { userId: targetId } as any });
    if (guestProgress && !targetProgress) {
      guestProgress.userId = targetId;
      (guestProgress as any).user = { id: targetId };
      await progressRepo.save(guestProgress);
    } else if (guestProgress && targetProgress) {
      targetProgress.xp = (targetProgress.xp || 0) + (guestProgress.xp || 0);
      targetProgress.level = Math.max(targetProgress.level || 1, guestProgress.level || 1);
      targetProgress.puzzlesCompleted = Math.max(targetProgress.puzzlesCompleted || 0, guestProgress.puzzlesCompleted || 0);
      targetProgress.currentStreak = Math.max(targetProgress.currentStreak || 0, guestProgress.currentStreak || 0);
      targetProgress.streakDays = Math.max(targetProgress.streakDays || 0, guestProgress.streakDays || 0);
      const solved = new Set([...(targetProgress.solvedPuzzles || []), ...(guestProgress.solvedPuzzles || [])].filter(Boolean));
      targetProgress.solvedPuzzles = Array.from(solved);
      const gStats: any = guestProgress.questChainStats || {};
      const tStats: any = targetProgress.questChainStats || {};
      targetProgress.questChainStats = {
        totalChainsCompleted: Math.max(tStats.totalChainsCompleted || 0, gStats.totalChainsCompleted || 0),
        currentChains: Array.from(new Set([...(tStats.currentChains || []), ...(gStats.currentChains || [])])),
        bestCompletionTimes: { ...(gStats.bestCompletionTimes || {}), ...(tStats.bestCompletionTimes || {}) },
        totalChainScore: (tStats.totalChainScore || 0) + (gStats.totalChainScore || 0),
      };
      if (guestProgress.lastPuzzleCompletedAt && (!targetProgress.lastPuzzleCompletedAt || guestProgress.lastPuzzleCompletedAt > targetProgress.lastPuzzleCompletedAt)) {
        targetProgress.lastPuzzleCompletedAt = guestProgress.lastPuzzleCompletedAt;
      }
      targetProgress.achievementFirstWin = targetProgress.achievementFirstWin || guestProgress.achievementFirstWin;
      targetProgress.achievementStreakMaster = targetProgress.achievementStreakMaster || guestProgress.achievementStreakMaster;
      await progressRepo.save(targetProgress);
      await progressRepo.delete({ id: guestProgress.id } as any);
    }

    const completionRepo = manager.getRepository(UserPuzzleCompletion);
    const guestCompletions = await completionRepo.find({ where: { user: { id: guestId } } as any, relations: ['puzzle'] });
    const targetCompletions = await completionRepo.find({ where: { user: { id: targetId } } as any, relations: ['puzzle'] });
    const targetKeys = new Set(targetCompletions.map((c: any) => `${c.puzzle?.id ?? 'x'}:${c.puzzleVersionId ?? 'none'}`));
    for (const c of guestCompletions as any[]) {
      const key = `${c.puzzle?.id ?? 'x'}:${c.puzzleVersionId ?? 'none'}`;
      if (targetKeys.has(key)) {
        await completionRepo.delete({ id: c.id } as any);
      } else {
        c.user = { id: targetId } as any;
        await completionRepo.save(c);
        targetKeys.add(key);
      }
    }

    const streakRepo = manager.getRepository(PlayerLoginStreak);
    const guestStreaks = await streakRepo.find({ where: { userId: guestId } as any });
    for (const gs of guestStreaks as any[]) {
      const ts = await streakRepo.findOne({ where: { userId: targetId, calendarId: gs.calendarId } as any });
      if (!ts) {
        gs.userId = targetId;
        await streakRepo.save(gs);
      } else {
        ts.totalClaims = (ts.totalClaims || 0) + (gs.totalClaims || 0);
        ts.currentDay = Math.max(ts.currentDay || 1, gs.currentDay || 1);
        if (gs.lastClaimDate && (!ts.lastClaimDate || gs.lastClaimDate > ts.lastClaimDate)) ts.lastClaimDate = gs.lastClaimDate;
        await streakRepo.save(ts);
        await streakRepo.delete({ id: gs.id } as any);
      }
    }

    const claimRepo = manager.getRepository(PlayerLoginRewardClaim);
    const guestClaims = await claimRepo.find({ where: { userId: guestId } as any });
    for (const gc of guestClaims as any[]) {
      const existing = await claimRepo.findOne({ where: { userId: targetId, calendarDate: gc.calendarDate } as any });
      if (existing) await claimRepo.delete({ id: gc.id } as any);
      else { gc.userId = targetId; await claimRepo.save(gc); }
    }

    const dailyRepo = manager.getRepository(DailyChallengeCompletion);
    const guestDaily = await dailyRepo.find({ where: { user: { id: guestId } } as any, relations: ['dailyChallenge'] });
    for (const gd of guestDaily as any[]) {
      const challengeId = gd.dailyChallenge?.id;
      if (!challengeId) continue;
      const existing = await dailyRepo.findOne({ where: { user: { id: targetId }, dailyChallenge: { id: challengeId } } as any, relations: ['dailyChallenge'] });
      if (existing) {
        existing.score = Math.max(existing.score || 0, gd.score || 0);
        existing.completionTime = Math.min(existing.completionTime || gd.completionTime, gd.completionTime || existing.completionTime);
        await dailyRepo.save(existing);
        await dailyRepo.delete({ id: gd.id } as any);
      } else {
        gd.user = { id: targetId } as any;
        await dailyRepo.save(gd);
      }
    }

    const wbRepo = manager.getRepository(WalletBalanceHistory);
    await wbRepo.update({ publicKey: guestId } as any, { publicKey: targetId } as any).catch(() => undefined);

    return report.counts;
  }
}
