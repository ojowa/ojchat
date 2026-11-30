import { IsString } from 'class-validator';

export class ToxicityCheckDto {
  @IsString() text: string;
}
