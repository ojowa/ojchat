import { IsString, IsOptional, IsArray } from 'class-validator';

export class ReportUserDto {
  @IsString() reason: string;
  @IsOptional() @IsString() description?: string;
  @IsOptional() @IsArray() evidenceUrls?: string[];
}
