import { IsOptional, IsString } from 'class-validator';

export class SubscriptionCancelDto {
  @IsOptional() @IsString() reason?: string;
}
