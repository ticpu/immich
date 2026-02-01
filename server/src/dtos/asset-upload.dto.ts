import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, Matches, Min } from 'class-validator';
import { AssetVisibility } from 'src/enum';
import { Optional, ValidateBoolean, ValidateDate, ValidateEnum, ValidateUUID } from 'src/validation';

export class CreateAssetUploadDto {
  @ApiProperty({ description: 'SHA1 checksum of the complete file (40-char hex or 28-char base64)' })
  @IsNotEmpty()
  @IsString()
  @Matches(/^([0-9a-fA-F]{40}|[A-Za-z0-9+/]{27}=)$/, { message: 'fileChecksum must be a 40-char hex or 28-char base64 SHA1' })
  fileChecksum!: string;

  @ApiProperty({ description: 'Total file size in bytes' })
  @IsInt()
  @Min(1)
  @Type(() => Number)
  fileSize!: number;

  @ApiProperty({ description: 'Original filename' })
  @IsNotEmpty()
  @IsString()
  fileName!: string;

  @ApiPropertyOptional({ description: 'Chunk size in bytes (default: 50MB)' })
  @Optional()
  @IsInt()
  @Min(1)
  @Type(() => Number)
  chunkSize?: number;

  @ApiProperty({ description: 'Device asset ID' })
  @IsNotEmpty()
  @IsString()
  deviceAssetId!: string;

  @ApiProperty({ description: 'Device ID' })
  @IsNotEmpty()
  @IsString()
  deviceId!: string;

  @ValidateDate({ description: 'File creation date' })
  fileCreatedAt!: Date;

  @ValidateDate({ description: 'File modification date' })
  fileModifiedAt!: Date;

  @ValidateBoolean({ optional: true, description: 'Mark as favorite' })
  isFavorite?: boolean;

  @ValidateEnum({ enum: AssetVisibility, name: 'AssetVisibility', description: 'Asset visibility', optional: true })
  visibility?: AssetVisibility;

  @ValidateUUID({ optional: true, description: 'Live photo video ID' })
  livePhotoVideoId?: string;

  @ApiPropertyOptional({ description: 'Duration (for videos)' })
  @Optional()
  @IsString()
  duration?: string;
}

export class AssetUploadResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  chunksExpected!: number;

  @ApiProperty()
  chunkSize!: number;
}

export class AssetUploadChunkResponseDto {
  @ApiProperty()
  index!: number;

  @ApiProperty()
  chunksReceived!: number;

  @ApiProperty()
  chunksExpected!: number;
}

export class AssetUploadStatusDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  fileName!: string;

  @ApiProperty()
  fileSize!: number;

  @ApiProperty()
  chunkSize!: number;

  @ApiProperty()
  chunksReceived!: number;

  @ApiProperty()
  chunksExpected!: number;

  @ApiProperty()
  createdAt!: Date;
}
