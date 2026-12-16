import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('landing analytics', () => {
  it('loads the shared analytics tracker', () => {
    expect(readFileSync('index.html', 'utf8')).toContain('<script data-site-id="8">');
    expect(readFileSync('index.html', 'utf8')).toContain('Keep only the referring origin');
    expect(readFileSync('index.html', 'utf8')).toContain('Only known campaign labels are sent');
  });
});
