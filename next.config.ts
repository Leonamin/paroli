import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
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
