import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { authDir } from './config';
import type { PaidTier } from './tiers';

export interface Capabilities {
  guestOk: boolean;
  userAuth: boolean;
  adminAuth: boolean;
  /** Which paid tiers have a usable seeded session this run. */
  tiers: Record<PaidTier, boolean>;
  notes: string[];
}

const EMPTY: Capabilities = {
  guestOk: false,
  userAuth: false,
  adminAuth: false,
  tiers: { free: false, air: false, plus: false, pro: false },
  notes: [],
};

/** Read the capabilities snapshot written by global-setup. */
export function capabilities(): Capabilities {
  try {
    const parsed = JSON.parse(readFileSync(resolve(authDir, 'capabilities.json'), 'utf8')) as Partial<Capabilities>;
    return { ...EMPTY, ...parsed, tiers: { ...EMPTY.tiers, ...(parsed.tiers ?? {}) } };
  } catch {
    return EMPTY;
  }
}
