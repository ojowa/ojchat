import * as fs from 'fs';
import * as path from 'path';
import { v4 as uuid } from 'uuid';
import { StorageProvider, StorageUploadResult } from './storage-provider.interface';

export function getDefaultLocalStorageBaseUrl(): string {
  const vercelUrl = process.env.VERCEL_URL;
  const configuredUrl =
    process.env.PUBLIC_API_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    (vercelUrl ? `https://${vercelUrl}` : `http://localhost:${process.env.PORT || 3000}`);
  const apiUrl = new URL(configuredUrl);
  const basePath = apiUrl.pathname.replace(/\/+$/, '');
  const versionedPath = basePath.endsWith('/v1') ? basePath : `${basePath}/v1`;
  return `${apiUrl.origin}${versionedPath}/media/files`;
}

export class LocalStorageProvider implements StorageProvider {
  private uploadDir: string;
  private baseUrl: string;

  constructor(config: { uploadDir?: string; baseUrl?: string }) {
    this.uploadDir = config.uploadDir || path.join(process.cwd(), 'uploads');
    this.baseUrl = config.baseUrl || getDefaultLocalStorageBaseUrl();
    try {
      if (!fs.existsSync(this.uploadDir)) {
        fs.mkdirSync(this.uploadDir, { recursive: true });
      }
    } catch {
      // On serverless environments (e.g., Vercel), the filesystem may be
      // read-only. Uploads will fail gracefully at request time if needed.
    }
  }

  async upload(file: Express.Multer.File, userId: string): Promise<StorageUploadResult> {
    const ext = path.extname(file.originalname) || '.bin';
    const key = `${userId}/${uuid()}${ext}`;
    const filePath = path.join(this.uploadDir, key);
    const dir = path.dirname(filePath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(filePath, file.buffer);
    return { url: this.getPublicUrl(key), key, sizeBytes: file.size, mimeType: file.mimetype };
  }

  async delete(key: string): Promise<void> {
    const filePath = path.join(this.uploadDir, key);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }

  async getSignedUrl(_key: string, _expiresInSec?: number, _contentType?: string): Promise<string> {
    throw new Error(
      'Presigned uploads require S3-compatible storage; use multipart upload locally',
    );
  }

  getPublicUrl(key: string): string {
    return `${this.baseUrl}/${key}`;
  }

  getFilePath(key: string): string {
    return path.join(this.uploadDir, key);
  }
}
