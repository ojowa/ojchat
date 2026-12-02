import {
  ForbiddenException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Repository } from 'typeorm';
import { Media, SystemSetting } from '@app/common/entities';
import { StorageProvider } from '@app/common/storage';
import { PresignedUrlDto } from './dto';
import { MediaService } from './media.service';

describe('MediaService presigned uploads', () => {
  it('signs a PUT using the mobile contentType and returns the public URL', async () => {
    const storage = {
      getSignedUrl: jest.fn().mockResolvedValue('https://signed.example.com/upload'),
      getPublicUrl: jest.fn().mockReturnValue('https://cdn.example.com/uploads/user-1/id.jpg'),
    };
    const service = new MediaService({} as Repository<Media>, {} as Repository<SystemSetting>);
    Reflect.set(service, 'storage', storage as unknown as StorageProvider);

    const result = await service.getPresignedUrl('user-1', {
      filename: 'portrait.jpg',
      contentType: 'image/jpeg',
    });

    expect(storage.getSignedUrl).toHaveBeenCalledWith(
      expect.stringMatching(/^uploads\/user-1\/.+\.jpg$/),
      900,
      'image/jpeg',
    );
    expect(result).toEqual(
      expect.objectContaining({
        uploadUrl: 'https://signed.example.com/upload',
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg' },
        publicUrl: 'https://cdn.example.com/uploads/user-1/id.jpg',
        contentType: 'image/jpeg',
      }),
    );
  });
});

describe('MediaService storage initialization', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the app available when selected R2 storage is missing settings', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    const settingsRepo = {
      findOne: jest.fn().mockResolvedValue({
        key: 'platform_settings',
        value: {
          storageProvider: 'r2',
          storageR2: { accountId: 'account-123' },
        },
      }),
    } as unknown as Repository<SystemSetting>;
    const service = new MediaService(
      {} as unknown as Repository<Media>,
      settingsRepo,
    );

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    await expect(
      service.getPresignedUrl(
        'user-1',
        Object.assign(new PresignedUrlDto(), {
          filename: 'photo.png',
          contentType: 'image/png',
        }),
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});

describe('MediaService media deletion', () => {
  it('only deletes media owned by the requesting user', async () => {
    const media = { id: 'media-1', userId: 'owner-1', key: 'uploads/file.jpg' } as Media;
    const mediaRepo = {
      findOne: jest.fn().mockResolvedValue(media),
      remove: jest.fn(),
    } as unknown as Repository<Media>;
    const service = new MediaService(mediaRepo, {} as Repository<SystemSetting>);
    const storage = { delete: jest.fn() };
    Reflect.set(service, 'storage', storage as unknown as StorageProvider);

    await expect(service.deleteMedia('media-1', 'other-user')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(storage.delete).not.toHaveBeenCalled();
    expect(mediaRepo.remove).not.toHaveBeenCalled();
  });

  it('does not remove the media record when storage deletion fails', async () => {
    const media = { id: 'media-1', userId: 'owner-1', key: 'uploads/file.jpg' } as Media;
    const mediaRepo = {
      findOne: jest.fn().mockResolvedValue(media),
      remove: jest.fn(),
    } as unknown as Repository<Media>;
    const service = new MediaService(mediaRepo, {} as Repository<SystemSetting>);
    const storage = { delete: jest.fn().mockRejectedValue(new Error('storage delete failed')) };
    Reflect.set(service, 'storage', storage as unknown as StorageProvider);

    await expect(service.deleteMedia('media-1', 'owner-1')).rejects.toThrow(
      'storage delete failed',
    );
    expect(mediaRepo.remove).not.toHaveBeenCalled();
  });
});
