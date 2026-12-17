import { Module } from '@nestjs/common';
import { AgeGatingModule } from '../compliance/age-gating.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ScheduleModule } from '@nestjs/schedule';
import { BattlePass, BattlePassTier, PlayerBattlePass } from './entities';
import { BattlePassService } from './battle-pass.service';
import { BattlePassController } from './battle-pass.controller';

@Module({
  imports: [
    AgeGatingModule,
    TypeOrmModule.forFeature([BattlePass, BattlePassTier, PlayerBattlePass]),
    ScheduleModule.forRoot(),
  ],
  controllers: [BattlePassController],
  providers: [BattlePassService],
  exports: [BattlePassService],
})
export class BattlePassModule {}
