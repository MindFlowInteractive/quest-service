import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { GuestAccountsService } from './guest-accounts.service';
import { User } from '../auth/entities/user.entity';
import { Role } from '../auth/entities/role.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { GuestAccountAudit } from './entities/guest-account-audit.entity';
import { AuthService } from '../auth/auth.service';
import { AgeBand } from './dto/create-guest-session.dto';

describe('GuestAccountsService', () => {
  let service: GuestAccountsService;
  let usersRepo: any;
  let rolesRepo: any;
  let refreshRepo: any;
  let auditRepo: any;
  let authService: any;
  let dataSource: any;

  beforeEach(async () => {
    usersRepo = {
      create: jest.fn((v) => v),
      save: jest.fn(async (v) => ({ id: 'guest-1', ...v })),
      findOne: jest.fn(),
      find: jest.fn(),
      update: jest.fn(),
      softDelete: jest.fn(),
    };
    rolesRepo = { findOne: jest.fn(), create: jest.fn((v) => v), save: jest.fn(async (v) => ({ id: 1, ...v })) };
    refreshRepo = { update: jest.fn() };
    auditRepo = { create: jest.fn((v) => v), save: jest.fn(async (v) => v), findOne: jest.fn() };
    authService = { generateTokens: jest.fn(async () => ({ accessToken: 'a', refreshToken: 'r' })) };
    dataSource = { manager: {}, transaction: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GuestAccountsService,
        { provide: DataSource, useValue: dataSource },
        { provide: AuthService, useValue: authService },
        { provide: getRepositoryToken(User), useValue: usersRepo },
        { provide: getRepositoryToken(Role), useValue: rolesRepo },
        { provide: getRepositoryToken(RefreshToken), useValue: refreshRepo },
        { provide: getRepositoryToken(GuestAccountAudit), useValue: auditRepo },
      ],
    }).compile();

    service = module.get(GuestAccountsService);
  });

  it('creates a guest session with unique id and expiry', async () => {
    rolesRepo.findOne.mockResolvedValue({ id: 9, name: 'guest' });

    const result = await service.createGuestSession({ displayName: 'Visitor', ageBand: AgeBand.UNDER_13 });

    expect(usersRepo.create).toHaveBeenCalled();
    const created = usersRepo.create.mock.calls[0][0];
    expect(created.isGuest).toBe(true);
    expect(created.email).toBeNull();
    expect(created.ageBand).toBe(AgeBand.UNDER_13);
    expect(created.guestExpiresAt).toBeInstanceOf(Date);
    expect(result.guestId).toBe('guest-1');
    expect(result.accessToken).toBe('a');
    expect(auditRepo.save).toHaveBeenCalled();
  });

  it('returns requiresMerge when upgrade email already belongs to an account', async () => {
    usersRepo.findOne
      .mockResolvedValueOnce({ id: 'guest-1', isGuest: true, guestExpiresAt: new Date(Date.now() + 100000) }) // getActiveGuest
      .mockResolvedValueOnce({ id: 'existing-user', email: 'taken@example.com' }); // existing email

    const res = await service.requestUpgrade('guest-1', { email: 'taken@example.com', password: 'Password123!' });

    expect(res.requiresMerge).toBe(true);
    expect(usersRepo.save).not.toHaveBeenCalled();
  });

  it('builds merge report with duplicate completion detection', async () => {
    const guestProgress = { userId: 'g', xp: 10, level: 2, puzzlesCompleted: 3, currentStreak: 1, streakDays: 1, solvedPuzzles: ['p1'], questChainStats: {} };
    const targetProgress = { userId: 't', xp: 20, level: 3, puzzlesCompleted: 4, currentStreak: 2, streakDays: 2, solvedPuzzles: ['p2'], questChainStats: {} };

    const makeRepo = (data: any) => ({
      findOne: jest.fn(async () => data.findOne),
      find: jest.fn(async () => data.find ?? []),
      count: jest.fn(async () => data.count ?? 0),
    });

    const repos = new Map<any, any>([
      [ (service as any).dataSource.manager.constructor, null ],
    ]);

    (service as any).dataSource.manager = {
      getRepository: (entity: any) => {
        if (entity.name === 'UserProgress') return makeRepo({ findOne: guestProgress });
        if (entity.name === 'UserPuzzleCompletion') {
          return {
            find: jest.fn()
              .mockResolvedValueOnce([{ puzzle: { id: 'p1' }, puzzleVersionId: 'v1' }, { puzzle: { id: 'p2' }, puzzleVersionId: 'v2' }]) // guest
              .mockResolvedValueOnce([{ puzzle: { id: 'p2' }, puzzleVersionId: 'v2' }]), // target
            findOne: jest.fn(),
          };
        }
        if (entity.name === 'PlayerLoginStreak') {
          return { find: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]) };
        }
        if (entity.name === 'PlayerLoginRewardClaim') {
          return { find: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]) };
        }
        if (entity.name === 'DailyChallengeCompletion') {
          return { find: jest.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([]) };
        }
        if (entity.name === 'WalletBalanceHistory') {
          return { count: jest.fn().mockResolvedValue(0) };
        }
        return makeRepo({ find: [], findOne: null, count: 0 });
      },
    };

    // override buildMergeReport dependencies by stubbing internal call through direct method access
    // easier: call and assert structure by mocking manager.getRepository based on entity
    const manager: any = {
      getRepository: (entity: any) => {
        const name = entity?.name;
        if (name === 'UserProgress') {
          return { findOne: jest.fn().mockResolvedValueOnce(guestProgress).mockResolvedValueOnce(targetProgress) };
        }
        if (name === 'UserPuzzleCompletion') {
          return { find: jest.fn()
            .mockResolvedValueOnce([{ puzzle: { id: 'p1' }, puzzleVersionId: 'v1' }, { puzzle: { id: 'p2' }, puzzleVersionId: 'v2' }])
            .mockResolvedValueOnce([{ puzzle: { id: 'p2' }, puzzleVersionId: 'v2' }]) };
        }
        if (name === 'PlayerLoginStreak') return { find: jest.fn().mockResolvedValueOnce([{ calendarId: 'c1' }]).mockResolvedValueOnce([{ calendarId: 'c1' }]) };
        if (name === 'PlayerLoginRewardClaim') return { find: jest.fn().mockResolvedValueOnce([{ calendarId: 'c1', calendarDate: '2026-01-01' }]).mockResolvedValueOnce([{ calendarId: 'c1', calendarDate: '2026-01-01' }]) };
        if (name === 'DailyChallengeCompletion') return { find: jest.fn().mockResolvedValueOnce([{ dailyChallenge: { id: 'd1' } }]).mockResolvedValueOnce([{ dailyChallenge: { id: 'd1' } }]) };
        if (name === 'WalletBalanceHistory') return { count: jest.fn().mockResolvedValue(2) };
        return { findOne: jest.fn(), find: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0) };
      },
    };
    (service as any).dataSource.manager = manager;

    const report = await (service as any).buildMergeReport('g', 't');

    expect(report.counts.puzzleCompletions.skippedDuplicates).toBe(1);
    expect(report.counts.puzzleCompletions.moved).toBe(1);
    expect(report.counts.loginRewardClaims.skippedDuplicates).toBe(1);
    expect(report.counts.dailyChallengeCompletions.skippedDuplicates).toBe(1);
    expect(report.rules.completions).toContain('higher-value');
  });
});
