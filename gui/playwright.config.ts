import { defineConfig } from '@playwright/test'

const baseURL = 'http://127.0.0.1:4189'
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  use: { baseURL, channel: process.env.PLAYWRIGHT_CHANNEL, locale: 'zh-CN', colorScheme: 'light' },
  expect: { timeout: 5000 },
  webServer: {
    command: 'npm run build && npm exec -- vite preview --host 127.0.0.1 --port 4189 --strictPort',
    url: baseURL,
    timeout: 120_000,
  },
})
