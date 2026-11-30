import { IsOptional, IsString, IsBoolean, IsArray } from 'class-validator';

export class NotificationPreferencesDto {
  @IsOptional() @IsBoolean() enabled?: boolean;
  @IsOptional() @IsBoolean() pushEnabled?: boolean;
  @IsOptional() @IsBoolean() emailEnabled?: boolean;
  @IsOptional() @IsArray() categories?: string[];
}
