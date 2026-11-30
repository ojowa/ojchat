import { IsString, IsOptional, IsIn } from 'class-validator';

export class AppealReviewDto {
  @IsString() @IsIn(['approved', 'rejected']) decision: string;
  @IsOptional() @IsString() notes?: string;
}
