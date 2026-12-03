import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // 개발 테스트(Playwright)는 127.0.0.1 로 접속한다. Next 16 은 개발 리소스의 다른 출처를 막으므로
  // 이 주소만 허용한다. 프로덕션 검사에는 영향이 없다.
  allowedDevOrigins: ['127.0.0.1'],
};

export default nextConfig;
