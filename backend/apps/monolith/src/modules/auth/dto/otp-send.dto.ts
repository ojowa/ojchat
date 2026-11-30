import { IsString, IsOptional } from 'class-validator';

export class OtpSendDto {
  @IsString() channel: string;
  @IsString() purpose: string;
  @IsString() identifier: string;
}
