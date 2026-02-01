import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { AssetMediaStatus } from 'src/dtos/asset-media-response.dto';
import { JobName, JobStatus } from 'src/enum';
import { AssetUploadService } from 'src/services/asset-upload.service';
import { authStub } from 'test/fixtures/auth.stub';
import { newTestService, ServiceMocks } from 'test/utils';

describe('AssetUploadService', () => {
  let sut: AssetUploadService;
  let mocks: ServiceMocks;

  beforeEach(() => {
    ({ sut, mocks } = newTestService(AssetUploadService));
  });

  it('should be defined', () => {
    expect(sut).toBeDefined();
  });

  describe('createSession', () => {
    it('should detect duplicate by checksum', async () => {
      mocks.access.authDevice.checkOwnerAccess.mockResolvedValue(new Set([authStub.user1.user.id]));
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue('existing-asset-id');

      const result = await sut.createSession(authStub.user1, {
        fileChecksum: 'abc123',
        fileSize: 1000,
        fileName: 'test.jpg',
        deviceAssetId: 'device-1',
        deviceId: 'CLI',
        fileCreatedAt: new Date(),
        fileModifiedAt: new Date(),
      });

      expect(result).toEqual({
        id: 'existing-asset-id',
        status: AssetMediaStatus.DUPLICATE,
      });
    });

    it('should create a new upload session', async () => {
      mocks.access.authDevice.checkOwnerAccess.mockResolvedValue(new Set([authStub.user1.user.id]));
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue(undefined);
      mocks.crypto.randomUUID.mockReturnValue('session-uuid');
      mocks.assetUpload.create.mockResolvedValue({
        id: 'session-uuid',
        chunksExpected: 2,
        chunkSize: 500,
        userId: authStub.user1.user.id,
        fileChecksum: Buffer.from('abc123', 'hex'),
        fileName: 'test.jpg',
        fileSize: 1000,
        chunksReceived: 0,
        tempPath: '/tmp/chunks/session-uuid',
        metadata: { deviceAssetId: 'device-1', deviceId: 'CLI', fileCreatedAt: '', fileModifiedAt: '' },
        status: 'active',
        createdAt: new Date() as any,
      });

      const result = await sut.createSession(authStub.user1, {
        fileChecksum: 'abc123',
        fileSize: 1000,
        fileName: 'test.jpg',
        chunkSize: 500,
        deviceAssetId: 'device-1',
        deviceId: 'CLI',
        fileCreatedAt: new Date(),
        fileModifiedAt: new Date(),
      });

      expect(result).toEqual(
        expect.objectContaining({
          id: 'session-uuid',
          chunksExpected: 2,
          chunkSize: 500,
        }),
      );
      expect(mocks.storage.mkdirSync).toHaveBeenCalled();
      expect(mocks.assetUpload.create).toHaveBeenCalled();
    });

    it('should clean up directory on DB insert failure', async () => {
      mocks.access.authDevice.checkOwnerAccess.mockResolvedValue(new Set([authStub.user1.user.id]));
      mocks.asset.getUploadAssetIdByChecksum.mockResolvedValue(undefined);
      mocks.crypto.randomUUID.mockReturnValue('session-uuid');
      mocks.assetUpload.create.mockRejectedValue(new Error('DB error'));

      await expect(
        sut.createSession(authStub.user1, {
          fileChecksum: 'abc123',
          fileSize: 1000,
          fileName: 'test.jpg',
          deviceAssetId: 'device-1',
          deviceId: 'CLI',
          fileCreatedAt: new Date(),
          fileModifiedAt: new Date(),
        }),
      ).rejects.toThrow('DB error');

      expect(mocks.storage.unlinkDir).toHaveBeenCalled();
    });
  });

  describe('receiveChunk', () => {
    it('should throw if session not found', async () => {
      mocks.assetUpload.getById.mockResolvedValue(undefined);

      await expect(
        sut.receiveChunk(authStub.user1, 'bad-id', 0, null as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw if user does not own session', async () => {
      mocks.assetUpload.getById.mockResolvedValue({
        id: 'session-id',
        userId: 'other-user',
        chunksExpected: 2,
        chunksReceived: 0,
        tempPath: '/tmp/test',
        status: 'active',
      } as any);

      await expect(
        sut.receiveChunk(authStub.user1, 'session-id', 0, null as any),
      ).rejects.toThrow(NotFoundException);
    });

    it('should throw if chunk index out of range', async () => {
      mocks.assetUpload.getById.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        chunksExpected: 2,
        chunksReceived: 0,
        tempPath: '/tmp/test',
        status: 'active',
      } as any);

      await expect(
        sut.receiveChunk(authStub.user1, 'session-id', 5, null as any),
      ).rejects.toThrow(BadRequestException);
    });

    it('should throw if session is not active', async () => {
      mocks.assetUpload.getById.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        chunksExpected: 2,
        chunksReceived: 0,
        tempPath: '/tmp/test',
        status: 'finalizing',
      } as any);

      await expect(
        sut.receiveChunk(authStub.user1, 'session-id', 0, null as any),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('finalize', () => {
    it('should throw if session not found', async () => {
      mocks.assetUpload.claimFinalize.mockResolvedValue(undefined);
      mocks.assetUpload.getById.mockResolvedValue(undefined);

      await expect(sut.finalize(authStub.user1, 'bad-id')).rejects.toThrow(NotFoundException);
    });

    it('should throw ConflictException if already finalizing', async () => {
      mocks.assetUpload.claimFinalize.mockResolvedValue(undefined);
      mocks.assetUpload.getById.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        status: 'finalizing',
      } as any);

      await expect(sut.finalize(authStub.user1, 'session-id')).rejects.toThrow(ConflictException);
    });

    it('should throw if not all chunk files exist on disk', async () => {
      mocks.assetUpload.claimFinalize.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        chunksExpected: 3,
        chunksReceived: 2,
        tempPath: '/nonexistent/path',
        status: 'finalizing',
      } as any);
      mocks.assetUpload.update.mockResolvedValue({} as any);

      await expect(sut.finalize(authStub.user1, 'session-id')).rejects.toThrow(BadRequestException);
      expect(mocks.assetUpload.update).toHaveBeenCalledWith('session-id', { status: 'active' });
    });
  });

  describe('getStatus', () => {
    it('should throw if session not found', async () => {
      mocks.assetUpload.getById.mockResolvedValue(undefined);

      await expect(sut.getStatus(authStub.user1, 'bad-id')).rejects.toThrow(NotFoundException);
    });

    it('should return session status', async () => {
      const now = new Date();
      mocks.assetUpload.getById.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        fileName: 'video.mp4',
        fileSize: '100000000',
        chunkSize: '50000000',
        chunksReceived: 1,
        chunksExpected: 2,
        status: 'active',
        createdAt: now,
      } as any);

      const result = await sut.getStatus(authStub.user1, 'session-id');
      expect(result).toEqual({
        id: 'session-id',
        fileName: 'video.mp4',
        fileSize: 100_000_000,
        chunkSize: 50_000_000,
        chunksReceived: 1,
        chunksExpected: 2,
        createdAt: now,
      });
    });
  });

  describe('cancel', () => {
    it('should throw if session not found', async () => {
      mocks.assetUpload.cancelSession.mockResolvedValue(undefined);
      mocks.assetUpload.getById.mockResolvedValue(undefined);

      await expect(sut.cancel(authStub.user1, 'bad-id')).rejects.toThrow(NotFoundException);
    });

    it('should throw ConflictException if session cannot be canceled', async () => {
      mocks.assetUpload.cancelSession.mockResolvedValue(undefined);
      mocks.assetUpload.getById.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        status: 'completed',
      } as any);

      await expect(sut.cancel(authStub.user1, 'session-id')).rejects.toThrow(ConflictException);
    });

    it('should delete temp files and session', async () => {
      mocks.assetUpload.cancelSession.mockResolvedValue({
        id: 'session-id',
        userId: authStub.user1.user.id,
        tempPath: '/tmp/chunks/session-id',
        status: 'canceled',
      } as any);
      mocks.storage.unlinkDir.mockResolvedValue(undefined as any);
      mocks.assetUpload.delete.mockResolvedValue(undefined as any);

      await sut.cancel(authStub.user1, 'session-id');

      expect(mocks.storage.unlinkDir).toHaveBeenCalledWith('/tmp/chunks/session-id', {
        recursive: true,
        force: true,
      });
      expect(mocks.assetUpload.delete).toHaveBeenCalledWith('session-id');
    });
  });

  describe('handleCleanup', () => {
    it('should clean up expired sessions', async () => {
      mocks.assetUpload.getExpired.mockResolvedValue([
        { id: 'old-1', tempPath: '/tmp/chunks/old-1' } as any,
        { id: 'old-2', tempPath: '/tmp/chunks/old-2' } as any,
      ]);
      mocks.storage.unlinkDir.mockResolvedValue(undefined as any);
      mocks.assetUpload.delete.mockResolvedValue(undefined as any);

      const result = await sut.handleCleanup();

      expect(result).toBe(JobStatus.Success);
      expect(mocks.assetUpload.getExpired).toHaveBeenCalled();
      expect(mocks.storage.unlinkDir).toHaveBeenCalledTimes(2);
      expect(mocks.assetUpload.delete).toHaveBeenCalledTimes(2);
    });

    it('should succeed with no expired sessions', async () => {
      mocks.assetUpload.getExpired.mockResolvedValue([]);

      const result = await sut.handleCleanup();

      expect(result).toBe(JobStatus.Success);
      expect(mocks.assetUpload.delete).not.toHaveBeenCalled();
    });
  });
});
