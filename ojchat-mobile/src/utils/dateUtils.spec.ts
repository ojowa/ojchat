import { formatMessageDateTime, formatMessageTime } from './dateUtils';

describe('formatMessageTime', () => {
  it('formats valid timestamps', () => {
    expect(formatMessageTime('2026-12-02T12:00:00.000Z')).not.toBe('');
  });

  it('returns an empty string for missing or invalid timestamps', () => {
    expect(formatMessageTime('not-a-date')).toBe('');
    expect(formatMessageTime(undefined)).toBe('');
  });

  it('includes the calendar date for call logs', () => {
    expect(formatMessageDateTime('2026-12-02T12:00:00.000Z')).toContain('2026');
  });
});
