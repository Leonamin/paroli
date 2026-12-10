/**
 * 학습 화면 어휘 등급 분류.
 *
 * 계약 (docs/plans/paroli-lyrics-reader.md)
 * - `classifyWord(input, lexicon?)` 는 대소문자와 앞뒤 구두점만 정리한 영문 표제어를
 *   정확 일치로 찾아 'basic' | 'intermediate' | 'advanced' | null 을 돌려준다.
 * - A1–A2 는 basic, B1–B2 는 intermediate, C1–C2 는 advanced.
 * - 등급이 두 밴드에 걸치거나, 목록에 없거나, 한 낱말이 아니면 추측하지 않고 null.
 * - 관사·대명사·조동사 같은 기능어는 등급이 있어도 null.
 * - lexicon 을 생략하면 번들에 넣은 CEFR-J 1.5(A1–B2)와 Octanove 1.0(C1–C2)를 함께 읽는다.
 *   네트워크 요청 없이 로컬 자료만 쓴다.
 */

import cefrj from '../data/cefrj-v1.5.json';
import octanove from '../data/octanove-v1.0.json';

export type VocabularyBand = 'basic' | 'intermediate' | 'advanced';

export type VocabularyLexicon = Readonly<Record<string, readonly string[]>>;

const BAND_OF_LEVEL: Readonly<Record<string, VocabularyBand>> = {
  A1: 'basic',
  A2: 'basic',
  B1: 'intermediate',
  B2: 'intermediate',
  C1: 'advanced',
  C2: 'advanced',
};

/**
 * 관사·대명사·조동사·전치사처럼 문장을 잇는 기능어.
 * 이런 낱말에 등급 색을 붙이면 읽기 흐름만 방해하므로 기본 제외한다.
 */
const FUNCTION_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'been',
  'being',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'for',
  'from',
  'had',
  'has',
  'have',
  'he',
  'her',
  'hers',
  'herself',
  'him',
  'himself',
  'his',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'itself',
  'may',
  'me',
  'might',
  'must',
  'my',
  'myself',
  'no',
  'nor',
  'not',
  'of',
  'on',
  'or',
  'our',
  'ours',
  'ourselves',
  'out',
  'over',
  'shall',
  'she',
  'should',
  'so',
  'than',
  'that',
  'the',
  'their',
  'theirs',
  'them',
  'themselves',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'to',
  'too',
  'under',
  'up',
  'us',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'whom',
  'whose',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  'yourself',
  'yourselves',
]);

/** 앞뒤 구두점만 지우고 낱말 안의 문자는 그대로 둔다. */
export function normalizeHeadword(input: string): string {
  return input.trim().toLowerCase().replace(/^[^a-z]+/, '').replace(/[^a-z]+$/, '');
}

function bandOfLevels(levels: readonly string[]): VocabularyBand | null {
  const bands = new Set<VocabularyBand>();
  let known = false;

  for (const level of levels) {
    const band = BAND_OF_LEVEL[level];
    if (!band) continue;
    known = true;
    bands.add(band);
  }

  if (!known || bands.size !== 1) return null;

  return [...bands][0] ?? null;
}

function lookup(
  headword: string,
  lexicon: VocabularyLexicon,
): VocabularyBand | null {
  if (!Object.hasOwn(lexicon, headword)) return null;

  const levels = lexicon[headword];
  if (!Array.isArray(levels)) return null;

  return bandOfLevels(levels);
}

let defaultLexicon: VocabularyLexicon | null = null;

function getDefaultLexicon(): VocabularyLexicon {
  if (defaultLexicon) return defaultLexicon;

  const merged: Record<string, string[]> = {};

  for (const source of [cefrj, octanove] as Record<string, readonly string[]>[]) {
    for (const [headword, levels] of Object.entries(source)) {
      const existing = merged[headword];
      if (existing) {
        for (const level of levels) {
          if (!existing.includes(level)) existing.push(level);
        }
      } else {
        merged[headword] = [...levels];
      }
    }
  }

  defaultLexicon = merged;
  return merged;
}

/**
 * 표제어 하나의 등급 밴드를 고른다. 확실하지 않으면 null.
 * 같은 밴드 안의 여러 등급(A1+A2 등)은 하나의 색으로 본다.
 */
export function classifyWord(
  input: string,
  lexicon: VocabularyLexicon = getDefaultLexicon(),
): VocabularyBand | null {
  const headword = normalizeHeadword(input);
  if (headword.length === 0) return null;
  if (/\s/.test(headword)) return null;
  if (FUNCTION_WORDS.has(headword)) return null;

  return lookup(headword, lexicon);
}
