import type { BrandKit } from '../../../../backend/base44/shared/contracts/project.ts';
import type { ServiceResult } from '../../../../backend/base44/shared/contracts/result.ts';

export type BrandKitSeedKey = 'sportsbook' | 'energy_drink';

export type BrandKitSeed = Omit<BrandKit, 'kitId' | 'kitRevision' | 'ownerId'> & {
  readonly seedKey: BrandKitSeedKey;
};

export const DEFAULT_BRAND_KITS: readonly BrandKitSeed[] = [
  {
    seedKey: 'sportsbook',
    brandName: 'Sportsbook',
    category: 'Sportsbook',
    tone: 'Confident and energetic',
    primaryHex: '#F6D5B0',
    accentHex: '#121316',
    fontFamily: 'system-ui',
    logoAssetId: null,
    bannedWords: ['CASHED!', 'EASY MONEY!', 'EZ MONEY!', 'GUARANTEED!', 'FREE CASH!', 'RISK FREE!'],
    fallbackSfx: ['CLUTCH!', 'SNIPED!'],
  },
  {
    seedKey: 'energy_drink',
    brandName: 'Energy Drink',
    category: 'Energy Drink',
    tone: 'Fast and expressive',
    primaryHex: '#B8EBD0',
    accentHex: '#121316',
    fontFamily: 'system-ui',
    logoAssetId: null,
    bannedWords: [],
    fallbackSfx: ['POWER UP!', 'IGNITE!'],
  },
];

export interface BrandKitSeedStore {
  /** Ensure one stable result for ownerId and seedKey. Preserve a creator's existing edits. */
  ensureOwnerKit(ownerId: string, seed: BrandKitSeed): Promise<BrandKit>;
}

export async function seedOwnerBrandKits(
  creatorId: string | null,
  store: BrandKitSeedStore,
): Promise<ServiceResult<readonly BrandKit[]>> {
  if (!creatorId) {
    return { status: 'failed', error: { code: 'unauthenticated', message: 'Sign in to create your brand kits.' } };
  }
  const kits = await Promise.all(DEFAULT_BRAND_KITS.map((seed) => store.ensureOwnerKit(creatorId, seed)));
  if (kits.some((kit) => kit.ownerId !== creatorId) || new Set(kits.map((kit) => kit.kitId)).size !== kits.length) {
    return { status: 'failed', error: { code: 'unexpected', message: 'The brand kit seeds could not be confirmed.' } };
  }
  return { status: 'ready', value: kits };
}
