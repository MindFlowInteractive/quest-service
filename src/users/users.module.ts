import { Module } from '@nestjs/common';
import { AgeGatingModule } from '../compliance/age-gating.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { User } from './entities/user.entity';

@Module({
  imports: [TypeOrmModule.forFeature([User]), AgeGatingModule],
  controllers: [UsersController],
  providers: [UsersService],
})
export class UsersModule {}
