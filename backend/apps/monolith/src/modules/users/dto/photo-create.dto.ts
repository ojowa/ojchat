import { IsString, IsOptional, IsNumber } from 'class-validator';

export class PhotoCreateDto {
  @IsString() url: string;
  @IsOptional() @IsString() thumbnailUrl?: string;
  @IsOptional() @IsNumber() order?: number;
  @IsOptional() @IsString() isPrimary?: boolean;
}
