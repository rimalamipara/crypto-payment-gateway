import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";

/** Image as a base64 data URL (about 1 MB after decoding) or an https link. Re-checked in KycService. */
const MAX_IMAGE_CHARS = 1_400_000;

export class SubmitKycDto {
  @ApiProperty({ type: String }) @IsString() @MaxLength(120)
  fullName!: string;

  @ApiProperty({ type: String, example: "1990-05-31" })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  dateOfBirth!: string;

  @ApiProperty({ type: String, example: "IN" }) @Matches(/^[A-Z]{2}$/)
  country!: string;

  @ApiProperty({ enum: ["passport", "national_id", "driving_license"] })
  @IsIn(["passport", "national_id", "driving_license"])
  docType!: string;

  @ApiProperty({ type: String }) @IsString() @MaxLength(64)
  docNumber!: string;

  @ApiProperty({ type: String }) @IsString() @MaxLength(MAX_IMAGE_CHARS)
  docFrontUrl!: string;

  @ApiPropertyOptional({ type: String }) @IsOptional() @IsString() @MaxLength(MAX_IMAGE_CHARS)
  docBackUrl?: string;

  @ApiProperty({ type: String }) @IsString() @MaxLength(MAX_IMAGE_CHARS)
  selfieUrl!: string;
}

export class RejectKycDto {
  @ApiProperty({ type: String }) @IsString() @MaxLength(500)
  reason!: string;
}
