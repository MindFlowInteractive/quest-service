import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CreatorSuspensionController } from './controllers/creator-suspension.controller';
import { CreatorStrike } from './entities/creator-strike.entity';
import { CreatorSuspension } from './entities/creator-suspension.entity';
import { CreatorSuspensionAppeal } from './entities/creator-suspension-appeal.entity';
import { CreatorSuspensionService } from './services/creator-suspension.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      CreatorStrike,
      CreatorSuspension,
      CreatorSuspensionAppeal,
    ]),
  ],
  controllers: [CreatorSuspensionController],
  providers: [CreatorSuspensionService],
  exports: [CreatorSuspensionService],
})
export class ModerationModule {}
