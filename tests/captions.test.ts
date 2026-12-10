import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parseCaptions, toSegments } from '@/lib/captions';

/**
 * 자막 계약
 * - parseCaptions(text, format) -> { cues: Cue[], warnings: string[] }
 *   Cue = { id, startMs, endMs, text }, 시작 시간 오름차순(동률은 파일 순).
 *   유효 큐가 하나도 없으면 Error 를 던진다. 2 MiB 초과 입력도 Error.
 * - toSegments(cues) -> Segment[] = { id, cueIds, startMs, endMs, text }
 */

const fixture = (...segments: string[]) =>
  readFileSync(path.join(process.cwd(), 'tests', 'fixtures', ...segments), 'utf8');

const cue = (id: string, startMs: number, endMs: number, text: string) => ({
  id,
  startMs,
  endMs,
  text,
});

describe('parseCaptions', () => {
  it('SRT 파일의 큐를 밀리초와 텍스트로 읽는다', () => {
    const { cues, warnings } = parseCaptions(fixture('sample.srt'), 'srt');

    expect(warnings).toEqual([]);
    expect(cues.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 1200],
      [1200, 4000],
      [4600, 8000],
    ]);
    expect(cues.map(({ text }) => text)).toEqual([
      'The city wakes',
      'slowly in the morning light.',
      'I make coffee and listen to the rain.',
    ]);
    expect(new Set(cues.map(({ id }) => id)).size).toBe(3);
  });

  it('BOM·CRLF·WebVTT 헤더·NOTE/STYLE 블록·큐 설정을 처리하고 태그를 원시 HTML 로 남기지 않는다', () => {
    const vtt = [
      '\ufeffWEBVTT - Paroli sample',
      '',
      'NOTE 직접 작성한 테스트 자막',
      'NOTE 두 번째 줄',
      '',
      'STYLE',
      '::cue { color: lime; }',
      '',
      'intro',
      '00:00:01.000 --> 00:00:02.500 align:start position:10%',
      '<i>Hello</i> there.',
      '',
      '00:00:02.500 --> 00:00:04.000',
      'General <b>Kenobi</b>.',
      '',
    ].join('\r\n');

    const { cues } = parseCaptions(vtt, 'vtt');

    expect(cues).toHaveLength(2);
    expect(cues[0].startMs).toBe(1000);
    expect(cues[0].endMs).toBe(2500);
    expect(cues[0].text).toBe('Hello there.');
    expect(cues[1].text).toBe('General Kenobi.');
    for (const parsed of cues) expect(parsed.text).not.toContain('<');
  });

  it('파일에 뒤섞인 큐를 시작 시간 순으로 정렬한다', () => {
    const srt = [
      '1',
      '00:00:05,000 --> 00:00:06,000',
      'Second cue',
      '',
      '2',
      '00:00:01,000 --> 00:00:02,000',
      'First cue',
      '',
    ].join('\n');

    const { cues } = parseCaptions(srt, 'srt');

    expect(cues.map(({ text }) => text)).toEqual(['First cue', 'Second cue']);
  });

  it('잘못된 시간 표기는 경고로 남기고 나머지 큐는 살린다', () => {
    const { cues, warnings } = parseCaptions(fixture('malformed.vtt'), 'vtt');

    expect(cues).toHaveLength(2);
    expect(cues.map(({ text }) => text)).toEqual([
      'This cue is fine.',
      'Another good cue.',
    ]);
    expect(warnings.length).toBeGreaterThanOrEqual(1);
  });

  it('유효한 큐가 하나도 없으면 실패한다', () => {
    const empty = ['WEBVTT', '', '00:00:xx.000 --> 00:00:02.000', 'broken', ''].join('\n');

    expect(() => parseCaptions(empty, 'vtt')).toThrow();
    expect(() => parseCaptions('', 'srt')).toThrow();
  });

  it('2 MiB 를 넘는 자막 파일은 거부한다', () => {
    const tooLarge = `${'1\n00:00:00,000 --> 00:00:01,000\npadding\n\n'.repeat(1)}${'x'.repeat(2 * 1024 * 1024)}`;

    expect(() => parseCaptions(tooLarge, 'srt')).toThrow();
  });
});

describe('toSegments', () => {
  it('문장부호까지 이어지는 연속 큐를 하나의 학습 구간으로 합친다', () => {
    const { cues } = parseCaptions(fixture('sample.srt'), 'srt');

    const segments = toSegments(cues);

    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({
      startMs: 0,
      endMs: 4000,
      text: 'The city wakes slowly in the morning light.',
    });
    expect(segments[0].cueIds).toEqual([cues[0].id, cues[1].id]);
    expect(segments[1]).toMatchObject({ startMs: 4600, endMs: 8000 });
    expect(segments[1].cueIds).toEqual([cues[2].id]);
    expect(new Set(segments.map(({ id }) => id)).size).toBe(2);
  });

  it('한 큐 안의 문장은 쪼개지 않는다', () => {
    const segments = toSegments([cue('c1', 0, 3000, 'Hi. Bye.')]);

    expect(segments).toHaveLength(1);
    expect(segments[0]).toMatchObject({ startMs: 0, endMs: 3000, text: 'Hi. Bye.' });
    expect(segments[0].cueIds).toEqual(['c1']);
  });

  it('500ms 를 넘는 틈에서는 새 구간을 시작한다', () => {
    const merged = toSegments([
      cue('c1', 0, 1000, 'Same sentence'),
      cue('c2', 1500, 2500, 'still going.'),
    ]);
    expect(merged).toHaveLength(1);

    const split = toSegments([
      cue('c1', 0, 1000, 'Same sentence'),
      cue('c2', 1501, 2500, 'still going.'),
    ]);
    expect(split).toHaveLength(2);
    expect(split[1].startMs).toBe(1501);
  });

  it('병합 결과가 12초를 넘으면 새 구간을 시작한다', () => {
    const segments = toSegments([
      cue('c1', 0, 6000, 'This is the first half.'),
      cue('c2', 6000, 13000, 'This is the second half.'),
    ]);

    expect(segments).toHaveLength(2);
    expect(segments[0]).toMatchObject({ startMs: 0, endMs: 6000 });
    expect(segments[1]).toMatchObject({ startMs: 6000, endMs: 13000 });
  });

  it('원본 큐 경계를 유지하고 시간을 보간하지 않는다', () => {
    const segments = toSegments([
      cue('c1', 0, 1000, 'One,'),
      cue('c2', 1000, 2000, 'two,'),
      cue('c3', 2000, 3000, 'three.'),
    ]);

    expect(segments).toHaveLength(1);
    expect(segments[0].startMs).toBe(0);
    expect(segments[0].endMs).toBe(3000);
    expect(segments[0].cueIds).toEqual(['c1', 'c2', 'c3']);
  });
});
