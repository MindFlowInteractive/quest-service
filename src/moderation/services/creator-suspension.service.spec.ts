import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { CreatorStrike } from '../entities/creator-strike.entity';
import {
  CreatorSuspension,
  SuspensionStatus,
} from '../entities/creator-suspension.entity';
import { CreatorSuspensionAppeal } from '../entities/creator-suspension-appeal.entity';
import { AppealStatus } from '../enums/moderation.enums';
import { CreatorSuspensionService } from './creator-suspension.service';

describe('CreatorSuspensionService', () => {
  let service: CreatorSuspensionService;

  const mockStrikeRepo = {
    create: jest.fn((dto) => ({ id: 'strike-1', ...dto })),
    save: jest.fn(async (entity) => entity),
    count: jest.fn(),
  };

  const mockSuspensionRepo = {
    create: jest.fn((dto) => ({ id: 'susp-1', ...dto })),
    save: jest.fn(async (entity) => entity),
    findOne: jest.fn(),
    find: jest.fn(),
  };

  const mockAppealRepo = {
    create: jest.fn((dto) => ({ id: 'appeal-1', ...dto })),
    save: jest.fn(async (entity) => entity),
    findOne: jest.fn(),
  };

  const mockConfigService = {
    get: jest.fn((key: string, defaultValue: number) => defaultValue),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CreatorSuspensionService,
        { provide: getRepositoryToken(CreatorStrike), useValue: mockStrikeRepo },
        {
          provide: getRepositoryToken(CreatorSuspension),
          useValue: mockSuspensionRepo,
        },
        {
          provide: getRepositoryToken(CreatorSuspensionAppeal),
          useValue: mockAppealRepo,
        },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    service = module.get<CreatorSuspensionService>(CreatorSuspensionService);
  });

  describe('recordStrike & threshold suspension', () => {
    it('does not suspend below threshold', async () => {
      mockStrikeRepo.count.mockResolvedValue(2);
      mockSuspensionRepo.findOne.mockResolvedValue(null);

      const result = await service.recordStrike('user-1', 'Spam puzzle');

      expect(result.activeStrikesInWindow).toBe(2);
      expect(result.suspension).toBeNull();
      expect(mockSuspensionRepo.save).not.toHaveBeenCalled();
    });

    it('applies temporary suspension when strike threshold is reached', async () => {
      mockStrikeRepo.count.mockResolvedValue(3);
      mockSuspensionRepo.findOne.mockResolvedValue(null);

      const result = await service.recordStrike('user-1', 'Repeated violations');

      expect(result.activeStrikesInWindow).toBe(3);
      expect(result.suspension).not.toBeNull();
      expect(result.suspension?.status).toBe(SuspensionStatus.ACTIVE);
      expect(result.suspension?.strikeCount).toBe(3);
      expect(mockSuspensionRepo.save).toHaveBeenCalledTimes(1);
    });
  });

  describe('assertCanPublish & automatic expiry', () => {
    it('allows publishing when not suspended', async () => {
      mockSuspensionRepo.findOne.mockResolvedValue(null);

      await expect(service.assertCanPublish('user-1')).resolves.toBeUndefined();
    });

    it('blocks publishing while suspension is active', async () => {
      const future = new Date(Date.now() + 60 * 60 * 1000);
      mockSuspensionRepo.findOne.mockResolvedValue({
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.ACTIVE,
        expiresAt: future,
      });

      await expect(service.assertCanPublish('user-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('automatically expires suspension and allows publishing when past expiresAt', async () => {
      const past = new Date(Date.now() - 1000);
      const suspension = {
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.ACTIVE,
        expiresAt: past,
      };
      mockSuspensionRepo.findOne.mockResolvedValue(suspension);

      await expect(service.assertCanPublish('user-1')).resolves.toBeUndefined();
      expect(suspension.status).toBe(SuspensionStatus.EXPIRED);
      expect(mockSuspensionRepo.save).toHaveBeenCalledWith(suspension);
    });

    it('batch-expires all active suspensions past expiresAt', async () => {
      const past = new Date(Date.now() - 1000);
      const expiredList = [
        { id: 's1', status: SuspensionStatus.ACTIVE, expiresAt: past },
        { id: 's2', status: SuspensionStatus.ACTIVE, expiresAt: past },
      ];
      mockSuspensionRepo.find.mockResolvedValue(expiredList);

      const count = await service.expireSuspensions();

      expect(count).toBe(2);
      expect(expiredList[0].status).toBe(SuspensionStatus.EXPIRED);
      expect(expiredList[1].status).toBe(SuspensionStatus.EXPIRED);
      expect(mockSuspensionRepo.save).toHaveBeenCalledWith(expiredList);
    });
  });

  describe('appeals & moderator decisions', () => {
    it('submits an appeal for an active suspension', async () => {
      mockSuspensionRepo.findOne.mockResolvedValue({
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.ACTIVE,
      });
      mockAppealRepo.findOne.mockResolvedValue(null);

      const appeal = await service.submitAppeal(
        'susp-1',
        'user-1',
        'I fixed the puzzle content and reviewed the guidelines.',
      );

      expect(appeal.status).toBe(AppealStatus.PENDING);
      expect(mockAppealRepo.save).toHaveBeenCalled();
    });

    it('rejects appeal submission from another user', async () => {
      mockSuspensionRepo.findOne.mockResolvedValue({
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.ACTIVE,
      });

      await expect(
        service.submitAppeal('susp-1', 'user-2', 'Not my suspension'),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects appeal submission for non-active suspension', async () => {
      mockSuspensionRepo.findOne.mockResolvedValue({
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.EXPIRED,
      });

      await expect(
        service.submitAppeal('susp-1', 'user-1', 'Already expired'),
      ).rejects.toThrow(BadRequestException);
    });

    it('lifts suspension when moderator accepts appeal', async () => {
      const appeal = {
        id: 'appeal-1',
        suspensionId: 'susp-1',
        userId: 'user-1',
        status: AppealStatus.PENDING,
      };
      const suspension = {
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.ACTIVE,
        liftedAt: null,
        liftedById: null,
      };
      mockAppealRepo.findOne.mockResolvedValue(appeal);
      mockSuspensionRepo.findOne.mockResolvedValue(suspension);

      const result = await service.resolveAppeal(
        'appeal-1',
        'mod-1',
        AppealStatus.ACCEPTED,
        'Valid explanation',
      );

      expect(result.appeal.status).toBe(AppealStatus.ACCEPTED);
      expect(result.suspension.status).toBe(SuspensionStatus.LIFTED);
      expect(result.suspension.liftedById).toBe('mod-1');
    });

    it('keeps suspension active when moderator rejects appeal', async () => {
      const appeal = {
        id: 'appeal-1',
        suspensionId: 'susp-1',
        userId: 'user-1',
        status: AppealStatus.PENDING,
      };
      const suspension = {
        id: 'susp-1',
        userId: 'user-1',
        status: SuspensionStatus.ACTIVE,
      };
      mockAppealRepo.findOne.mockResolvedValue(appeal);
      mockSuspensionRepo.findOne.mockResolvedValue(suspension);

      const result = await service.resolveAppeal(
        'appeal-1',
        'mod-1',
        AppealStatus.REJECTED,
        'Violations confirmed',
      );

      expect(result.appeal.status).toBe(AppealStatus.REJECTED);
      expect(result.suspension.status).toBe(SuspensionStatus.ACTIVE);
    });

    it('throws NotFoundException when appeal does not exist', async () => {
      mockAppealRepo.findOne.mockResolvedValue(null);

      await expect(
        service.resolveAppeal('missing', 'mod-1', AppealStatus.ACCEPTED),
      ).rejects.toThrow(NotFoundException);
    });
  });
});
