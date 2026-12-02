import { IsString, MaxLength } from 'class-validator';

export class UpdateMomentDto {
  @IsString()
  @MaxLength(300)
  caption: string;
}
