import { IsString, IsOptional, IsIn } from 'class-validator';

export class VerificationReviewDto {
  @IsString() @IsIn(['approved', 'rejected']) action: string;
  @IsOptional() @IsString() reason?: string;
}
