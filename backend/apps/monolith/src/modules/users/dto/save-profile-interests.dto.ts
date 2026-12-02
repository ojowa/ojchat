import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';

export class SaveProfileInterestsDto {
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique()
  @IsUUID('4', { each: true })
  interestIds: string[];
}
