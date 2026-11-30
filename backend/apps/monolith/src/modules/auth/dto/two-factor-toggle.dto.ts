import { IsBoolean, IsOptional, IsString } from 'class-validator';

export class TwoFactorToggleDto {
  @IsBoolean() enabled: boolean;
  @IsOptional() @IsString() method?: string;
}
