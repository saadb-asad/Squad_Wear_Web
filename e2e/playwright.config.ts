import { defineConfig, devices } from '@playwright/test';

// Everything here runs on 127.0.0.1 with throwaway databases. No live URL is used.
export default defineConfig({
  testDir: './specs',
  workers: 1,            // the databases are shared, so run one test at a time
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { trace: 'retain-on-failure' },
  projects: [
    { name: 'worker-api', testMatch: 'worker-api.spec.ts', use: { baseURL: 'http://127.0.0.1:8787' } },
    { name: 'store-desktop', testMatch: 'store.spec.ts', use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:5173' } },
    { name: 'store-mobile', testMatch: 'store.spec.ts', use: { ...devices['Pixel 7'], baseURL: 'http://127.0.0.1:5173' } },
    { name: 'admin', testMatch: 'admin.spec.ts', use: { ...devices['Desktop Chrome'], baseURL: 'http://127.0.0.1:5173' } },
  ],
  webServer: [
    { command: 'node start-worker.mjs', url: 'http://127.0.0.1:8787/api/health', timeout: 120_000 },
    { command: 'npx vite --host 127.0.0.1 --port 5173 --strictPort', cwd: '../frontend', url: 'http://127.0.0.1:5173',
      env: { VITE_API_URL: 'http://127.0.0.1:8787' } },
  ],
});
