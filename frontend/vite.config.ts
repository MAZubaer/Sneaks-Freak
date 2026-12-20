import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Browser tests only (frontend/playwright.config.ts): point the proxy at a
// test API and give each test Vite its own cache folder. Both are read here
// in Node and never reach the browser code. Normal development uses the defaults.
const apiTarget = process.env.SNEAKS_E2E_API_TARGET ?? 'http://127.0.0.1:8000'
const cacheDir = process.env.SNEAKS_E2E_CACHE_DIR

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Never load .env files: secrets are for PHP only and must not reach React.
  envDir: false,
  ...(cacheDir ? { cacheDir } : {}),
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Forward API calls to the PHP server so the browser sees one address.
      '/api': apiTarget,
    },
  },
})
