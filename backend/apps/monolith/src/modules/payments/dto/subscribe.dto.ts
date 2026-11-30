import { IsString, IsOptional, IsIn } from 'class-validator';

export class SubscribeDto {
  @IsString() planId: string;
  @IsOptional() @IsString() @IsIn(['monthly', 'yearly']) billingPeriod?: string;
  @IsOptional() @IsString() paymentMethod?: string;
}
