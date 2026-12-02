import { ApiProperty } from "@nestjs/swagger";
import { IsString, Matches, MinLength } from "class-validator";

export class EmailVerifyDto {
  @ApiProperty({ type: String, example: "123456" })
  @Matches(/^\d{6}$/)
  code!: string;
}

export class FirebasePhoneDto {
  @ApiProperty({ type: String, description: "Firebase ID token after the SMS code was confirmed in the browser" })
  @IsString()
  @MinLength(20)
  idToken!: string;
}
