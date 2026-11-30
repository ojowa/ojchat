import { IsString, IsOptional, IsNumber } from 'class-validator';

export class VerificationRequestDto {
  @IsString() selfieUrl: string;
  @IsOptional() @IsNumber() faceWidth?: number;
  @IsOptional() @IsNumber() faceHeight?: number;
  @IsOptional() @IsNumber() faceConfidence?: number;
  @IsOptional() @IsNumber() livenessScore?: number;
  @IsOptional() @IsNumber() imageWidth?: number;
  @IsOptional() @IsNumber() imageHeight?: number;
  @IsOptional() @IsNumber() fileSize?: number;
  @IsOptional() faceLandmarks?: Record<string, unknown>;
}
