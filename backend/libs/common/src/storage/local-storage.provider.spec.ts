import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getDefaultLocalStorageBaseUrl, LocalStorageProvider } from './local-storage.provider';

function makeUpload(name: string, content: string): Express.Multer.File {
  const buffer = Buffer.from(content);
  return {
    buffer,
    originalname: name,
    size: buffer.length,
    mimetype: 'text/plain',
  } as unknown as Express.Multer.File;
}

describe('LocalStorageProvider', () => {
  let uploadDir: string;
  let provider: LocalStorageProvider;

  beforeEach(() => {
    uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'storage-spec-'));
    provider = new LocalStorageProvider({
      uploadDir,
      baseUrl: 'http://localhost:3000/media/files',
    });
  });

  afterEach(() => {
    fs.rmSync(uploadDir, { recursive: true, force: true });
  });

  it('writes the file under the user directory and returns metadata', async () => {
    const result = await provider.upload(makeUpload('hello.txt', 'hello world'), 'user-1');

    expect(result.key).toMatch(/^user-1\/.+\.txt$/);
    expect(result.sizeBytes).toBe('hello world'.length);
    expect(result.mimeType).toBe('text/plain');
    expect(result.url).toContain(result.key);
    expect(fs.existsSync(path.join(uploadDir, result.key))).toBe(true);
    expect(fs.readFileSync(path.join(uploadDir, result.key), 'utf8')).toBe('hello world');
  });

  it('builds a public URL for a key', () => {
    expect(provider.getPublicUrl('user-1/file.png')).toBe(
      'http://localhost:3000/media/files/user-1/file.png',
    );
  });

  it('does not present a public file URL as a presigned upload URL', async () => {
    await expect(provider.getSignedUrl('user-1/file.png')).rejects.toThrow(
      'Presigned uploads require S3-compatible storage',
    );
  });
});

describe('getDefaultLocalStorageBaseUrl', () => {
  const originalEnv = {
    publicApiUrl: process.env.PUBLIC_API_URL,
    renderExternalUrl: process.env.RENDER_EXTERNAL_URL,
    vercelUrl: process.env.VERCEL_URL,
    port: process.env.PORT,
  };

  afterEach(() => {
    if (originalEnv.publicApiUrl === undefined) delete process.env.PUBLIC_API_URL;
    else process.env.PUBLIC_API_URL = originalEnv.publicApiUrl;
    if (originalEnv.renderExternalUrl === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = originalEnv.renderExternalUrl;
    if (originalEnv.vercelUrl === undefined) delete process.env.VERCEL_URL;
    else process.env.VERCEL_URL = originalEnv.vercelUrl;
    if (originalEnv.port === undefined) delete process.env.PORT;
    else process.env.PORT = originalEnv.port;
  });

  it('uses the deployment public URL and includes the versioned static-media route', () => {
    process.env.PUBLIC_API_URL = '';
    process.env.RENDER_EXTERNAL_URL = 'https://ojchat.example.com';
    delete process.env.VERCEL_URL;

    expect(getDefaultLocalStorageBaseUrl()).toBe('https://ojchat.example.com/v1/media/files');
  });

  it('adds the media route to an API URL that already contains the version prefix', () => {
    process.env.PUBLIC_API_URL = 'https://api.example.com/v1';

    expect(getDefaultLocalStorageBaseUrl()).toBe('https://api.example.com/v1/media/files');
  });
});
