import { IsString, IsOptional, IsIn } from 'class-validator';

export class DeviceRegisterDto {
  @IsString() token: string;
  @IsOptional() @IsString() @IsIn(['ios', 'android', 'web']) platform?: string;
  @IsOptional() @IsString() deviceId?: string;
}
