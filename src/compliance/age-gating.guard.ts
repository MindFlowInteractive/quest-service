import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { User } from '../auth/entities/user.entity';
import { AGE_RESTRICTED_FEATURE_KEY } from './age-gating.decorator';
import { isFeatureAllowed, AgeRestrictedFeature } from './age-gating.policy';

@Injectable()
export class AgeGatingGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const feature = this.reflector.getAllAndOverride<AgeRestrictedFeature>(
      AGE_RESTRICTED_FEATURE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!feature) return true;

    const req = context.switchToHttp().getRequest();
    const userPayload = req.user;
    let userId = userPayload?.userId ?? userPayload?.id ?? userPayload?.sub;

    // Wallet-session based endpoints attach req.walletSession instead of JWT user.
    if (!userId && req.walletSession?.publicKey) {
      // Wallet sessions are not tied to a user row in this codebase; default to most restrictive unknown.
      // If a userId is later attached to the session, enforce from DB.
      const sessionUserId = req.walletSession.userId;
      if (sessionUserId) userId = sessionUserId;
      else {
        // No user identity to evaluate age band; deny restricted actions for safety.
        throw new ForbiddenException('Authenticated user context required for age-gated feature');
      }
    }

    if (!userId) {
      throw new ForbiddenException('Authentication required');
    }

    // Prefer ageBand on JWT payload if present; fall back to DB (auditable source of truth).
    let ageBand = userPayload?.ageBand as string | undefined;
    if (!ageBand) {
      const user = await this.usersRepository.findOne({ where: { id: userId } as any });
      ageBand = (user as any)?.ageBand ?? 'AGE_18_PLUS';
      if (userPayload) userPayload.ageBand = ageBand;
    }

    if (!isFeatureAllowed(ageBand, feature)) {
      throw new ForbiddenException(
        `Feature "${feature}" is not available for age band ${ageBand ?? 'UNKNOWN'}.`,
      );
    }

    return true;
  }
}
