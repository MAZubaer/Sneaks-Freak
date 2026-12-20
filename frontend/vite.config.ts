import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // Never load .env files: secrets are for PHP only and must not reach React.
  envDir: false,
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      // Forward API calls to the PHP server so the browser sees one address.
      '/api': 'http://127.0.0.1:8000',
    },
  },
})
