import { IsString, IsOptional, IsIn } from 'class-validator';

export class NotificationTrackDto {
  @IsString() notificationId: string;
  @IsString() userId: string;
  @IsString() type: string = '';
  @IsString() title: string = '';
  @IsString() body: string = '';
  @IsOptional() @IsString() @IsIn(['push', 'email', 'in_app']) channel?: string;
  @IsOptional() @IsString() platform?: string;
  @IsOptional() metadata?: Record<string, unknown>;
}
