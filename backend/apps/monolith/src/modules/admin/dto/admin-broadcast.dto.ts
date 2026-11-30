import { IsString, IsNotEmpty, IsOptional, MaxLength, IsIn, IsArray } from 'class-validator';

export class AdminBroadcastDto {
  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  message: string;

  @IsString()
  @IsIn(['info', 'warning', 'critical'])
  type: string = 'info';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  targetUserIds?: string[];

  @IsString()
  targetAudience: string = '';
}
