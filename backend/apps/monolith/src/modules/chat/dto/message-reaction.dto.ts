import { IsString } from 'class-validator';

export class MessageReactionDto {
  @IsString() emoji: string;
}
