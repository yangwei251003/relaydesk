import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The public artifacts have neither the management component nor its styling.
const management =
  /\.(?:admin-body|empty-admin|toolbar-admin|device-item|device-name|device-controls|pair-request|digits|issue|invite|invite-copy|full-invite|qr|pair-link|limit|log-list|transfer|code)(?![\w-])/
export default defineConfig(({ mode }) => {
  const device = mode === 'client'
  return {
    base: './',
    plugins: [react()],
    define: { __HOST_UI__: JSON.stringify(!device) },
    css: {
      postcss: {
        plugins: device
          ? [
              {
                postcssPlugin: 'public-styles',
                Rule(rule) {
                  const list = rule.selectors.filter((s) => !management.test(s))
                  if (!list.length) rule.remove()
                  else if (list.length !== rule.selectors.length) rule.selectors = list
                },
              },
            ]
          : [],
      },
    },
    build: {
      outDir: device ? 'dist-client' : 'dist',
      sourcemap: false,
      target: 'es2022',
      chunkSizeWarningLimit: 700,
    },
  }
})
