import { getStateFromPath } from '@react-navigation/core';

import { linking, resolveRoute } from './deepLinking';

// The config is optional in LinkingOptions; it is always set here.
const screens = linking.config!.screens;

const routeNames = (state: any, depth = 0): string[] => {
  if (!state?.routes?.length) return [];
  const route = state.routes[state.routes.length - 1];
  const nested = route.state ? routeNames(route.state, depth + 1) : [];
  return [route.name, ...nested];
};

describe('linking config', () => {
  it('parses a password reset deep link', () => {
    const userId = '00000000-0000-4000-8000-000000000001';
    const state = getStateFromPath(`/reset-password/${userId}/secure-token`, { screens });
    expect(routeNames(state)).toEqual(['ResetPassword']);
    expect(state!.routes[0].params).toEqual({ userId, token: 'secure-token' });
  });

  it('parses a conversation deep link', () => {
    const state = getStateFromPath('/chat/abc-123', { screens });
    expect(routeNames(state)).toEqual(['Conversation']);
    expect(state!.routes[0].params).toEqual({ conversationId: 'abc-123' });
  });

  it('parses a profile deep link', () => {
    const state = getStateFromPath('/user/user-9', { screens });
    expect(routeNames(state)).toEqual(['UserProfile']);
    expect(state!.routes[0].params).toEqual({ userId: 'user-9' });
  });

  it('parses the likes deep link', () => {
    const state = getStateFromPath('/likes', { screens });
    expect(routeNames(state)).toEqual(['LikesYou']);
  });

  it('parses a nested main-tab deep link', () => {
    const state = getStateFromPath('/matches', { screens });
    expect(routeNames(state)).toEqual(['Main', 'Matches']);
  });

  it('parses every tab path', () => {
    expect(routeNames(getStateFromPath('/discover', { screens }))).toEqual(['Main', 'Discover']);
    expect(routeNames(getStateFromPath('/chats', { screens }))).toEqual(['Main', 'Chats']);
  });

  it('returns null for an unknown path', () => {
    expect(getStateFromPath('/nope/not-here', { screens })).toBeUndefined();
  });
});

describe('resolveRoute', () => {
  it('maps the legacy notification names onto real routes', () => {
    expect(resolveRoute('Chat', { conversationId: 'c1' })).toEqual({
      name: 'Conversation',
      params: { conversationId: 'c1' },
    });
    expect(resolveRoute('Likes')).toEqual({ name: 'LikesYou' });
    expect(resolveRoute('Matches')).toEqual({ name: 'Main', params: { screen: 'Matches' } });
    expect(resolveRoute('Match')).toEqual({ name: 'Main', params: { screen: 'Matches' } });
  });

  it('passes real root routes through untouched', () => {
    expect(resolveRoute('Conversation', { conversationId: 'c2' })).toEqual({
      name: 'Conversation',
      params: { conversationId: 'c2' },
    });
    expect(resolveRoute('IncomingCall', { callId: 'call-1' })).toEqual({
      name: 'IncomingCall',
      params: { callId: 'call-1' },
    });
    expect(resolveRoute('Settings')).toEqual({ name: 'Settings', params: undefined });
  });

  it('wraps bare tab names in Main', () => {
    for (const tab of ['Discover', 'Chats', 'Profile', 'Moments']) {
      expect(resolveRoute(tab)).toEqual({ name: 'Main', params: { screen: tab } });
    }
  });

  it('falls back to Main for unknown names instead of throwing', () => {
    expect(resolveRoute('TotallyMadeUp')).toEqual({ name: 'Main' });
  });
});
