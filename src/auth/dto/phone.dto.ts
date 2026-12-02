import { ApiProperty } from "@nestjs/swagger";
import { Matches } from "class-validator";

import { PHONE_REGEX } from "./register.dto.ts";

export class PhoneSendDto {
  @ApiProperty({ type: String, example: "+919876543210" })
  @Matches(PHONE_REGEX)
  phone!: string;
}

export class PhoneVerifyDto extends PhoneSendDto {
  @ApiProperty({ type: String, example: "123456" })
  @Matches(/^\d{4,10}$/)
  code!: string;
}
