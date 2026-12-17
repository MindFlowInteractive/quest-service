import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { GuestAccountsService } from './guest-accounts.service';
import { CreateGuestSessionDto } from './dto/create-guest-session.dto';
import { ConfirmGuestUpgradeDto, RequestGuestUpgradeDto } from './dto/guest-upgrade.dto';
import { MergeGuestDto } from './dto/merge-guest.dto';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';

interface RequestWithUser {
  user: { userId?: string; id?: string; sub?: string };
}


@ApiTags('Guest Accounts')
@Controller('auth/guest')
export class GuestAccountsController {
  constructor(private readonly guestAccountsService: GuestAccountsService) {}

  @Post('session')
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create a guest session and start playing immediately' })
  createGuestSession(@Body() dto: CreateGuestSessionDto) {
    return this.guestAccountsService.createGuestSession(dto);
  }

  @Post('upgrade/request')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Request upgrade of the current guest account to a full account' })
  requestUpgrade(@Req() req: RequestWithUser, @Body() dto: RequestGuestUpgradeDto) {
    const userId = req.user?.userId ?? req.user?.id ?? req.user?.sub ?? '';
    return this.guestAccountsService.requestUpgrade(userId, dto);
  }

  @Post('upgrade/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirm guest upgrade with verified email token' })
  confirmUpgrade(@Req() req: RequestWithUser, @Body() dto: ConfirmGuestUpgradeDto) {
    const userId = req.user?.userId ?? req.user?.id ?? req.user?.sub ?? '';
    return this.guestAccountsService.confirmUpgrade(userId, dto);
  }

  @Post('merge/preview')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Dry-run merge of guest progress into an existing account' })
  previewMerge(@Req() req: RequestWithUser, @Body() dto: MergeGuestDto) {
    const userId = req.user?.userId ?? req.user?.id ?? req.user?.sub ?? '';
    return this.guestAccountsService.previewMerge(userId, dto.email, dto.password);
  }

  @Post('merge/confirm')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Merge guest progress into an existing account' })
  merge(@Req() req: RequestWithUser, @Body() dto: MergeGuestDto) {
    const userId = req.user?.userId ?? req.user?.id ?? req.user?.sub ?? '';
    return this.guestAccountsService.mergeGuest(userId, dto.email, dto.password);
  }

  @Get('merge/report')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Get the latest merge report for the current user/guest' })
  getMergeReport(@Req() req: RequestWithUser) {
    const userId = req.user?.userId ?? req.user?.id ?? req.user?.sub ?? '';
    return this.guestAccountsService.getMergeReportForPlayer(userId);
  }
}
