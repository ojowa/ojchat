import { IsString, IsOptional, IsIn, IsNotEmpty } from 'class-validator';

export class PresignedUrlDto {
  @IsString() filename: string;
  @IsOptional() @IsString() @IsIn(['image', 'video', 'audio']) mediaType?: string = 'image';
  @IsString() @IsNotEmpty() contentType: string;
}
