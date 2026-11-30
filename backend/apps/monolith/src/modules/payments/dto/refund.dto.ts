import { IsOptional, IsString } from 'class-validator';

export class RefundDto {
  @IsOptional() @IsString() reason?: string;
}
