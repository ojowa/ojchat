import { isValidPassword } from './password-policy';

describe('password policy', () => {
  it('accepts passwords in range with all required character classes', () => {
    expect(isValidPassword('Strong-pass-123!')).toBe(true);
    expect(isValidPassword(`A1!${'a'.repeat(125)}`)).toBe(true);
  });

  it('rejects passwords that are too short, too long, or missing a required class', () => {
    expect(isValidPassword('Aa1!abc')).toBe(false);
    expect(isValidPassword(`Aa1!${'a'.repeat(125)}`)).toBe(false);
    expect(isValidPassword('lowercase1!')).toBe(false);
    expect(isValidPassword('UPPERCASE1!')).toBe(false);
    expect(isValidPassword('NoNumbers!!')).toBe(false);
    expect(isValidPassword('NoSymbol123')).toBe(false);
  });
});
