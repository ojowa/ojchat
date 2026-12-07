import { isValidEmail, normalizeEmail } from './validators';

describe('email input normalization and validation', () => {
  it('trims whitespace and normalizes email casing', () => {
    expect(normalizeEmail('  Person@Example.COM  ')).toBe('person@example.com');
  });

  it('rejects malformed email addresses', () => {
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail(normalizeEmail('  person@example.com  '))).toBe(true);
  });
});
