import { Repository } from 'typeorm';
import { Media, SystemSetting } from '@app/common/entities';
import { StorageProvider } from '@app/common/storage';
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
