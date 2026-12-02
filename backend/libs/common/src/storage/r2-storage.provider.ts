import { S3StorageProvider } from './s3-storage.provider';

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicUrl?: string;
}

export class R2StorageProvider extends S3StorageProvider {
  constructor(config: R2Config) {
    super({
      region: 'auto',
      endpoint: `https://${config.accountId}.r2.cloudflarestorage.com`,
      forcePathStyle: true,
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      bucket: config.bucket,
      publicUrl: config.publicUrl,
    });
    if (!config.accountId) {
      throw new Error('Cloudflare R2 storage requires an account ID');
    }
  }

  override getPublicUrl(key: string): string {
    if (!this.config.publicUrl) {
      throw new Error('Cloudflare R2 storage requires a public URL or custom domain');
    }
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    return `${this.config.publicUrl.replace(/\/+$/, '')}/${encodedKey}`;
  }
}
