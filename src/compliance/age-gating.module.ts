import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../auth/entities/user.entity';
import { AgeGatingGuard } from './age-gating.guard';

@Module({
  imports: [TypeOrmModule.forFeature([User])],
  providers: [AgeGatingGuard],
  exports: [AgeGatingGuard, TypeOrmModule],
})
export class AgeGatingModule {}
