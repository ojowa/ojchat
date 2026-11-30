import { IsOptional, IsString } from 'class-validator';

export class CallEndDto {
  @IsOptional() @IsString() reason?: string;
}
