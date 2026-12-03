import { expect, test } from 'vitest';
import type { Logger } from 'vite';
import { dedupeErrors } from './dev.js';

test('dedupeErrors logs each distinct underlying error once across Vite message variants', () => {
  const calls: string[] = [];
  const base = { error: (msg: string) => calls.push(msg) } as unknown as Logger;
  const logger = dedupeErrors(base);
  const missing = 'countries.tsx: import @iconify-icons/flag/bw-4x3 is absent from Facet runtime facet@demo';
  const other = 'countries.tsx: import @iconify-icons/flag/ke-4x3 is absent from Facet runtime facet@demo';
  for (let i = 0; i < 3; i++) logger.error(`Pre-transform error: ${missing}`, { error: new Error(missing) });
  logger.error(`Internal server error: ${missing}`, { error: new Error(missing) });
  logger.error(`Pre-transform error: ${other}`, { error: new Error(other) });
  logger.error('plain failure');
  logger.error('plain failure');
  expect(calls).toEqual([`Pre-transform error: ${missing}`, `Pre-transform error: ${other}`, 'plain failure']);
});
