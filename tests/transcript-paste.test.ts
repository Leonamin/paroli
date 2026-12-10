import { describe, expect, it } from 'vitest';

import { parsePastedTranscript } from '@/lib/transcript-paste';

/**
 * 붙여넣은 스크립트 파서 계약 (docs/plans/paroli-caption-modes.md)
 *
 * - `m:ss` / `mm:ss` / `h:mm:ss` 가 단독 행이거나 공백 뒤 문장이 붙은 행을 읽는다.
 * - 다음 시간표시 전까지의 한 줄·여러 줄을 합치고, 머리말·빈 줄·CRLF·BOM 은 무시한다.
 * - 종료는 min(다음 시작, 시작+8초), 마지막 큐는 시작+4초로 추정한다.
 * - 빈 입력, 유효 블록 없음, 텍스트 없는 타임스탬프, 중복·역순 시각, 2 MiB 초과는 Error.
 * - 큐 ID 는 순번(`cue-1`)으로 결정한다. 문장은 HTML 로 해석하지 않는다.
 */

describe('parsePastedTranscript', () => {
  it('단독 시각과 같은 줄 문장을 읽고 다음 시작까지 문장을 합친다', () => {
    const cues = parsePastedTranscript(
      ['0:00', 'Hello world', '', '0:03 This is inline', 'next line'].join('\n'),
    );

    expect(cues).toEqual([
      { id: 'cue-1', startMs: 0, endMs: 3000, text: 'Hello world' },
      { id: 'cue-2', startMs: 3000, endMs: 7000, text: 'This is inline next line' },
    ]);
  });

  it('CRLF 와 BOM, 첫 시각 앞 머리말과 빈 줄을 무시한다', () => {
    const text =
      '\uFEFFPasted script\r\nTitle: demo\r\n\r\n0:00\r\nHello\r\nworld\r\n1:30\r\nBye\r\n';

    const cues = parsePastedTranscript(text);

    expect(cues).toEqual([
      { id: 'cue-1', startMs: 0, endMs: 8000, text: 'Hello world' },
      { id: 'cue-2', startMs: 90000, endMs: 94000, text: 'Bye' },
    ]);
  });

  it('긴 공백은 8초로 자르고 마지막 큐는 4초로 잡는다', () => {
    const cues = parsePastedTranscript('0:00\nFirst\n0:20\nSecond');

    expect(cues.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([
      [0, 8000],
      [20000, 24000],
    ]);
  });

  it('mm:ss 와 h:mm:ss 를 초 단위로 계산한다', () => {
    const cues = parsePastedTranscript('0:05\nFive\n1:01:02\nHour');

    expect(cues.map(({ startMs }) => startMs)).toEqual([5000, 3_662_000]);
    expect(cues[0].endMs).toBe(13_000);
    expect(cues[1].endMs).toBe(3_666_000);
  });

  it('시간 표시가 중복되면 Error 다', () => {
    expect(() => parsePastedTranscript('0:03\nfirst\n0:03\nsecond')).toThrow(/중복|역순|뒤로/);
  });

  it('시간 표시가 뒤로 가면 Error 다', () => {
    expect(() => parsePastedTranscript('0:10\nfirst\n0:05\nsecond')).toThrow(/중복|역순|뒤로/);
  });

  it('시간 표시가 하나도 없으면 Error 다', () => {
    expect(() => parsePastedTranscript('Just a sentence.\nAnother sentence.')).toThrow(/시간 표시/);
  });

  it('빈 입력은 Error 다', () => {
    expect(() => parsePastedTranscript('   \n\n')).toThrow(/비어/);
  });

  it('타임스탬프 뒤에 문장이 없으면 Error 다', () => {
    expect(() => parsePastedTranscript('0:00\n0:05\nText')).toThrow(/자막 문장/);
  });

  it('초와 시가 있을 때의 분 범위를 벗어나면 Error 다', () => {
    expect(() => parsePastedTranscript('0:60\ntext')).toThrow(/00~59|시간/);
    expect(() => parsePastedTranscript('1:60:00\ntext')).toThrow(/00~59|시간/);
  });

  it('2 MiB 를 넘으면 Error 다', () => {
    const tooLarge = `0:00\n${'a'.repeat(2 * 1024 * 1024)}`;

    expect(() => parsePastedTranscript(tooLarge)).toThrow(/2 MiB/);
  });

  it('HTML 처럼 보이는 문장도 문자열 그대로 둔다', () => {
    const cues = parsePastedTranscript('0:00\n<b>hello</b> &amp; bye');

    expect(cues[0].text).toBe('<b>hello</b> &amp; bye');
  });
});
