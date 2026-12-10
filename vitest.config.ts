import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

/**
 * 단위 테스트는 외부 서비스에 접속하지 않는다.
 * 테스트 프로세스에는 AI 키를 비워 두어 /api/explain 이 '미설정' 상태로 동작하게 한다.
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**', '.next/**'],
    env: {
      NODE_ENV: 'test',
      PAROLI_DISABLE_AI: '1',
      PAROLI_AI_PROVIDER: '',
      PAROLI_AI_MODEL: '',
      PAROLI_AI_URL: '',
      PAROLI_AI_API_KEY: '',
      PAROLI_AI_BASE_URL: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      GOOGLE_GENERATIVE_AI_API_KEY: '',
    },
  },
});
