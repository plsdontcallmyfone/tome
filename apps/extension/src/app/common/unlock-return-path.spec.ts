import { unlockReturnPath } from './unlock-return-path';

describe(unlockReturnPath.name, () => {
  test('returns to the page that sent here, with its query', () => {
    expect(unlockReturnPath({ from: '/jobs/evaluate' })).toBe('/jobs/evaluate');
    expect(unlockReturnPath({ from: '/connect?origin=x' })).toBe('/connect?origin=x');
  });

  test('home when nothing says where, or when it would loop back to unlock', () => {
    expect(unlockReturnPath(undefined)).toBe('/');
    expect(unlockReturnPath(null)).toBe('/');
    expect(unlockReturnPath({ from: 3 })).toBe('/');
    expect(unlockReturnPath({ from: 'https://evil.example' })).toBe('/');
    expect(unlockReturnPath({ from: '/unlock' })).toBe('/');
  });
});
