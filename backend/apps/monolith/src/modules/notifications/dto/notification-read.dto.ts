import { IsOptional, IsString, IsArray } from 'class-validator';

export class NotificationReadDto {
  @IsOptional() @IsString() markAs?: string;
  @IsOptional() @IsArray() notificationIds?: string[];
}
