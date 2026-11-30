import { IsOptional, IsString, IsIn } from 'class-validator';

export class CreateMomentDto {
  @IsOptional() @IsString() mediaUrl?: string;
  @IsOptional() @IsString() caption?: string;
  @IsOptional() @IsString() @IsIn(['image', 'video', 'text']) mediaType?: string;
}
