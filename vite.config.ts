import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { createHash } from 'node:crypto'

/**
 * Writes dist/precache.json: every file this build made (scripts, styles,
 * images) and a version that changes when they do. The service worker
 * (public/sw.js) reads it to keep the whole app on the device, so it
 * opens with no connection -- not just the pages that happened to be
 * visited.
 */
function precacheList(): Plugin {
  return {
    name: 'ww-precache-list',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => !f.endsWith('.map') && f !== 'precache.json')
        .map((f) => '/' + f)
        .sort()
      const version = createHash('sha1').update(files.join('\n')).digest('hex').slice(0, 12)
      this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify({ version, files }) })
    },
  }
}

export default defineConfig({
  plugins: [react(), precacheList()],
  root: '.',
  build: {
    outDir: 'dist',
    rollupOptions: {
      input: './index.html'
    }
  }
})
