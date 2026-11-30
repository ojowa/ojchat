import { IsString, IsOptional, IsNumber, Min } from 'class-validator';

export class SubscriptionGrantDto {
  @IsString() userId: string;
  @IsString() planId: string;
  @IsOptional() @IsNumber() @Min(1) durationDays?: number;
}
