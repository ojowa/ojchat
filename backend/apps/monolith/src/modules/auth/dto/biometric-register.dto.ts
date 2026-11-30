import { IsString, IsOptional } from 'class-validator';

export class BiometricRegisterDto {
  @IsString() deviceId: string;
  @IsString() biometricType: string;
  @IsString() publicKey: string;
  @IsString() credentialId: string;
}
