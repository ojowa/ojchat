import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  OnModuleInit,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Media, SystemSetting } from '@app/common/entities';
import {
  StorageProvider,
  createStorageProvider,
  StorageConfig,
  getDefaultLocalStorageBaseUrl,
} from '@app/common/storage';
import { v4 as uuid } from 'uuid';
import { PresignedUrlDto } from './dto';

class StorageConfigurationError extends Error {}

@Injectable()
export class MediaService implements OnModuleInit {
  private readonly logger = new Logger(MediaService.name);
  private storage?: StorageProvider;
  private storageError?: string;
  private readonly SETTINGS_KEY = 'platform_settings';

  constructor(
    @InjectRepository(Media) private mediaRepo: Repository<Media>,
    @InjectRepository(SystemSetting) private settingsRepo: Repository<SystemSetting>,
  ) {}

  async onModuleInit() {
    await this.initializeStorage();
  }

  private async initializeStorage(): Promise<void> {
    try {
      this.storage = await this.createProvider();
      this.storageError = undefined;
    } catch (error) {
      if (!(error instanceof StorageConfigurationError)) throw error;
      this.storage = undefined;
      this.storageError = error.message;
      this.logger.error(`${error.message}. Media operations are disabled until settings are fixed.`);
    }
  }

  private async createProvider(): Promise<StorageProvider> {
    const record = await this.settingsRepo.findOne({ where: { key: this.SETTINGS_KEY } });
    const settings = record?.value || {};
    const provider = settings.storageProvider || 'local';
    const configuredLocalBaseUrl = settings.storageLocal?.baseUrl?.replace(/\/+$/, '');
    const useDefaultLocalBaseUrl =
      !configuredLocalBaseUrl ||
      configuredLocalBaseUrl === 'http://localhost:3006/media/files' ||
      configuredLocalBaseUrl === 'http://localhost:3000/media/files';
    const requiredFields =
      provider === 's3'
        ? [
            ['region', settings.storageS3?.region],
            ['bucket', settings.storageS3?.bucket],
            ['access key', settings.storageS3?.accessKeyId],
            ['secret key', settings.storageS3?.secretAccessKey],
          ]
        : provider === 'r2'
          ? [
              ['account ID', settings.storageR2?.accountId],
              ['bucket', settings.storageR2?.bucket],
              ['access key', settings.storageR2?.accessKeyId],
              ['secret key', settings.storageR2?.secretAccessKey],
              ['public URL', settings.storageR2?.publicUrl],
            ]
          : [];
    const missingFields = requiredFields
      .filter(([, value]) => typeof value !== 'string' || !value.trim())
      .map(([label]) => label);
    if (missingFields.length) {
      const providerName = provider === 'r2' ? 'Cloudflare R2' : 'S3';
      throw new StorageConfigurationError(
        `${providerName} storage is missing required settings: ${missingFields.join(', ')}`,
      );
    }

    const storageConfig: StorageConfig = {
      provider,
      local: {
        uploadDir: settings.storageLocal?.uploadDir,
        baseUrl: useDefaultLocalBaseUrl ? getDefaultLocalStorageBaseUrl() : configuredLocalBaseUrl,
      },
      s3: settings.storageS3,
      r2: settings.storageR2,
    };
    return createStorageProvider(storageConfig);
  }

  private async getStorage(): Promise<StorageProvider> {
    if (this.storageError) {
      throw new ServiceUnavailableException(`Media storage is unavailable: ${this.storageError}`);
    }
    if (!this.storage) {
      await this.initializeStorage();
      if (this.storageError) {
        throw new ServiceUnavailableException(`Media storage is unavailable: ${this.storageError}`);
      }
    }
    if (!this.storage) {
      throw new ServiceUnavailableException('Media storage is unavailable.');
    }
    return this.storage;
  }

  async reloadStorage() {
    await this.initializeStorage();
    if (this.storageError) {
      throw new ServiceUnavailableException(`Media storage is unavailable: ${this.storageError}`);
    }
    if (!this.storage) {
      throw new ServiceUnavailableException('Media storage is unavailable.');
    }
    return { reloaded: true, provider: (this.storage as any).constructor.name };
  }

  async upload(userId: string, data: any, file?: Express.Multer.File) {
    const storage = await this.getStorage();
    let url: string;
    let key: string;
    let mimeType = data.mimeType || 'application/octet-stream';
    let sizeBytes = data.sizeBytes || 0;

    if (file) {
      const result = await storage.upload(file, userId);
      url = result.url;
      key = result.key;
      mimeType = result.mimeType;
      sizeBytes = result.sizeBytes;
    } else if (data.url) {
      url = data.url;
      key = `external/${userId}/${uuid()}`;
    } else {
      throw new BadRequestException('No file or URL provided');
    }

    const media = this.mediaRepo.create({
      userId,
      url,
      key,
      mimeType,
      sizeBytes,
      purpose: data.purpose || 'profile',
      metadata: data.metadata,
      thumbnailUrl: data.thumbnailUrl,
    });
    return this.mediaRepo.save(media);
  }

  async getPresignedUrl(userId: string, data: PresignedUrlDto) {
    const storage = await this.getStorage();
    const filename = data.filename.split(/[\\/]/).pop() || '';
    const extension = filename.match(/\.([a-z0-9]{1,10})$/i)?.[1].toLowerCase();
    const key = `uploads/${userId}/${uuid()}.${extension || 'bin'}`;
    const expiresInSec = 15 * 60;
    const uploadUrl = await storage.getSignedUrl(key, expiresInSec, data.contentType);
    const publicUrl = storage.getPublicUrl(key);
    return {
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': data.contentType },
      key,
      publicUrl,
      contentType: data.contentType,
      expiresAt: new Date(Date.now() + expiresInSec * 1000),
    };
  }

  async getMedia(id: string) {
    const media = await this.mediaRepo.findOne({ where: { id } });
    if (!media) throw new NotFoundException('Media not found');
    return media;
  }

  async deleteMedia(id: string, userId: string) {
    const media = await this.mediaRepo.findOne({ where: { id } });
    if (!media) throw new NotFoundException('Media not found');
    if (media.userId !== userId) throw new ForbiddenException('You can only delete your own media');
    if (media.key && !media.key.startsWith('external/')) {
      const storage = await this.getStorage();
      await storage.delete(media.key);
    }
    await this.mediaRepo.remove(media);
    return { deleted: true };
  }

  async getStorageConfig() {
    const record = await this.settingsRepo.findOne({ where: { key: this.SETTINGS_KEY } });
    const settings = record?.value || {};
    return {
      activeProvider: settings.storageProvider || 'local',
      local: { configured: true },
      s3: {
        configured: [
          settings.storageS3?.region,
          settings.storageS3?.bucket,
          settings.storageS3?.accessKeyId,
          settings.storageS3?.secretAccessKey,
        ].every((value) => typeof value === 'string' && !!value.trim()),
      },
      r2: {
        configured: [
          settings.storageR2?.accountId,
          settings.storageR2?.bucket,
          settings.storageR2?.accessKeyId,
          settings.storageR2?.secretAccessKey,
          settings.storageR2?.publicUrl,
        ].every((value) => typeof value === 'string' && !!value.trim()),
      },
    };
  }
}
