import { getCachedApiUrl } from '../lib/network';

export interface MediaSource {
  uri: string;
  headers?: Record<string, string>;
}

interface ParsedHttpUrl {
  origin: string;
  authority: string;
  pathname: string;
  suffix: string;
}

interface ApiBase {
  origin: string;
  pathname: string;
}

interface ParsedPath {
  pathname: string;
  suffix: string;
}

function splitPath(value: string): ParsedPath {
  const match = value.match(/^([^?#]*)([?#].*)?$/);
  return { pathname: match?.[1] || value, suffix: match?.[2] || '' };
}

function splitHttpUrl(value: string): ParsedHttpUrl | undefined {
  const match = value.match(/^(https?):\/\/([^/?#]+)([^?#]*)([?#].*)?$/i);
  if (!match) return undefined;

  const protocol = match[1].toLowerCase();
  const authority = match[2];
  return {
    origin: `${protocol}://${authority}`,
    authority,
    pathname: match[3] || '/',
    suffix: match[4] || '',
  };
}

function getApiBase(apiBaseUrl?: string | null): ApiBase | undefined {
  const configuredUrl =
    apiBaseUrl ||
    getCachedApiUrl() ||
    process.env.PUBLIC_API_URL ||
    process.env.PUBLIC_LOCAL_API_URL;
  if (!configuredUrl) return undefined;

  const parsed = splitHttpUrl(configuredUrl);
  if (!parsed) return undefined;
  return { origin: parsed.origin, pathname: parsed.pathname };
}

function isMediaPath(pathname: string): boolean {
  return /^\/(?:v1\/)?media\/files(?:\/|$)/.test(pathname);
}

function getVersionedMediaPath(apiBase: ApiBase, pathname: string): string {
  const basePath = apiBase.pathname.replace(/\/+$/, '');
  const versionPrefix = basePath.endsWith('/v1') ? basePath : `${basePath}/v1`;
  const mediaSuffix = pathname.replace(/^\/(?:v1\/)?media\/files/, '');
  return `${versionPrefix}/media/files${mediaSuffix}`;
}

function isLocalAuthority(authority: string): boolean {
  const host = authority.slice(authority.lastIndexOf('@') + 1).toLowerCase();
  if (host.startsWith('[')) {
    return host.startsWith('[::1]') || host.startsWith('[::1]:');
  }
  const hostname = host.replace(/:\d+$/, '');
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function getMediaSource(
  uri: string,
  token: string | null = null,
  apiBaseUrl?: string | null,
): MediaSource {
  const apiBase = getApiBase(apiBaseUrl);
  if (!apiBase || !uri) return { uri };

  const relativePath = uri.startsWith('/') ? splitPath(uri) : undefined;
  const parsed = splitHttpUrl(uri);
  const pathname = parsed?.pathname || relativePath?.pathname;
  if (!pathname || !isMediaPath(pathname)) {
    return { uri };
  }

  const isLegacyLocalMedia = !!parsed && isLocalAuthority(parsed.authority);
  const isRelativeMedia = !!relativePath;
  const isApiMedia = !!parsed && parsed.origin.toLowerCase() === apiBase.origin.toLowerCase();
  if (!isLegacyLocalMedia && !isRelativeMedia && !isApiMedia) {
    return { uri };
  }

  const versionedPath = getVersionedMediaPath(apiBase, pathname);
  const origin = isLegacyLocalMedia || isRelativeMedia ? apiBase.origin : parsed!.origin;
  const suffix = parsed?.suffix || relativePath?.suffix || '';
  const source: MediaSource = { uri: `${origin}${versionedPath}${suffix}` };
  if (token && origin.toLowerCase() === apiBase.origin.toLowerCase()) {
    source.headers = { Authorization: `Bearer ${token}` };
  }
  return source;
}

export function isSupportedMediaUri(uri: string): boolean {
  return /^(https?:\/\/|file:\/\/|content:\/\/|data:|\/(?:v1\/)?media\/files(?:\/|$))/i.test(uri);
}
