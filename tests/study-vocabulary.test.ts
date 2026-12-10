import { describe, expect, it } from 'vitest';

import cefrj from '@/data/cefrj-v1.5.json';
import octanove from '@/data/octanove-v1.0.json';
import { classifyWord } from '@/lib/study-vocabulary';

/**
 * 어휘 등급 계약 (docs/plans/paroli-lyrics-reader.md)
 *
 * classifyWord(input, lexicon?) -> 'basic' | 'intermediate' | 'advanced' | null
 * - lexicon 형태는 Readonly<Record<string, readonly string[]>> 이며, 생략하면 저장소에 넣은
 *   CEFR-J 1.5(A1–B2)와 Octanove 1.0(C1–C2) 자료를 함께 읽는다.
 * - 대소문자와 앞뒤 구두점만 정리한 영문 표제어의 정확 일치로 찾는다.
 * - A1–A2 는 basic, B1–B2 는 intermediate, C1–C2 는 advanced.
 * - 등급이 두 밴드에 걸치거나, 목록에 없거나, 한 낱말이 아니면 null. 추측하지 않는다.
 * - 관사·대명사·조동사 같은 기능어는 등급이 있어도 null.
 */

const lexicon = {
  abandon: ['B1'],
  above: ['A1', 'B1'],
  run: ['A1', 'A2'],
  exterior: ['C1'],
  ghost: ['C1', 'C2'],
  slowly: ['B1'],
  "don't": ['A1'],
  the: ['A1'],
  they: ['A1'],
  was: ['A1'],
} as const;

describe('classifyWord', () => {
  it('한 밴드에만 드는 등급을 색 이름으로 돌려준다', () => {
    expect(classifyWord('abandon', lexicon)).toBe('intermediate');
    expect(classifyWord('run', lexicon)).toBe('basic');
    expect(classifyWord('exterior', lexicon)).toBe('advanced');
  });

  it('대소문자와 앞뒤 구두점만 정리하고 낱말 안은 건드리지 않는다', () => {
    expect(classifyWord('Abandon', lexicon)).toBe('intermediate');
    expect(classifyWord('  "abandon,"', lexicon)).toBe('intermediate');
    expect(classifyWord('slowly!', lexicon)).toBe('intermediate');
    expect(classifyWord("don't", lexicon)).toBe('basic');
  });

  it('여러 밴드에 걸친 표제어는 고르지 않는다', () => {
    expect(classifyWord('above', lexicon)).toBeNull();
  });

  it('같은 밴드 안의 두 등급은 하나로 본다', () => {
    expect(classifyWord('ghost', lexicon)).toBe('advanced');
    expect(classifyWord('run', lexicon)).toBe('basic');
  });

  it('목록에 없는 낱말은 null 이다', () => {
    expect(classifyWord('zzzzunlisted', lexicon)).toBeNull();
  });

  it('기능어는 등급이 있어도 null 이다', () => {
    expect(classifyWord('the', lexicon)).toBeNull();
    expect(classifyWord('they', lexicon)).toBeNull();
    expect(classifyWord('was', lexicon)).toBeNull();
  });

  it('한 낱말이 아니거나 비어 있으면 null 이다', () => {
    expect(classifyWord('', lexicon)).toBeNull();
    expect(classifyWord('   ', lexicon)).toBeNull();
    expect(classifyWord('abandon ship', lexicon)).toBeNull();
    expect(classifyWord('123', lexicon)).toBeNull();
  });

  it('저장소 자료를 기본 사전으로 쓴다', () => {
    expect(classifyWord('abandon')).toBe('intermediate');
    expect(classifyWord('exterior')).toBe('advanced');
    expect(classifyWord('the')).toBeNull();
    expect(classifyWord('zzzzunlisted')).toBeNull();
  });
});

const LEVEL_ORDER = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;

function checkData(name: string, data: Record<string, readonly string[]>, allowed: readonly string[]) {
  const entries = Object.entries(data);

  expect(entries.length).toBeGreaterThan(0);

  for (const [headword, levels] of entries) {
    expect(headword, `${name}: 표제어 소문자`).toBe(headword.toLowerCase());
    expect(headword, `${name}: 앞뒤 공백 없음`).toBe(headword.trim());
    expect(levels.length, `${name}: ${headword} 등급 있음`).toBeGreaterThan(0);

    for (const level of levels) {
      expect(allowed, `${name}: ${headword} 의 ${level}`).toContain(level);
    }

    const ordered = [...levels].sort(
      (a, b) => LEVEL_ORDER.indexOf(a as never) - LEVEL_ORDER.indexOf(b as never),
    );
    expect(levels, `${name}: ${headword} 등급 정렬`).toEqual(ordered);
    expect(new Set(levels).size, `${name}: ${headword} 중복 없음`).toBe(levels.length);
  }
}

describe('어휘 자료', () => {
  it('CEFR-J 1.5 는 A1–B2 표제어만 담는다', () => {
    const data = cefrj as Record<string, string[]>;

    expect(Object.keys(data).length).toBeGreaterThan(5000);
    checkData('cefrj', data, ['A1', 'A2', 'B1', 'B2']);
    expect(data.above).toEqual(['A1', 'B1']);
    expect(data.abandon).toEqual(['B1']);
  });

  it('Octanove 1.0 은 C1–C2 표제어만 담는다', () => {
    const data = octanove as Record<string, string[]>;

    expect(Object.keys(data).length).toBeGreaterThan(1000);
    checkData('octanove', data, ['C1', 'C2']);
    expect(data.exterior).toEqual(['C1']);
  });
});
