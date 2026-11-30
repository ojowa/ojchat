import { IsArray, IsOptional, IsString, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

class PromptDto {
  @IsString() question: string;
  @IsString() answer: string;
}

export class PromptsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PromptDto)
  prompts: PromptDto[];
}
