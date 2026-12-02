import { IsString, IsOptional, IsIn, IsNumber } from 'class-validator';

export class MessageDto {
  /**
   * Client-generated message id (uuid). The mobile outbox replays a send
   * whose HTTP response was lost, so the server must recognise the retry
   * instead of inserting a duplicate row (audit C3).
   */
  @IsOptional() @IsString() id?: string;
  @IsString() content: string;
  @IsOptional()
  @IsString()
  @IsIn([
    'text',
    'image',
    'video',
    'voice',
    'audio',
    'gif',
    'call',
    'video_call',
    'voice_call',
    'missed_call',
  ])
  type?: string;
  @IsOptional() @IsString() mediaUrl?: string;
  @IsOptional() @IsNumber() duration?: number;
}
