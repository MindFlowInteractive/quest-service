import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Req,
} from '@nestjs/common';
import { IsString, MaxLength, MinLength } from 'class-validator';
import { ResolveAppealDto } from '../dto/resolve-appeal.dto';
import { CreatorSuspensionService } from '../services/creator-suspension.service';

class SubmitSuspensionAppealDto {
  @IsString()
  @MinLength(20)
  @MaxLength(2000)
  reason: string;
}

@Controller('moderation/suspensions')
export class CreatorSuspensionController {
  constructor(
    private readonly creatorSuspensionService: CreatorSuspensionService,
  ) {}

  @Get('me')
  async getMySuspension(@Req() req: any) {
    const userId = req.user?.id || req.headers['x-user-id'];
    const suspension =
      await this.creatorSuspensionService.getActiveSuspension(userId);
    return {
      suspended: suspension !== null,
      suspension,
    };
  }

  @Post(':id/appeals')
  async submitAppeal(
    @Param('id') suspensionId: string,
    @Body() dto: SubmitSuspensionAppealDto,
    @Req() req: any,
  ) {
    const userId = req.user?.id || req.headers['x-user-id'];
    return this.creatorSuspensionService.submitAppeal(
      suspensionId,
      userId,
      dto.reason,
    );
  }

  @Patch('appeals/:appealId/resolve')
  async resolveAppeal(
    @Param('appealId') appealId: string,
    @Body() dto: ResolveAppealDto,
    @Req() req: any,
  ) {
    const moderatorId = req.user?.id || req.headers['x-user-id'];
    return this.creatorSuspensionService.resolveAppeal(
      appealId,
      moderatorId,
      dto.decision,
      dto.notes,
    );
  }
}
