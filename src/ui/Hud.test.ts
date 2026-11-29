import { describe, expect, it } from 'vitest';
import { formatTime } from './Hud';

describe('formatTime', () => {
  it('formats zero, negative, sub-minute, and multi-minute times with centisecond truncation', () => {
    expect(formatTime(0)).toBe('00:00.00');
    expect(formatTime(-5.42)).toBe('00:00.00');
    expect(formatTime(9.05)).toBe('00:09.05');
    expect(formatTime(31.999)).toBe('00:31.99');
    expect(formatTime(60)).toBe('01:00.00');
    expect(formatTime(125.437)).toBe('02:05.43');
  });
});
