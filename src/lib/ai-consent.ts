/**
 * AI 전송 동의 상태.
 *
 * 기기당 최초 1회 사용자가 전송 범위 안내를 수락하면 이후 단어·문장 조회에서는
 * 확인창을 생략하고 바로 요청한다. 취소 시에는 저장하지 않는다.
 */

const AI_CONSENT_KEY = 'paroli:ai-consent';

export function hasAiConsent(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(AI_CONSENT_KEY) === 'granted';
  } catch {
    return false;
  }
}

export function grantAiConsent(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AI_CONSENT_KEY, 'granted');
  } catch {
    // 프라이빗 모드 등에서 저장소가 막혀도 세션 동작은 이어 간다.
  }
}
