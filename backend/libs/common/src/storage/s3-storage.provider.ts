import { DeleteObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import * as path from 'path';
import { v4 as uuid } from 'uuid';
import { StorageProvider, StorageUploadResult } from './storage-provider.interface';

export interface S3Config {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint?: string;
  forcePathStyle?: boolean;
  publicUrl?: string;
}

export class S3StorageProvider implements StorageProvider {
  protected readonly config: S3Config;
  private readonly client: S3Client;

  constructor(config: S3Config) {
    if (!config.region || !config.bucket || !config.accessKeyId || !config.secretAccessKey) {
      throw new Error('S3 storage requires a region, bucket, access key, and secret key');
    }
    this.config = config;
    this.client = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      forcePathStyle: config.forcePathStyle ?? Boolean(config.endpoint),
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  async upload(file: Express.Multer.File, userId: string): Promise<StorageUploadResult> {
    const extension = path
      .extname(path.basename(file.originalname))
      .replace(/[^.a-z0-9]/gi, '')
      .toLowerCase();
    const key = `uploads/${userId}/${uuid()}${extension || '.bin'}`;
    const url = this.getPublicUrl(key);

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: key,
        Body: file.buffer,
        ContentType: file.mimetype,
      }),
    );

    return { url, key, sizeBytes: file.size, mimeType: file.mimetype };
  }

  async delete(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  async getSignedUrl(key: string, expiresInSec = 900, contentType?: string): Promise<string> {
    if (expiresInSec < 1 || expiresInSec > 604800) {
      throw new Error('S3 presigned URL expiry must be between 1 and 604800 seconds');
    }
    const command = new PutObjectCommand({
      Bucket: this.config.bucket,
      Key: key,
      ContentType: contentType,
    });
    return getSignedUrl(this.client, command, {
      expiresIn: expiresInSec,
      signableHeaders: contentType ? new Set(['content-type']) : undefined,
    });
  }

  getPublicUrl(key: string): string {
    const encodedKey = key.split('/').map(encodeURIComponent).join('/');
    if (this.config.publicUrl) {
      return `${this.config.publicUrl.replace(/\/+$/, '')}/${encodedKey}`;
    }
    if (this.config.endpoint) {
      return `${this.config.endpoint.replace(/\/+$/, '')}/${this.config.bucket}/${encodedKey}`;
    }
    return `https://${this.config.bucket}.s3.${this.config.region}.amazonaws.com/${encodedKey}`;
  }
}
