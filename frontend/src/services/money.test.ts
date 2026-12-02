import { describe, expect, it } from 'vitest';
import { formatMoney } from './money';

describe('formatMoney', () => {
  it('preserves exact decimal amounts beyond JavaScript number precision', () => {
    expect(formatMoney('9007199254740993.01')).toBe('৳9,007,199,254,740,993.01');
    expect(formatMoney('-1234.50')).toBe('-৳1,234.50');
  });
});
