import { IsOptional, IsString } from 'class-validator';

export class SubscribeCancelDto {
  @IsOptional() @IsString() reason?: string;
}
