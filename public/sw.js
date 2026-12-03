/*
 * Paroli 서비스 워커 — 설치형 PWA 의 제한된 오프라인.
 *
 * 캐시하는 것: 앱 화면(방문한 문서), 같은 출처의 정적 파일, 자체 제작 샘플 자산.
 * 캐시하지 않는 것: 타사(YouTube) 재생 요청, 사용자 파일, `/api/` 요청과 응답.
 * IndexedDB 는 건드리지 않는다. 저장 목록·진행 기록은 화면이 IndexedDB 에서 직접 읽는다.
 */

const CACHE_NAME = 'paroli-cache-v1';
const PRECACHE_PAGES = ['/', '/saved'];
const PRECACHE_ASSETS = [
  '/manifest.webmanifest',
  '/sample/intro.vtt',
  '/sample/intro.mp4',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

async function addQuietly(cache, url) {
  try {
    await cache.add(new Request(url, { cache: 'reload' }));
  } catch {
    // 한 자산이 없어도 나머지 캐시는 유지한다.
  }
}

/** 미리 캐시한 문서가 참조하는 같은 출처 스크립트도 함께 받아 둔다(오프라인에서 화면이 살아나도록). */
async function precacheScripts(cache) {
  for (const page of PRECACHE_PAGES) {
    try {
      const response = await cache.match(page);
      if (!response) continue;

      const html = await response.clone().text();
      const sources = new Set();
      const pattern = /<script[^>]+src="([^"]+)"/g;
      let match = pattern.exec(html);

      while (match) {
        if (match[1].startsWith('/')) sources.add(match[1]);
        match = pattern.exec(html);
      }

      await Promise.all([...sources].map((source) => addQuietly(cache, source)));
    } catch {
      // 문서 파싱 실패는 무시한다. 다음 방문에서 다시 캐시된다.
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(PRECACHE_PAGES.map((page) => addQuietly(cache, page)));
      await Promise.all(PRECACHE_ASSETS.map((asset) => addQuietly(cache, asset)));
      await precacheScripts(cache);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('paroli-cache-') && key !== CACHE_NAME)
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

async function handleNavigation(request) {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    // 방문하지 않은 주소는 라이브러리로 복구한다. 문서는 설치 때 미리 받아 둔다.
    const home = await cache.match('/');
    if (home) return Response.redirect(new URL('/', self.location.origin).href, 302);

    return new Response('오프라인입니다. 연결을 확인한 뒤 다시 열어 주세요.', {
      status: 503,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  }
}

async function handleAsset(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;

  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 타사 재생·자막 요청과 AI API 는 가로채지도, 캐시하지도 않는다.
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigation(request));
    return;
  }

  event.respondWith(handleAsset(request));
});
