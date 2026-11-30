import { IsOptional, IsString } from 'class-validator';

export class SubscriptionRefundDto {
  @IsOptional() @IsString() reason?: string;
}
