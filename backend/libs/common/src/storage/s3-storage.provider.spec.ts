import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { R2StorageProvider } from './r2-storage.provider';
import { S3StorageProvider } from './s3-storage.provider';

const s3Config = {
  region: 'us-east-1',
  accessKeyId: 'test-access-key',
  secretAccessKey: 'test-secret-key',
  bucket: 'media-bucket',
  publicUrl: 'https://cdn.example.com',
};

describe('S3StorageProvider', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('uploads the file bytes and returns the configured public URL', async () => {
    const send = jest.spyOn(S3Client.prototype, 'send').mockResolvedValue({} as never);
    const provider = new S3StorageProvider(s3Config);
    const file = {
      buffer: Buffer.from('image-bytes'),
      originalname: 'portrait.jpg',
      size: 11,
      mimetype: 'image/jpeg',
    } as Express.Multer.File;

    const result = await provider.upload(file, 'user-1');
    const command = send.mock.calls[0][0] as PutObjectCommand;

    expect(command).toBeInstanceOf(PutObjectCommand);
    expect(command.input).toEqual(
      expect.objectContaining({
        Bucket: 'media-bucket',
        Body: file.buffer,
        ContentType: 'image/jpeg',
      }),
    );
    expect(result.url).toMatch(/^https:\/\/cdn\.example\.com\/uploads\/user-1\//);
    expect(result.sizeBytes).toBe(file.size);
  });

  it('returns a signed PUT URL with the requested content type and expiry', async () => {
    const provider = new S3StorageProvider(s3Config);

    const url = new URL(
      await provider.getSignedUrl('uploads/user-1/portrait.jpg', 600, 'image/jpeg'),
    );

    expect(url.searchParams.get('X-Amz-Algorithm')).toBe('AWS4-HMAC-SHA256');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('600');
    expect(decodeURIComponent(url.searchParams.get('X-Amz-SignedHeaders') || '')).toContain(
      'content-type',
    );
    expect(url.searchParams.has('X-Amz-Signature')).toBe(true);
  });
});

describe('R2StorageProvider', () => {
  it('uses the account endpoint and configured public domain', async () => {
    const provider = new R2StorageProvider({
      accountId: 'account-123',
      accessKeyId: 'test-access-key',
      secretAccessKey: 'test-secret-key',
      bucket: 'media-bucket',
      publicUrl: 'https://images.example.com/',
    });

    const url = new URL(
      await provider.getSignedUrl('uploads/user-1/portrait.jpg', 900, 'image/jpeg'),
    );

    expect(url.origin).toBe('https://account-123.r2.cloudflarestorage.com');
    expect(url.pathname).toBe('/media-bucket/uploads/user-1/portrait.jpg');
    expect(provider.getPublicUrl('uploads/user-1/portrait.jpg')).toBe(
      'https://images.example.com/uploads/user-1/portrait.jpg',
    );
  });

  it('requires a public URL for stored media', () => {
    const provider = new R2StorageProvider({
      accountId: 'account-123',
      accessKeyId: 'test-access-key',
      secretAccessKey: 'test-secret-key',
      bucket: 'media-bucket',
    });

    expect(() => provider.getPublicUrl('uploads/user-1/portrait.jpg')).toThrow(
      'Cloudflare R2 storage requires a public URL or custom domain',
    );
  });
});
