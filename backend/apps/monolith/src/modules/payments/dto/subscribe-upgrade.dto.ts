import { IsString } from 'class-validator';

export class SubscribeUpgradeDto {
  @IsString() newPlanId: string;
}
