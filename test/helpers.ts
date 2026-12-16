import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
export const root = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TODAY = '2026-12-16';
