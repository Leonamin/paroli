import { defineConfig, devices } from '@playwright/test';

const isProd = process.env.PAROLI_E2E_PROD === '1';
const port = isProd ? 3100 : 3200;
const baseURL = `http://127.0.0.1:${port}`;

/**
 * 기본 실행(`pnpm e2e`)은 개발 서버에서 학습 흐름 테스트만 돌린다.
 * `PAROLI_E2E_PROD=1 pnpm e2e` 는 빌드된 앱을 3100번 포트에서 띄워 학습·PWA 테스트를 함께 돌린다.
 */
export default defineConfig({
  testDir: 'tests/e2e',
  testMatch: isProd ? ['**/*.spec.ts'] : ['**/study.spec.ts'],
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: isProd
      ? `node ./node_modules/next/dist/bin/next start -H 0.0.0.0 -p ${port}`
      : `node ./node_modules/next/dist/bin/next dev -H 0.0.0.0 -p ${port}`,
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PAROLI_DISABLE_AI: '1',
      PAROLI_AI_PROVIDER: '',
      PAROLI_AI_MODEL: '',
      PAROLI_AI_URL: '',
      PAROLI_AI_API_KEY: '',
      PAROLI_AI_BASE_URL: '',
      OPENAI_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      GOOGLE_GENERATIVE_AI_API_KEY: '',
      // 로컬 .env 에 키가 있어도 E2E 는 실제 TranscriptAPI 를 부르지 않는다.
      TRANSCRIPTAPI_API_KEY: '',
    },
  },
});
