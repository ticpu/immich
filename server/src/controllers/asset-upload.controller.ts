import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import { ApiHeader, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Endpoint, HistoryBuilder } from 'src/decorators';
import { AssetMediaResponseDto } from 'src/dtos/asset-media-response.dto';
import {
  AssetUploadChunkResponseDto,
  AssetUploadResponseDto,
  AssetUploadStatusDto,
  CreateAssetUploadDto,
} from 'src/dtos/asset-upload.dto';
import { AuthDto } from 'src/dtos/auth.dto';
import { ApiTag, ImmichHeader, Permission, RouteKey } from 'src/enum';
import { Auth, Authenticated } from 'src/middleware/auth.guard';
import { AssetUploadService } from 'src/services/asset-upload.service';

@ApiTags(ApiTag.Assets)
@Controller(RouteKey.Asset)
export class AssetUploadController {
  constructor(private service: AssetUploadService) {}

  @Post('upload')
  @Authenticated({ permission: Permission.AssetUpload })
  @ApiResponse({ status: 200, description: 'Asset is a duplicate', type: AssetMediaResponseDto })
  @ApiResponse({ status: 201, description: 'Upload session created', type: AssetUploadResponseDto })
  @Endpoint({
    summary: 'Create chunked upload session',
    description: 'Creates a new chunked upload session. Returns duplicate info if the file already exists.',
    history: new HistoryBuilder().added('v1'),
  })
  createSession(
    @Auth() auth: AuthDto,
    @Body() dto: CreateAssetUploadDto,
  ): Promise<AssetUploadResponseDto | AssetMediaResponseDto> {
    return this.service.createSession(auth, dto);
  }

  @Put('upload/:id/chunks/:index')
  @Authenticated({ permission: Permission.AssetUpload })
  @ApiHeader({
    name: ImmichHeader.Checksum,
    description: 'SHA1 checksum of the chunk for verification',
    required: false,
  })
  @ApiResponse({ status: 200, description: 'Chunk received', type: AssetUploadChunkResponseDto })
  @Endpoint({
    summary: 'Upload chunk',
    description: 'Uploads a single chunk of data for a chunked upload session. Body is raw application/octet-stream.',
    history: new HistoryBuilder().added('v1'),
  })
  @HttpCode(HttpStatus.OK)
  receiveChunk(
    @Auth() auth: AuthDto,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('index', ParseIntPipe) index: number,
    @Req() req: Request,
  ): Promise<AssetUploadChunkResponseDto> {
    const checksum = req.headers[ImmichHeader.Checksum.toLowerCase()] as string | undefined;
    return this.service.receiveChunk(auth, id, index, req, checksum);
  }

  @Post('upload/:id/finalize')
  @Authenticated({ permission: Permission.AssetUpload })
  @ApiResponse({ status: 201, description: 'Asset created', type: AssetMediaResponseDto })
  @Endpoint({
    summary: 'Finalize chunked upload',
    description: 'Assembles all uploaded chunks into the final file and creates the asset.',
    history: new HistoryBuilder().added('v1'),
  })
  finalize(
    @Auth() auth: AuthDto,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AssetMediaResponseDto> {
    return this.service.finalize(auth, id);
  }

  @Get('upload/:id')
  @Authenticated({ permission: Permission.AssetUpload })
  @ApiResponse({ status: 200, description: 'Upload session status', type: AssetUploadStatusDto })
  @Endpoint({
    summary: 'Get upload session status',
    description: 'Returns the current status of a chunked upload session, useful for resuming interrupted uploads.',
    history: new HistoryBuilder().added('v1'),
  })
  getStatus(
    @Auth() auth: AuthDto,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AssetUploadStatusDto> {
    return this.service.getStatus(auth, id);
  }

  @Delete('upload/:id')
  @Authenticated({ permission: Permission.AssetUpload })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Endpoint({
    summary: 'Cancel chunked upload',
    description: 'Cancels a chunked upload session and deletes all temporary files.',
    history: new HistoryBuilder().added('v1'),
  })
  cancel(
    @Auth() auth: AuthDto,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    return this.service.cancel(auth, id);
  }
}
