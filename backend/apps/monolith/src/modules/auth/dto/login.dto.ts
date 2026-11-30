import { IsString, IsOptional, MinLength } from 'class-validator';

export class LoginDto {
  @IsString() identifier: string;
  @IsString() @MinLength(1) password: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @IsString() platform?: string;
  @IsOptional() @IsString() osVersion?: string;
  @IsOptional() @IsString() appVersion?: string;
}
