import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 배포용 빌드(scripts/build-release.sh)만 standalone 서버를 만든다. 개발·테스트는 그대로 next start 를 쓴다.
  output: process.env.PAROLI_STANDALONE === '1' ? 'standalone' : undefined,
  // 영상 파일 경로를 실행 중에 정해서 빌드 추적이 프로젝트 폴더를 넓게 잡는다. 서버에 필요 없는 폴더는 뺀다.
  outputFileTracingExcludes: {
    '*': ['src/**', 'tests/**', 'test-results/**', 'playwright-report/**', '.data/**', 'docs/**'],
  },
  // 개발 테스트(Playwright)는 127.0.0.1 로 접속하고, 원격 개발은 hamsbox 및 Tailscale/LAN 주소로 접속한다.
  // Next 16 은 개발 리소스의 다른 출처를 막으므로 정확한 호스트명/IP 만 허용한다.
  // (스킴·포트·와일드카드는 쓰지 않는다. 포트·스킴은 Origin 비교에서 무시된다.)
  allowedDevOrigins: [
    '127.0.0.1',
    'hamsbox',
    '100.105.226.124',
    'hamsbox.badger-viper.ts.net',
    '192.168.0.104',
  ],
};

export default nextConfig;
