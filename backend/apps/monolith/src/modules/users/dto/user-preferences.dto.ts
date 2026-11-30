import { IsOptional, IsString, IsNumber, IsBoolean, IsIn, Min, Max } from 'class-validator';

export class UserPreferencesDto {
  @IsOptional() @IsNumber() @Min(13) ageMin?: number;
  @IsOptional() @IsNumber() @Max(100) ageMax?: number;
  @IsOptional() @IsNumber() @Min(1) maxDistanceKm?: number;
  @IsOptional() @IsString() @IsIn(['opposite', 'same', 'everyone']) showMe?: string;
  @IsOptional() @IsBoolean() showVerifiedOnly?: boolean;
  @IsOptional() @IsBoolean() showProfilesWithPhotosOnly?: boolean;
  @IsOptional() @IsBoolean() globalDiscovery?: boolean;
  @IsOptional() @IsString() relationshipGoal?: string;
  @IsOptional() @IsNumber() minHeight?: number;
  @IsOptional() @IsNumber() maxHeight?: number;
  @IsOptional() @IsString() educationLevel?: string;
}
