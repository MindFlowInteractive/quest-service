import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { GuestAccountsController } from './guest-accounts.controller';
import { GuestAccountsService } from './guest-accounts.service';
import { GuestAccountAudit } from './entities/guest-account-audit.entity';
import { User } from '../auth/entities/user.entity';
import { Role } from '../auth/entities/role.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, Role, RefreshToken, GuestAccountAudit]),
    AuthModule,
  ],
  controllers: [GuestAccountsController],
  providers: [GuestAccountsService],
  exports: [GuestAccountsService],
})
export class GuestAccountsModule {}
