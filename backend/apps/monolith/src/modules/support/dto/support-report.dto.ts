import { IsString, IsOptional } from 'class-validator';

export class SupportReportDto {
  @IsString() _userId: string;
  @IsString() category: string;
  @IsOptional() @IsString() description?: string;
}
