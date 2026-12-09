jest.mock('@react-native-firebase/messaging', () => ({
  default: jest.fn(),
}));

import { getFirebaseMessaging } from './firebaseMessaging';

describe('getFirebaseMessaging', () => {
  it('resolves the package default export from a module object', () => {
    expect(getFirebaseMessaging()).toBe(jest.requireMock('@react-native-firebase/messaging').default);
  });
});
