import type { Store } from '../store.ts';
import type { Connection } from '../demo-data.ts';
import type { Ops } from '../ops/leasing.ts';

export interface WebContext { store: Store; today: string; connections: Connection[]; x: Ops }
export const STAFF_NAME = 'Kim (leasing)';
