import { IsString, IsOptional } from 'class-validator';

export class OtpVerifyDto {
  @IsString() identifier: string;
  @IsString() code: string;
  @IsString() purpose: string;
}
