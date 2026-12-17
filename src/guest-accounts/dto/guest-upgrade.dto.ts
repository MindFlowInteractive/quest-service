import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MinLength } from 'class-validator';

export class RequestGuestUpgradeDto {
  @ApiProperty({ example: 'player@example.com' })
  @IsEmail()
  email: string;

  @ApiProperty({ example: 'StrongPass123!' })
  @IsString()
  @MinLength(6)
  password: string;
}

export class ConfirmGuestUpgradeDto {
  @ApiProperty({ description: 'Email verification token for the pending credential' })
  @IsString()
  token: string;
}
