import { IsString, IsOptional } from 'class-validator';

export class BiometricLoginDto {
  @IsString() credentialId: string;
  @IsString() signature: string;
  @IsString() challenge: string;
}
