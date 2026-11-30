import { IsString, IsOptional, IsIn } from 'class-validator';

export class CallStartDto {
  @IsString() recipientId: string;
  @IsOptional() @IsString() @IsIn(['audio', 'video']) callType?: string;
}
