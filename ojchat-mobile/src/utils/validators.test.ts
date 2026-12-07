import { isValidEmail, isValidPassword, normalizeEmail } from './validators';

describe('email input normalization and validation', () => {
  it('trims whitespace and normalizes email casing', () => {
    expect(normalizeEmail('  Person@Example.COM  ')).toBe('person@example.com');
  });

  it('rejects malformed email addresses', () => {
    expect(isValidEmail('not-an-email')).toBe(false);
    expect(isValidEmail(normalizeEmail('  person@example.com  '))).toBe(true);
  });
});

describe('password policy', () => {
  it('accepts 8-128 characters with all required character classes', () => {
    expect(isValidPassword('Strong-pass-123!')).toBe(true);
    expect(isValidPassword(`A1!${'a'.repeat(125)}`)).toBe(true);
  });

  it('rejects short, long, or incomplete passwords', () => {
    expect(isValidPassword('Aa1!abc')).toBe(false);
    expect(isValidPassword(`Aa1!${'a'.repeat(125)}`)).toBe(false);
    expect(isValidPassword('lowercase1!')).toBe(false);
    expect(isValidPassword('UPPERCASE1!')).toBe(false);
    expect(isValidPassword('NoNumbers!!')).toBe(false);
    expect(isValidPassword('NoSymbol123')).toBe(false);
  });
});
