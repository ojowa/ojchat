import { IsString, IsOptional } from 'class-validator';

export class LogoutDto {
  @IsOptional() @IsString() userId?: string;
  @IsOptional() @IsString() sessionId?: string;
  @IsOptional() @IsString() refreshToken?: string;
}
