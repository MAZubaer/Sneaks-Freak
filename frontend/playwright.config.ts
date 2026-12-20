import { defineConfig, devices } from '@playwright/test'
import { API_PORT, PLAIN_URL, WEB_PORT } from './e2e/support/servers.ts'

// Two API + Vite pairs, both on the TEST database:
//   demo off: PHP 8100 <- Vite 5180 (most tests)
//   demo on:  PHP 8101 <- Vite 5181 (demo tool tests)
// backend/tests/browser/serve.php refuses to start if TEST_DATABASE_URL is
// missing or is the main database. Servers are never reused.

function api(port: number, demo: 'demo-on' | 'demo-off') {
  return {
    command: `php ../backend/tests/browser/serve.php ${port} ${demo}`,
    url: `http://127.0.0.1:${port}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore' as const,
    stderr: 'pipe' as const,
  }
}

function web(port: number, apiPort: number) {
  return {
    command: `node node_modules/vite/bin/vite.js --port ${port} --strictPort`,
    url: `http://localhost:${port}`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      SNEAKS_E2E_API_TARGET: `http://127.0.0.1:${apiPort}`,
      SNEAKS_E2E_CACHE_DIR: `node_modules/.vite-e2e-${port}`,
    },
  }
}

export default defineConfig({
  testDir: './e2e',
  // The tests share one database, so they run one at a time.
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: PLAIN_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    api(API_PORT.plain, 'demo-off'),
    api(API_PORT.demo, 'demo-on'),
    web(WEB_PORT.plain, API_PORT.plain),
    web(WEB_PORT.demo, API_PORT.demo),
  ],
})
