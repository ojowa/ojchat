import { IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';
import {
  PASSWORD_COMPLEXITY_REGEX,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
} from '../password-policy';

export class PasswordResetDto {
  /** Short-lived JWT issued by POST /auth/otp/verify for purpose `password_reset`. */
  @IsString() @Length(20, 4096) resetToken: string;
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(PASSWORD_MAX_LENGTH)
  @Matches(PASSWORD_COMPLEXITY_REGEX, { message: PASSWORD_POLICY_MESSAGE })
  newPassword: string;
}
