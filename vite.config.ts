import { defineConfig } from 'vite'
import { readLicenseNotices } from './scripts/license-notice.mjs'

export default defineConfig({
  define: { __MINITOOL__: 'false', __MINITOOL_FOLEY__: "''" },
  plugins: [{
    name: 'license-notices',
    apply: 'build',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'LICENSES.txt', source: readLicenseNotices() })
    },
  }],
  server: {
    host: '127.0.0.1',
    port: 5174,
    strictPort: true,
    fs: { deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**', '**/.local/**'] },
    watch: { ignored: ['**/.local/**'] },
  },
  preview: { host: '127.0.0.1', port: 4182, strictPort: true },
  build: {
    rollupOptions: {
      output: { manualChunks: { three: ['three'] } },
    },
    chunkSizeWarningLimit: 600,
  },
})
