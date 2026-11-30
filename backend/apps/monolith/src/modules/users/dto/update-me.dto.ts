import { IsOptional, IsString, IsDateString, IsIn, IsBoolean, IsNumber } from 'class-validator';

export class UpdateMeDto {
  @IsOptional() @IsString() fullName?: string;
  @IsOptional() @IsDateString() dateOfBirth?: string;
  @IsOptional() @IsString() @IsIn(['male', 'female', 'other']) gender?: string;
  @IsOptional() @IsString() phone?: string;
  @IsOptional() @IsString() email?: string;
  // Profile fields (users.service allowlists these on the profile).
  @IsOptional() @IsString() bio?: string;
  @IsOptional() @IsString() jobTitle?: string;
  @IsOptional() @IsString() company?: string;
  @IsOptional() @IsString() school?: string;
  @IsOptional() @IsString() city?: string;
  @IsOptional() @IsString() country?: string;
  @IsOptional() @IsString() relationshipGoal?: string;
  @IsOptional() @IsNumber() latitude?: number;
  @IsOptional() @IsNumber() longitude?: number;
}
