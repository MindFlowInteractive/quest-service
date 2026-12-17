import { IsEnum, IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export enum AgeBand {
  UNDER_13 = 'UNDER_13',
  AGE_13_17 = 'AGE_13_17',
  AGE_18_PLUS = 'AGE_18_PLUS',
}

export class CreateGuestSessionDto {
  @ApiPropertyOptional({ description: 'Optional display name for the guest' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  displayName?: string;

  @ApiPropertyOptional({
    enum: AgeBand,
    description: 'Age band captured at guest start (defaults to AGE_18_PLUS for legacy clients)',
  })
  @IsOptional()
  @IsEnum(AgeBand)
  ageBand?: AgeBand;
}
