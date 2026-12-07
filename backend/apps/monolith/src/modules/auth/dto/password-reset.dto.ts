import { IsString, IsUUID, Length, Matches, MaxLength, MinLength } from 'class-validator';
import {
  PASSWORD_COMPLEXITY_REGEX,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
} from '../password-policy';

export class PasswordResetDto {
  @IsUUID() userId: string;
  @IsString() @Length(64, 64) @Matches(/^[a-f0-9]{64}$/) token: string;
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(PASSWORD_MAX_LENGTH)
  @Matches(PASSWORD_COMPLEXITY_REGEX, { message: PASSWORD_POLICY_MESSAGE })
  newPassword: string;
}
