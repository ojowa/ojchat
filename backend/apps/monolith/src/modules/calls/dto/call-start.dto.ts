import { IsString, IsOptional, IsIn, IsUUID } from 'class-validator';

export class CallStartDto {
  @IsString() recipientId: string;
  @IsOptional() @IsString() @IsIn(['audio', 'video']) callType?: string;
  @IsOptional() @IsUUID() conversationId?: string;
}
