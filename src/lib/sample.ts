/**
 * 자체 제작 샘플 콘텐츠.
 *
 * 영상·자막은 `public/sample/` 의 자체 제작 자산이고, 번역과 표현 설명은 이 파일에 직접 적었다.
 * 샘플 항목은 자막 출처가 `{ kind: 'sample' }` 이므로 학습 화면이 AI 없이 번역·설명을 보여 준다.
 */

import { parseCaptions, toSegments } from './captions';
import { createItem, listItems, type LibraryItem } from './library';
import { MediaSource } from './sources';

export const SAMPLE_TITLE = '샘플: 도시의 아침';
export const SAMPLE_VIDEO_PATH = '/sample/intro.mp4';
export const SAMPLE_CAPTIONS_PATH = '/sample/intro.vtt';
export const SAMPLE_FILE_NAME = 'intro.mp4';

/** 자체 제작 자산이라 수정 시각을 고정해 두어 재선택 비교가 흔들리지 않게 한다. */
const SAMPLE_MODIFIED_AT = Date.UTC(2026, 0, 1, 0, 0, 0);

/** 구간 순서대로의 한국어 번역. README 의 샘플 표와 같다. */
export const SAMPLE_TRANSLATIONS = [
  '도시는 아침 햇빛 속에서 천천히 깨어난다.',
  '나는 커피를 내리고 빗소리를 듣는다.',
  '작은 멈춤 하나하나가 그 말을 다시 듣게 해 준다.',
];

/** 샘플 문장에 나오는 표현의 문맥 설명. 소문자로 비교한다. */
export const SAMPLE_EXPRESSIONS: Record<string, string> = {
  the: 'the: 이미 알고 있는 대상을 가리키는 관사. 여기서는 특정한 도시와 아침 햇빛을 가리킨다.',
  city: 'city: 도시.',
  wakes: 'wake: 잠에서 깨다. 도시가 사람처럼 깨어난다고 표현했다.',
  slowly: 'slowly: 천천히. 동작이 느리게 진행되는 모습을 나타낸다.',
  in: 'in: …안에서. 시간이나 공간의 범위를 나타낸다.',
  morning: 'morning: 아침.',
  light: 'light: 빛. morning light 는 아침 햇빛.',
  i: 'I: 나. 말하는 사람 자신.',
  make: 'make: 만들다. 여기서는 커피를 내린다는 뜻.',
  coffee: 'coffee: 커피.',
  and: 'and: 그리고. 두 행동을 이어 준다.',
  listen: 'listen: 귀 기울여 듣다. listen to the rain 은 빗소리를 듣다.',
  to: 'to: listen to 처럼 동작이 향하는 대상을 이어 주는 전치사.',
  rain: 'rain: 비, 빗소리.',
  every: 'every: 모든 …마다.',
  small: 'small: 작은.',
  pause: 'pause: 잠깐 멈춤. 문장을 다시 듣기 위해 멈추는 행동.',
  helps: 'help: 돕다. help me hear 는 내가 듣도록 돕는다.',
  me: 'me: 나를.',
  hear: 'hear: 듣다. hear the words again 은 그 말을 다시 듣다.',
  words: 'words: 말, 단어들.',
  again: 'again: 다시.',
  'morning light': 'morning light: 아침 햇빛.',
  'wakes slowly': 'wake slowly: 천천히 잠에서 깨어나다.',
  'make coffee': 'make coffee: 커피를 내리다(만들다).',
  'listen to': 'listen to: …에 귀 기울여 듣다.',
  'listen to the rain': 'listen to the rain: 빗소리에 귀를 기울이다.',
  'small pause': 'small pause: 짧은 멈춤.',
  'hear the words': 'hear the words: 그 말을 알아듣다.',
  'hear the words again': 'hear the words again: 그 말을 다시 또렷이 듣다.',
};

export function sampleTranslation(segmentIndex: number): string | null {
  return SAMPLE_TRANSLATIONS[segmentIndex] ?? null;
}

export function sampleExpression(expression: string): string | null {
  const key = expression.trim().replace(/\s+/g, ' ').toLowerCase();
  return SAMPLE_EXPRESSIONS[key] ?? null;
}

/** 샘플 영상을 브라우저에서 재생할 수 있는 File 로 읽는다. 서버에 업로드하지 않는다. */
export async function loadSampleFile(): Promise<File> {
  const response = await fetch(SAMPLE_VIDEO_PATH);
  if (!response.ok) {
    throw new Error('샘플 영상을 불러오지 못했습니다. 네트워크를 확인해 주세요.');
  }

  const blob = await response.blob();
  return new File([blob], SAMPLE_FILE_NAME, {
    type: blob.type || 'video/mp4',
    lastModified: SAMPLE_MODIFIED_AT,
  });
}

async function loadSampleCaptions() {
  const response = await fetch(SAMPLE_CAPTIONS_PATH);
  if (!response.ok) {
    throw new Error('샘플 자막을 불러오지 못했습니다. 네트워크를 확인해 주세요.');
  }

  const text = await response.text();
  const { cues } = parseCaptions(text, 'vtt');
  return { cues, segments: toSegments(cues) };
}

/** 샘플 항목이 있으면 그대로 쓰고, 없으면 만들어 보관한다. */
export async function ensureSampleItem(): Promise<LibraryItem> {
  const items = await listItems();
  const existing = items.find((item) => item.captionSource?.kind === 'sample');
  if (existing) return existing;

  const file = await loadSampleFile();
  const { cues, segments } = await loadSampleCaptions();

  return createItem({
    title: SAMPLE_TITLE,
    media: MediaSource.local({
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
    }),
    captionSource: { kind: 'sample', label: '자체 제작 샘플' },
    cues,
    segments,
  });
}
