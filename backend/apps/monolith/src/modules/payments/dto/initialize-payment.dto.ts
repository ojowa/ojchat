import { IsString, IsOptional, IsNumber } from 'class-validator';

export class InitializePaymentDto {
  @IsNumber() amount: number;
  @IsString() purpose: string;
  @IsOptional() @IsString() currency?: string;
  @IsOptional() metadata?: Record<string, unknown>;
}
