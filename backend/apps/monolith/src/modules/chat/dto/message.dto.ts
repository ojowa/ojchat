import { IsString, IsOptional, IsIn, IsNumber } from 'class-validator';

export class MessageDto {
  @IsString() content: string;
  @IsOptional()
  @IsString()
  @IsIn(['text', 'image', 'video', 'voice', 'audio', 'gif'])
  type?: string;
  @IsOptional() @IsString() mediaUrl?: string;
  @IsOptional() @IsNumber() duration?: number;
}
