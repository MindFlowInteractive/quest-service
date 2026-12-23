import { GUARDS_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { PuzzlesController } from './puzzles.controller';
import { AdminPuzzlesController } from '../admin/controllers/admin-puzzles.controller';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { ROLES_KEY, UserRole } from '../auth/constants';

const reflector = new Reflector();

function guardsOf(handler: (...args: any[]) => any) {
  return Reflect.getMetadata(GUARDS_METADATA, handler) ?? [];
}

function rolesOf(handler: (...args: any[]) => any) {
  return reflector.get<UserRole[]>(ROLES_KEY, handler);
}

function contextFor(handler: (...args: any[]) => any, user: any) {
  return {
    getHandler: () => handler,
    getClass: () => PuzzlesController,
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
  } as any;
}

describe('Puzzle archival - access and visibility', () => {
  let puzzlesService: any;
  let controller: PuzzlesController;

  beforeEach(() => {
    puzzlesService = {
      findAll: jest.fn().mockResolvedValue({ puzzles: [], total: 0 }),
      archive: jest.fn().mockResolvedValue({ id: 'puzzle-1', title: 'P' }),
      restore: jest.fn().mockResolvedValue({ id: 'puzzle-1', title: 'P' }),
      bulkUpdate: jest.fn().mockResolvedValue({ updated: 1 }),
      findOneForAdmin: jest.fn().mockResolvedValue({ id: 'puzzle-1' }),
    };
    controller = new PuzzlesController(
      puzzlesService,
      {} as any,
      {} as any,
      {} as any,
    );
  });

  describe('admin-only endpoints', () => {
    const adminOnly: Array<keyof PuzzlesController> = [
      'archive',
      'restore',
      'bulkUpdate',
    ];

    it.each(adminOnly)('%s requires a signed-in admin', (name) => {
      const handler = PuzzlesController.prototype[name] as any;

      expect(guardsOf(handler)).toEqual([JwtAuthGuard, RolesGuard]);
      expect(rolesOf(handler)).toEqual([UserRole.ADMIN]);
    });

    it('lets admins through and turns other roles away', () => {
      const guard = new RolesGuard(reflector);
      const handler = PuzzlesController.prototype.archive;

      expect(
        guard.canActivate(
          contextFor(handler, { id: 'a', role: { name: UserRole.ADMIN } }),
        ),
      ).toBe(true);
      expect(
        guard.canActivate(
          contextFor(handler, { id: 'u', role: { name: UserRole.USER } }),
        ),
      ).toBe(false);
      expect(guard.canActivate(contextFor(handler, undefined))).toBe(false);
    });

    it('records the signed-in admin as the archiver', async () => {
      await controller.archive('puzzle-1', { user: { id: 'admin-1' } });

      expect(puzzlesService.archive).toHaveBeenCalledWith(
        'puzzle-1',
        'admin-1',
      );
    });

    it('records the signed-in admin as the restorer', async () => {
      await controller.restore('puzzle-1', { user: { id: 'admin-1' } });

      expect(puzzlesService.restore).toHaveBeenCalledWith(
        'puzzle-1',
        'admin-1',
      );
    });

    it('keeps the admin puzzle controller locked to admins', () => {
      expect(guardsOf(AdminPuzzlesController as any)).toEqual([
        JwtAuthGuard,
        RolesGuard,
      ]);
      expect(reflector.get(ROLES_KEY, AdminPuzzlesController)).toEqual([
        UserRole.ADMIN,
      ]);
    });
  });

  describe('player listing', () => {
    it('ignores isArchived so players cannot list archived puzzles', async () => {
      await controller.findAll({ isArchived: true, search: 'x' } as any);

      expect(puzzlesService.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ search: 'x', isArchived: undefined }),
      );
    });
  });

  describe('admin read', () => {
    it('reads an archived puzzle through the admin controller', async () => {
      const admin = new AdminPuzzlesController(puzzlesService, {} as any);

      await admin.findOne('puzzle-1');

      expect(puzzlesService.findOneForAdmin).toHaveBeenCalledWith('puzzle-1');
    });
  });
});
