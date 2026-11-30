import { IsArray, IsOptional, IsString, IsNumber, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';

class PhotoOrderDto {
  @IsString() id: string;
  @IsNumber() order: number;
}

export class PhotoOrderDtoList {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PhotoOrderDto)
  orders: PhotoOrderDto[];
}
