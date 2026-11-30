import { IsString, IsOptional, IsArray } from 'class-validator';

export class AppealDto {
  @IsString() reason: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsArray() evidenceUrls?: string[];
}
