import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { StorageCore } from 'src/cores/storage.core';
import { AssetMediaResponseDto, AssetMediaStatus } from 'src/dtos/asset-media-response.dto';
import {
  AssetUploadChunkResponseDto,
  AssetUploadResponseDto,
  AssetUploadStatusDto,
  CreateAssetUploadDto,
} from 'src/dtos/asset-upload.dto';
import { AuthDto } from 'src/dtos/auth.dto';
import { JobName, JobStatus, Permission, QueueName, StorageFolder } from 'src/enum';
import { OnJob } from 'src/decorators';
import { AssetUploadMetadata } from 'src/schema/tables/asset-upload.table';
import { BaseService } from 'src/services/base.service';
import { UploadFile } from 'src/types';
import { fromChecksum } from 'src/utils/request';
import { mimeTypes } from 'src/utils/mime-types';
import { DateTime } from 'luxon';

const DEFAULT_CHUNK_SIZE = 50 * 1024 * 1024; // 50 MB
const MAX_CHUNK_SIZE = 200 * 1024 * 1024; // 200 MB
const MAX_FILE_SIZE = 500n * 1024n * 1024n * 1024n; // 500 GB
const MAX_CHUNKS_EXPECTED = 100_000;
const SESSION_MAX_AGE_HOURS = 24;
const BYTE_LIMIT_TOLERANCE = 1024;

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

@Injectable()
export class AssetUploadService extends BaseService {
  async createSession(auth: AuthDto, dto: CreateAssetUploadDto): Promise<AssetUploadResponseDto | AssetMediaResponseDto> {
    await this.requireAccess({
      auth,
      permission: Permission.AssetUpload,
      ids: [auth.user.id],
    });

    this.requireQuota(auth, dto.fileSize);

    const duplicate = await this.assetRepository.getUploadAssetIdByChecksum(
      auth.user.id,
      fromChecksum(dto.fileChecksum),
    );
    if (duplicate) {
      return { id: duplicate, status: AssetMediaStatus.DUPLICATE } as AssetMediaResponseDto;
    }

    const chunkSize = dto.chunkSize ?? DEFAULT_CHUNK_SIZE;

    if (chunkSize > MAX_CHUNK_SIZE) {
      throw new BadRequestException(`Chunk size exceeds maximum of ${MAX_CHUNK_SIZE} bytes`);
    }

    if (BigInt(dto.fileSize) > MAX_FILE_SIZE) {
      throw new BadRequestException(`File size exceeds maximum of ${MAX_FILE_SIZE} bytes`);
    }

    const chunksExpected = Math.ceil(dto.fileSize / chunkSize);

    if (chunksExpected > MAX_CHUNKS_EXPECTED) {
      throw new BadRequestException(`Too many chunks (${chunksExpected}), increase chunk size`);
    }

    const sessionId = this.cryptoRepository.randomUUID();
    const tempPath = join(
      StorageCore.getFolderLocation(StorageFolder.Upload, auth.user.id),
      'chunks',
      sessionId,
    );
    this.storageRepository.mkdirSync(tempPath);

    const { deviceAssetId, deviceId, fileCreatedAt, fileModifiedAt, isFavorite, visibility, livePhotoVideoId, duration } = dto;

    const metadata: AssetUploadMetadata = {
      deviceAssetId,
      deviceId,
      fileCreatedAt: fileCreatedAt.toISOString(),
      fileModifiedAt: fileModifiedAt.toISOString(),
      isFavorite,
      visibility,
      livePhotoVideoId,
      duration,
    };

    // P0-5: Clean up directory on DB insert failure
    let session;
    try {
      session = await this.assetUploadRepository.create({
        userId: auth.user.id,
        fileChecksum: fromChecksum(dto.fileChecksum),
        fileName: dto.fileName,
        fileSize: dto.fileSize,
        chunkSize: chunkSize,
        chunksExpected,
        tempPath,
        metadata,
      });
    } catch (error) {
      await this.storageRepository.unlinkDir(tempPath, { recursive: true, force: true }).catch(() => {});
      throw error;
    }

    return {
      id: session.id as string,
      chunksExpected,
      chunkSize,
    };
  }

  async receiveChunk(
    auth: AuthDto,
    sessionId: string,
    chunkIndex: number,
    stream: Readable,
    checksum?: string,
  ): Promise<AssetUploadChunkResponseDto> {
    const session = await this.assetUploadRepository.getById(sessionId);
    if (!session) {
      throw new NotFoundException('Upload session not found');
    }

    if (session.userId !== auth.user.id) {
      throw new NotFoundException('Upload session not found');
    }

    if (session.status !== 'active') {
      throw new BadRequestException('Upload session is not active');
    }

    if (chunkIndex < 0 || chunkIndex >= session.chunksExpected) {
      throw new BadRequestException(`Chunk index ${chunkIndex} is out of range [0, ${session.chunksExpected})`);
    }

    // P0-3: Compute expected size before pipeline
    const chunkSize = Number(session.chunkSize);
    const fileSize = Number(session.fileSize);
    const isLastChunk = chunkIndex === session.chunksExpected - 1;
    const expectedSize = isLastChunk ? fileSize - chunkIndex * chunkSize : chunkSize;

    const chunkPath = join(session.tempPath, String(chunkIndex));
    const tmpPath = chunkPath + '.tmp';

    const hash = createHash('sha1');
    const output = createWriteStream(tmpPath);

    // P0-3: Byte limit enforcement via transform stream
    let bytesWritten = 0;
    const limiter = new Transform({
      transform(data, _encoding, callback) {
        bytesWritten += data.length;
        if (bytesWritten > expectedSize + BYTE_LIMIT_TOLERANCE) {
          callback(new BadRequestException(
            `Chunk ${chunkIndex} exceeds expected size of ${expectedSize} bytes`,
          ));
          return;
        }
        hash.update(data);
        callback(null, data);
      },
    });

    try {
      await pipeline(stream, limiter, output);
    } catch (error) {
      output.destroy();
      await unlink(tmpPath).catch(() => {});
      throw error;
    }

    const computedChecksum = hash.digest('hex');
    if (checksum && computedChecksum !== fromChecksum(checksum).toString('hex').toLowerCase()) {
      await unlink(tmpPath).catch(() => {});
      throw new BadRequestException('Chunk checksum mismatch');
    }

    // Defense-in-depth: verify final size on disk
    const chunkStat = await stat(tmpPath);
    if (chunkStat.size !== expectedSize) {
      await unlink(tmpPath).catch(() => {});
      throw new BadRequestException(
        `Chunk ${chunkIndex} size mismatch: expected ${expectedSize}, got ${chunkStat.size}`,
      );
    }

    // P0-1: Atomic link to avoid TOCTOU race on chunksReceived
    let chunkIsNew = false;
    try {
      await link(tmpPath, chunkPath);
      chunkIsNew = true;
      await unlink(tmpPath);
    } catch (error: any) {
      if (error.code === 'EEXIST') {
        // Chunk re-upload: overwrite existing chunk
        await rename(tmpPath, chunkPath);
      } else {
        await unlink(tmpPath).catch(() => {});
        throw error;
      }
    }

    let chunksReceived: number;
    if (!chunkIsNew) {
      chunksReceived = session.chunksReceived as number;
    } else {
      const updated = await this.assetUploadRepository.incrementChunksReceived(sessionId);
      if (!updated) {
        chunksReceived = session.chunksExpected;
      } else {
        chunksReceived = updated.chunksReceived as number;
      }
    }

    return {
      index: chunkIndex,
      chunksReceived,
      chunksExpected: session.chunksExpected,
    };
  }

  async finalize(auth: AuthDto, sessionId: string): Promise<AssetMediaResponseDto> {
    // P0-2: Atomic claim via status transition
    const session = await this.assetUploadRepository.claimFinalize(sessionId);
    if (!session) {
      const existing = await this.assetUploadRepository.getById(sessionId);
      if (!existing) {
        throw new NotFoundException('Upload session not found');
      }
      if (existing.userId !== auth.user.id) {
        throw new NotFoundException('Upload session not found');
      }
      throw new ConflictException('Upload session is already being finalized');
    }

    if (session.userId !== auth.user.id) {
      // Revert status since wrong user
      await this.assetUploadRepository.update(sessionId, { status: 'active' });
      throw new NotFoundException('Upload session not found');
    }

    // #10: Fast-path — trust chunk counter when it matches
    let missingChunks: number[] = [];
    if (session.chunksReceived !== session.chunksExpected) {
      for (let i = 0; i < session.chunksExpected; i++) {
        if (!(await fileExists(join(session.tempPath, String(i))))) {
          missingChunks.push(i);
        }
      }
    }

    if (missingChunks.length > 0) {
      // Revert to active so the user can retry uploading missing chunks
      await this.assetUploadRepository.update(sessionId, { status: 'active' });
      throw new BadRequestException(
        `Missing chunks: ${missingChunks.join(', ')} (${session.chunksExpected - missingChunks.length}/${session.chunksExpected} received)`,
      );
    }

    const fileUuid = this.cryptoRepository.randomUUID();
    const finalFolder = StorageCore.getNestedFolder(StorageFolder.Upload, auth.user.id, fileUuid);
    this.storageRepository.mkdirSync(finalFolder);
    const finalPath = join(finalFolder, `${fileUuid}${this.getExtension(session.fileName)}`);

    const hash = createHash('sha1');
    const output = createWriteStream(finalPath);

    try {
      for (let i = 0; i < session.chunksExpected; i++) {
        const rs = createReadStream(join(session.tempPath, String(i)));
        for await (const data of rs) {
          hash.update(data);
          if (!output.write(data)) {
            await new Promise<void>((r) => output.once('drain', r));
          }
        }
      }
      await new Promise<void>((resolve, reject) => {
        output.on('error', reject);
        output.end(resolve);
      });
    } catch (error) {
      output.destroy();
      await this.storageRepository.unlink(finalPath).catch(() => {});
      await this.cleanupSession(session);
      throw error;
    }

    const computedChecksum = hash.digest();
    if (!computedChecksum.equals(session.fileChecksum as Buffer)) {
      await this.storageRepository.unlink(finalPath);
      await this.cleanupSession(session);
      throw new BadRequestException('File checksum mismatch after assembly');
    }

    const metadata = session.metadata as AssetUploadMetadata;

    const uploadFile: UploadFile = {
      uuid: fileUuid,
      checksum: computedChecksum,
      originalPath: finalPath,
      originalName: session.fileName,
      size: Number(session.fileSize),
    };

    const assetMediaDto = {
      deviceAssetId: metadata.deviceAssetId,
      deviceId: metadata.deviceId,
      fileCreatedAt: new Date(metadata.fileCreatedAt),
      fileModifiedAt: new Date(metadata.fileModifiedAt),
      isFavorite: metadata.isFavorite,
      visibility: metadata.visibility,
      livePhotoVideoId: metadata.livePhotoVideoId,
      duration: metadata.duration,
      filename: session.fileName,
    } as any;

    try {
      const result = await this.uploadAssetFromChunked(auth, assetMediaDto, uploadFile);
      await this.cleanupSession(session);
      return result;
    } catch (error) {
      await this.jobRepository.queue({
        name: JobName.FileDelete,
        data: { files: [finalPath] },
      });
      await this.cleanupSession(session);
      throw error;
    }
  }

  async getStatus(auth: AuthDto, sessionId: string): Promise<AssetUploadStatusDto> {
    const session = await this.assetUploadRepository.getById(sessionId);
    if (!session) {
      throw new NotFoundException('Upload session not found');
    }

    if (session.userId !== auth.user.id) {
      throw new NotFoundException('Upload session not found');
    }

    return {
      id: session.id as string,
      fileName: session.fileName,
      fileSize: Number(session.fileSize),
      chunkSize: Number(session.chunkSize),
      chunksReceived: session.chunksReceived as number,
      chunksExpected: session.chunksExpected,
      createdAt: session.createdAt as unknown as Date,
    };
  }

  async cancel(auth: AuthDto, sessionId: string): Promise<void> {
    const session = await this.assetUploadRepository.cancelSession(sessionId);
    if (!session) {
      const existing = await this.assetUploadRepository.getById(sessionId);
      if (!existing || existing.userId !== auth.user.id) {
        throw new NotFoundException('Upload session not found');
      }
      throw new ConflictException('Upload session cannot be canceled in its current state');
    }

    if (session.userId !== auth.user.id) {
      // Revert — wrong user shouldn't have been able to cancel
      await this.assetUploadRepository.update(sessionId, { status: 'active' });
      throw new NotFoundException('Upload session not found');
    }

    await this.cleanupSession(session);
  }

  @OnJob({ name: JobName.AssetUploadCleanup, queue: QueueName.BackgroundTask })
  async handleCleanup(): Promise<JobStatus> {
    const cutoff = DateTime.now().minus({ hours: SESSION_MAX_AGE_HOURS }).toJSDate();
    const expired = await this.assetUploadRepository.getExpired(cutoff);

    for (const session of expired) {
      await this.cleanupSession(session);
    }

    if (expired.length > 0) {
      this.logger.log(`Cleaned up ${expired.length} expired upload sessions`);
    }

    return JobStatus.Success;
  }

  private async cleanupSession(session: { id: any; tempPath: string }) {
    await this.storageRepository.unlinkDir(session.tempPath, { recursive: true, force: true }).catch(() => {});
    await this.assetUploadRepository.delete(session.id as string);
  }

  private async uploadAssetFromChunked(
    auth: AuthDto,
    dto: any,
    file: UploadFile,
  ): Promise<AssetMediaResponseDto> {
    await this.requireAccess({
      auth,
      permission: Permission.AssetUpload,
      ids: [auth.user.id],
    });

    this.requireQuota(auth, file.size);

    const asset = await this.assetRepository.create({
      ownerId: auth.user.id,
      libraryId: null,
      checksum: file.checksum,
      originalPath: file.originalPath,
      deviceAssetId: dto.deviceAssetId,
      deviceId: dto.deviceId,
      fileCreatedAt: dto.fileCreatedAt,
      fileModifiedAt: dto.fileModifiedAt,
      localDateTime: dto.fileCreatedAt,
      type: mimeTypes.assetType(file.originalPath),
      isFavorite: dto.isFavorite,
      duration: dto.duration || null,
      visibility: dto.visibility,
      livePhotoVideoId: dto.livePhotoVideoId,
      originalFileName: dto.filename || file.originalName,
    });

    await this.storageRepository.utimes(file.originalPath, new Date(), new Date(dto.fileModifiedAt));
    await this.assetRepository.upsertExif(
      { assetId: asset.id, fileSizeInByte: file.size },
      { lockedPropertiesBehavior: 'override' },
    );

    await this.eventRepository.emit('AssetCreate', { asset });
    await this.jobRepository.queue({ name: JobName.AssetExtractMetadata, data: { id: asset.id, source: 'upload' } });
    await this.userRepository.updateUsage(auth.user.id, file.size);

    return { id: asset.id, status: AssetMediaStatus.CREATED };
  }

  private requireQuota(auth: AuthDto, size: number) {
    if (auth.user.quotaSizeInBytes !== null && auth.user.quotaSizeInBytes < auth.user.quotaUsageInBytes + size) {
      throw new BadRequestException('Quota has been exceeded!');
    }
  }

  private getExtension(fileName: string): string {
    const idx = fileName.lastIndexOf('.');
    return idx >= 0 ? fileName.slice(idx) : '';
  }
}
