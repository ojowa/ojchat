import { IsString, IsOptional } from 'class-validator';

export class NotificationFailedDto {
  @IsString() reason: string;
}
