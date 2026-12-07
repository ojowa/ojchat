import { IsString, IsUUID, Length, Matches, MinLength } from 'class-validator';

export class PasswordResetDto {
  @IsUUID() userId: string;
  @IsString() @Length(64, 64) @Matches(/^[a-f0-9]{64}$/) token: string;
  @IsString() @MinLength(8) newPassword: string;
}
