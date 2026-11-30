import { IsEmail, IsString } from 'class-validator';

export class PasswordForgotDto {
  @IsEmail() email: string;
}
