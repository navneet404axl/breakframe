import {
  MAX_SFX_LENGTH,
  type BrandGuardrails,
  type BrandKit,
  type GuardedCopy,
} from '../../../backend/base44/shared/contracts/project.ts';

const CLAIM_CHARACTERS: Readonly<Record<string, string>> = {
  '0': 'O',
  '1': 'I',
  '2': 'Z',
  '3': 'E',
  '4': 'A',
  '5': 'S',
  '6': 'G',
  '7': 'T',
  '8': 'B',
  А: 'A',
  В: 'B',
  Е: 'E',
  К: 'K',
  М: 'M',
  Н: 'H',
  О: 'O',
  Р: 'P',
  С: 'C',
  Т: 'T',
  Х: 'X',
  І: 'I',
  Ѕ: 'S',
  Ү: 'Y',
  Α: 'A',
  Β: 'B',
  Ε: 'E',
  Η: 'H',
  Ι: 'I',
  Κ: 'K',
  Μ: 'M',
  Ν: 'N',
  Ο: 'O',
  Ρ: 'P',
  Τ: 'T',
  Χ: 'X',
  Υ: 'Y',
  Ζ: 'Z',
};

const LEET_PUNCTUATION: Readonly<Record<string, string>> = { '@': 'A', $: 'S', '!': 'I', '|': 'I' };
const EASY_MONEY_ALIASES = ['EASYMONEY', 'EZMONEY'] as const;

function normalizeClaim(text: string): string {
  return Array.from(text.normalize('NFKD').toUpperCase(), (char) => CLAIM_CHARACTERS[char] ?? char)
    .join('')
    .replace(/[^\p{L}\p{N}@$!|]/gu, '');
}

function skipSeparators(prefixes: Set<number>, phrase: readonly string[]) {
  for (let index = 0; index < phrase.length; index++) {
    if (prefixes.has(index) && LEET_PUNCTUATION[phrase[index]]) prefixes.add(index + 1);
  }
}

function matchesClaim(copy: string, phrase: readonly string[], wholeCopy = false): boolean {
  let prefixes = new Set([0]);
  skipSeparators(prefixes, phrase);
  for (const character of copy) {
    const leet = LEET_PUNCTUATION[character];
    // Track matching prefixes so optional symbols in either string stay bounded.
    const next = leet ? new Set(prefixes) : new Set<number>();
    if (!wholeCopy) next.add(0);
    for (const index of prefixes) {
      const expected = phrase[index];
      if ((LEET_PUNCTUATION[expected] ?? expected) === (leet ?? character)) next.add(index + 1);
    }
    skipSeparators(next, phrase);
    if (!wholeCopy && next.has(phrase.length)) return true;
    prefixes = next;
  }
  return prefixes.has(phrase.length);
}

function hasAlphanumeric(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(text);
}

function matchedBan(normalized: string, bannedWords: readonly string[]): string | undefined {
  return bannedWords.find((phrase) => {
    const banned = normalizeClaim(phrase);
    if (!hasAlphanumeric(banned)) return false;
    const characters = Array.from(banned);
    return matchesClaim(normalized, characters)
      || (EASY_MONEY_ALIASES.some((alias) => matchesClaim(alias, characters, true))
        && EASY_MONEY_ALIASES.some((alias) => matchesClaim(normalized, Array.from(alias))));
  });
}

function blockingReason(copy: string, kit: BrandKit): string | null {
  if (copy.length > MAX_SFX_LENGTH) return `SFX copy exceeds ${MAX_SFX_LENGTH} characters.`;
  const normalized = normalizeClaim(copy);
  if (!hasAlphanumeric(normalized)) return 'SFX copy needs a letter or number.';
  const banned = matchedBan(normalized, kit.bannedWords);
  return banned ? `Matches the brand's blocked phrase “${banned}”.` : null;
}

function reviewCopy(draftSfx: string, kit: BrandKit): GuardedCopy {
  const candidate = draftSfx.trim();
  const reason = blockingReason(candidate, kit);
  if (!reason) {
    return { draftSfx, finalSfx: candidate, wasBlocked: false, blockedReason: null };
  }

  const fallback = kit.fallbackSfx.map((text) => text.trim())
    .find((text) => blockingReason(text, kit) === null);
  return { draftSfx, finalSfx: fallback ?? null, wasBlocked: true, blockedReason: reason };
}

export const brandGuardrails: BrandGuardrails = { reviewCopy };
