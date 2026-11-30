import { IsString } from 'class-validator';

export class PhotoLikeDto {
  @IsString() profileId: string;
}
