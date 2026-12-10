/*
 * Paroli 서비스 워커 — 설치형 PWA 의 제한된 오프라인.
 *
 * 캐시 허용 목록
 * - 문서: `/`, `/saved`, `/add`, `/watch/<id>` 만.
 * - 비문서: `/_next/static/` 의 정적 자산과 아래 PRECACHE_ASSETS 에 선언한 파일만.
 * 그 밖의 `/api/` 요청, 임의의 같은 출처 GET, RSC 요청은 저장하지 않는다.
 * IndexedDB 는 건드리지 않는다. 저장 목록·진행 기록은 화면이 IndexedDB 에서 직접 읽는다.
 */

const CACHE_NAME = 'paroli-cache-v4';
const PRECACHE_PAGES = ['/', '/saved'];
const PRECACHE_ASSETS = [
  '/manifest.webmanifest',
  '/sample/intro.vtt',
  '/sample/intro.mp4',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

const DOCUMENT_PATHS = new Set(['/', '/saved', '/add']);
const STATIC_PREFIX = '/_next/static/';

function isCacheableDocument(pathname) {
  if (DOCUMENT_PATHS.has(pathname)) return true;
  return /^\/watch\/[^/]+\/?$/.test(pathname);
}

function isCacheableAsset(url) {
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith('/api/')) return false;
  if (url.pathname.startsWith(STATIC_PREFIX)) return true;

  return PRECACHE_ASSETS.includes(url.pathname);
}

async function safePut(cache, request, response) {
  try {
    await cache.put(request, response);
    return true;
  } catch {
    return false;
  }
}

async function addQuietly(cache, rawUrl) {
  let url;
  try {
    url = new URL(rawUrl, self.location.origin);
  } catch {
    return;
  }

  if (!isCacheableAsset(url)) return;

  try {
    const response = await fetch(new Request(url.href, { cache: 'reload' }));
    if (!response.ok) return;
    await safePut(cache, url.href, response.clone());
  } catch {
    // 한 자산이 없어도 나머지 캐시는 유지한다.
  }
}

/** 문서 HTML 안의 같은 출처 정적 자산 경로를 모은다(RSC 페이로드의 청크 참조 포함). */
function collectAssetUrls(html) {
  const urls = new Set();

  const staticPattern = /\/_next\/static\/[A-Za-z0-9_./@%~+-]+/g;
  let match = staticPattern.exec(html);
  while (match) {
    urls.add(match[0]);
    match = staticPattern.exec(html);
  }

  const tagPattern = /<(?:script|link)[^>]+(?:src|href)="([^"]+)"/g;
  match = tagPattern.exec(html);
  while (match) {
    if (match[1].startsWith('/')) urls.add(match[1]);
    match = tagPattern.exec(html);
  }

  return [...urls].filter((url) => isCacheableAsset(new URL(url, self.location.origin)));
}

/**
 * 화면 문서를 미리 받아 두고, 그 문서가 실행에 필요로 하는 정적 자산도 함께 받는다.
 * 이렇게 해야 설치 직후 방문하지 않은 `/saved` 도 오프라인에서 초기화되어 IndexedDB 를 읽는다.
 */
async function precacheDocument(cache, url) {
  try {
    if (!isCacheableDocument(new URL(url, self.location.origin).pathname)) return;

    const response = await fetch(new Request(url, { cache: 'reload' }));
    if (!response.ok) return;

    const html = await response.clone().text();
    await safePut(cache, url, response);
    await Promise.all(collectAssetUrls(html).map((asset) => addQuietly(cache, asset)));
  } catch {
    // 문서 하나가 실패해도 나머지 설치는 계속한다.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      await Promise.all(PRECACHE_PAGES.map((page) => precacheDocument(cache, page)));
      await Promise.all(PRECACHE_ASSETS.map((asset) => addQuietly(cache, asset)));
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

async function handleNavigation(request, url) {
  const cache = await caches.open(CACHE_NAME);

  try {
    const response = await fetch(request);
    if (response.ok && isCacheableDocument(url.pathname)) {
      await safePut(cache, request, response.clone());
    }
    return response;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    // 방문하지 않았거나 허용 목록 밖인 주소는 저장 목록으로 복구한다.
    const saved = await cache.match('/saved');
    if (saved) return Response.redirect(new URL('/saved', self.location.origin).href, 302);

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
    if (response.ok) await safePut(cache, request, response.clone());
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
    event.respondWith(handleNavigation(request, url));
    return;
  }

  // 정적 자산만 다룬다. RSC·임의 GET 은 브라우저에 그대로 맡긴다.
  if (!isCacheableAsset(url)) return;

  event.respondWith(handleAsset(request));
});
