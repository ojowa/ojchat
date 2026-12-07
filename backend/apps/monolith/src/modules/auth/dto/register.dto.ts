import {
  IsEmail,
  IsOptional,
  IsString,
  MinLength,
  MaxLength,
  Matches,
  IsIn,
} from 'class-validator';
import {
  PASSWORD_COMPLEXITY_REGEX,
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PASSWORD_POLICY_MESSAGE,
} from '../password-policy';

export class RegisterDto {
  @IsEmail() email?: string;
  @IsOptional() @IsString() phone?: string;
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  @MaxLength(PASSWORD_MAX_LENGTH)
  @Matches(PASSWORD_COMPLEXITY_REGEX, { message: PASSWORD_POLICY_MESSAGE })
  password: string;
  @IsOptional() @IsString() fullName?: string;
  @IsOptional() @IsString() dateOfBirth?: string;
  @IsOptional() @IsString() @IsIn(['male', 'female', 'other']) gender?: string;
  @IsOptional() @IsString() deviceId?: string;
  @IsOptional() @IsString() platform?: string;
  @IsOptional() @IsString() osVersion?: string;
  @IsOptional() @IsString() appVersion?: string;
  @IsOptional() @IsString() referralCode?: string;
  @IsOptional() @IsString() avatarUrl?: string;
}
