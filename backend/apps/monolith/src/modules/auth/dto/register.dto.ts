import { IsEmail, IsOptional, IsString, MinLength, IsIn } from 'class-validator';

export class RegisterDto {
  @IsEmail() email?: string;
  @IsOptional() @IsString() phone?: string;
  @IsString() @MinLength(8) password: string;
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
