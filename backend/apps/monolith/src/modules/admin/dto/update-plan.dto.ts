import { IsOptional, IsString, IsNumber, IsBoolean, IsArray, Min } from 'class-validator';

export class UpdatePlanDto {
  @IsOptional() @IsString() name?: string;
  @IsOptional() @IsString() displayName?: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsString() tagline?: string;
  @IsOptional() @IsBoolean() isPopular?: boolean;
  @IsOptional() @IsNumber() @Min(0) priceMonthly?: number;
  @IsOptional() @IsNumber() @Min(0) priceYearly?: number;
  @IsOptional() @IsString() currency?: string;
  @IsOptional() @IsArray() features?: string[];
  @IsOptional() @IsNumber() @Min(0) dailyLikes?: number;
  @IsOptional() @IsNumber() @Min(0) dailySuperLikes?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsNumber() @Min(0) sortOrder?: number;
}
