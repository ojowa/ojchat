import { IsString, IsOptional } from 'class-validator';

export class RefreshDto {
  @IsString() refreshToken: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @IsString() platform?: string;
  @IsOptional() @IsString() osVersion?: string;
  @IsOptional() @IsString() appVersion?: string;
}
