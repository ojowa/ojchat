import { IsOptional, IsNumber, IsBoolean } from 'class-validator';

export class PassportDto {
  @IsNumber() latitude: number;
  @IsNumber() longitude: number;
  @IsBoolean() enabled: boolean;
}
