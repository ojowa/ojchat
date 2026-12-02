import { getMediaSource, isSupportedMediaUri } from './mediaSource';

describe('getMediaSource', () => {
  const apiBase = 'https://api.example.com/v1';

  it('rewrites legacy localhost media URLs and authenticates the file request', () => {
    expect(
      getMediaSource('http://localhost:3006/media/files/user/avatar.jpg', 'token', apiBase),
    ).toEqual({
      uri: 'https://api.example.com/v1/media/files/user/avatar.jpg',
      headers: { Authorization: 'Bearer token' },
    });
  });

  it('adds the API version prefix to relative media paths', () => {
    expect(getMediaSource('/media/files/user/photo.jpg', null, apiBase)).toEqual({
      uri: 'https://api.example.com/v1/media/files/user/photo.jpg',
    });
  });

  it('does not send the API token to external media hosts', () => {
    expect(getMediaSource('https://cdn.example.com/photo.jpg', 'token', apiBase)).toEqual({
      uri: 'https://cdn.example.com/photo.jpg',
    });
  });
});

describe('isSupportedMediaUri', () => {
  it('recognizes URLs, local files, and backend media paths', () => {
    expect(isSupportedMediaUri('https://cdn.example.com/photo.jpg')).toBe(true);
    expect(isSupportedMediaUri('file:///photo.jpg')).toBe(true);
    expect(isSupportedMediaUri('/v1/media/files/user/photo.jpg')).toBe(true);
    expect(isSupportedMediaUri('not an image URL')).toBe(false);
  });
});
