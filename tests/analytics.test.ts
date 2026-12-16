import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('landing analytics', () => {
  it('loads the shared analytics tracker', () => {
    expect(readFileSync('index.html', 'utf8')).toContain('https://rybbit.bezrabotnyi.com/api/script.js?siteId=8');
    expect(readFileSync('index.html', 'utf8')).toContain('Only known campaign labels are sent');
  });
});
